//! macOS tab placement, and navigation policies for university views patched
//! onto wry's navigation delegate class.
//!
//! Placement: Tauri gives every macOS window a full-size content view (its
//! `TitleBarStyle::Visible` workaround for tauri#3914), so the workspace
//! WKWebView spans the title bar and WebKit starts the page below it, by the
//! view's safe-area inset. Tabs are framed in content-view coordinates, so the
//! workspace's CSS rectangles need that inset added (measured on macOS 27.3: 32 pt,
//! equal to `obscuredContentInsets` and to window height minus `innerHeight`).
//! Without it every tab sat one title bar too high, over the browser toolbar.
//!
//! Frames: wry asks the navigation handler about every frame, so an allowlist
//! meant for the address bar also cancelled sign-in captchas, embedded players
//! and `about:blank` frames (and handed them to the system browser). Subframes
//! are the page's own business; only main-frame navigations and new windows go
//! through `browser::on_navigation`. Remove this part once wry reports the
//! target frame to the handler.
//!
//! Attachments: WebKit leaves `Content-Disposition: attachment` to the client,
//! and wry 0.57 only downloads what WebKit cannot display, so a PDF or text
//! handout opened in the view instead of reaching `on_download`. Remove this
//! part with the move to wry 0.58.2, which downloads attachments itself.
use super::Bounds;
use block2::Block;
use objc2::{
    runtime::{AnyObject, Imp, Sel},
    sel,
};
use objc2_foundation::{ns_string, NSEdgeInsets, NSHTTPURLResponse};
use objc2_web_kit::{
    WKNavigationAction, WKNavigationActionPolicy, WKNavigationResponse, WKNavigationResponsePolicy,
    WKWebView,
};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, Webview};

type DecideAction = unsafe extern "C-unwind" fn(
    &AnyObject,
    Sel,
    &WKWebView,
    &WKNavigationAction,
    &Block<dyn Fn(WKNavigationActionPolicy)>,
);

type DecideResponse = unsafe extern "C-unwind" fn(
    &AnyObject,
    Sel,
    &WKWebView,
    &WKNavigationResponse,
    &Block<dyn Fn(WKNavigationResponsePolicy)>,
);

/// Wry's implementations, kept for what these hooks do not decide.
struct Wry {
    action: Option<Imp>,
    response: Option<Imp>,
}

static WRY: OnceLock<Option<Wry>> = OnceLock::new();

unsafe extern "C-unwind" fn decide_action(
    this: &AnyObject,
    cmd: Sel,
    webview: &WKWebView,
    action: &WKNavigationAction,
    handler: &Block<dyn Fn(WKNavigationActionPolicy)>,
) {
    // SAFETY: WebKit passes a live action; targetFrame is nil for new windows.
    let subframe =
        unsafe { action.targetFrame() }.is_some_and(|frame| unsafe { !frame.isMainFrame() });
    match WRY
        .get()
        .and_then(Option::as_ref)
        .and_then(|wry| wry.action)
    {
        Some(wry) if !subframe => {
            // SAFETY: `wry` is the original implementation of this selector
            // on this class, with this exact signature.
            let wry: DecideAction = unsafe { std::mem::transmute(wry) };
            unsafe { wry(this, cmd, webview, action, handler) }
        }
        _ => handler.call((WKNavigationActionPolicy::Allow,)),
    }
}

/// Whether the disposition header value names an attachment.
fn is_attachment(disposition: &str) -> bool {
    disposition
        .split(';')
        .next()
        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("attachment"))
}

