//! macOS navigation policies for university views, patched onto wry's
//! navigation delegate class.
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
use block2::Block;
use objc2::{
    runtime::{AnyObject, Imp, Sel},
    sel,
};
use objc2_foundation::{ns_string, NSHTTPURLResponse};
use objc2_web_kit::{
    WKNavigationAction, WKNavigationActionPolicy, WKNavigationResponse, WKNavigationResponsePolicy,
    WKWebView,
};
use std::sync::OnceLock;
use tauri::Webview;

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