unsafe extern "C-unwind" fn decide_response(
    this: &AnyObject,
    cmd: Sel,
    webview: &WKWebView,
    response: &WKNavigationResponse,
    handler: &Block<dyn Fn(WKNavigationResponsePolicy)>,
) {
    // SAFETY: WebKit passes a live response for the duration of the call.
    let attachment = unsafe { response.response() }
        .downcast_ref::<NSHTTPURLResponse>()
        .and_then(|http| http.valueForHTTPHeaderField(ns_string!("Content-Disposition")))
        .is_some_and(|value| is_attachment(&value.to_string()));
    if attachment {
        // Wry's navigationResponse:didBecomeDownload: hands it to on_download;
        // a view without a download handler cancels it, as wry 0.58.2 does.
        handler.call((WKNavigationResponsePolicy::Download,));
        return;
    }
    match WRY
        .get()
        .and_then(Option::as_ref)
        .and_then(|wry| wry.response)
    {
        Some(wry) => {
            // SAFETY: as for `decide_action`.
            let wry: DecideResponse = unsafe { std::mem::transmute(wry) };
            unsafe { wry(this, cmd, webview, response, handler) }
        }
        None => handler.call((WKNavigationResponsePolicy::Allow,)),
    }
}

/// Install both hooks on wry's navigation delegate class. Every wry view
/// shares that class, so this runs once; later calls do nothing.
pub(crate) fn install(view: &Webview) {
    let _ = view.with_webview(|platform| {
        WRY.get_or_init(|| {
            // SAFETY: Tauri hands over the live WKWebView on the main thread.
            let webview = unsafe { &*platform.inner().cast::<WKWebView>() };
            let delegate = unsafe { webview.navigationDelegate() }?;
            let class = AsRef::<AnyObject>::as_ref(&*delegate).class();
            // SAFETY: each replacement has its selector's signature and calls
            // the original for everything it does not decide itself.
            let action = class
                .instance_method(sel!(webView:decidePolicyForNavigationAction:decisionHandler:))
                .map(|method| unsafe {
                    method
                        .set_implementation(std::mem::transmute::<DecideAction, Imp>(decide_action))
                });
            let response = class
                .instance_method(sel!(webView:decidePolicyForNavigationResponse:decisionHandler:))
                .map(|method| unsafe {
                    method.set_implementation(std::mem::transmute::<DecideResponse, Imp>(
                        decide_response,
                    ))
                });
            Some(Wry { action, response })
        });
    });
}

/// The workspace WKWebView's safe-area inset: where its page starts inside
/// the window's content view.
fn safe_area(platform: tauri::webview::PlatformWebview) -> NSEdgeInsets {
    // SAFETY: Tauri hands over the live workspace WKWebView (an NSView,
    // macOS 11+ for safeAreaInsets) on the main thread.
    unsafe {
        let workspace = &*platform.inner().cast::<AnyObject>();
        objc2::msg_send![workspace, safeAreaInsets]
    }
}

/// Move tab `view` to the workspace rectangle `bounds`, then show it. Both
/// happen on the main thread after the inset is read, so a tab never shows
/// for a frame at its old place.
pub(crate) fn show_at(app: &AppHandle, view: &Webview, bounds: Bounds) {
    let tab = view.clone();
    let shown = app.get_webview("main").map(|main| {
        main.with_webview(move |platform| {
            let inset = safe_area(platform);
            let inside = Bounds {
                x: bounds.x + inset.left,
                y: bounds.y + inset.top,
                ..bounds
            };
            super::set_bounds(&tab, inside);
            let _ = tab.show();
        })
    });
    if !matches!(shown, Some(Ok(()))) {
        super::set_bounds(view, bounds);
        let _ = view.show();
    }
}

/// The workspace page's offset in the window, as `(left, top)`. Native menus
/// are placed in the same content-view coordinates as tabs.
pub(crate) fn inset(workspace: &Webview) -> Result<(f64, f64), String> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    workspace
        .with_webview(move |platform| {
            let inset = safe_area(platform);
            let _ = tx.send((inset.left, inset.top));
        })
        .map_err(|_| "Workspace unavailable.")?;
    rx.recv_timeout(std::time::Duration::from_secs(2))
        .map_err(|_| "Workspace unavailable.".into())
}

#[cfg(test)]
mod tests {
    use super::is_attachment;

    #[test]
    fn attachment_dispositions() {
        assert!(is_attachment("attachment"));
        assert!(is_attachment("Attachment; filename=\"week 3.pdf\""));
        assert!(is_attachment(" attachment ;filename*=UTF-8''a.txt"));
        assert!(!is_attachment("inline; filename=a.pdf"));
        assert!(!is_attachment(""));
        assert!(!is_attachment("attachments"));
    }
}
