//! Linux placement for embedded tabs.
//!
//! Tauri 2.12 packs every child webview of a window into the window's GtkBox,
//! where they split the space and `set_bounds` has no effect. Tabs therefore
//! move into a GtkOverlay above the workspace view, which allocates each tab
//! exactly the rectangle the workspace reported. Remove this module once Tauri
//! positions Linux child webviews itself.
use super::Bounds;
use gtk::prelude::*;
use tauri::Webview;
use webkit2gtk::WebView;

const KEY: &str = "zenrich-bounds";

fn wanted(widget: &gtk::Widget) -> Option<gtk::Allocation> {
    // SAFETY: KEY is only ever set below, always with this exact type.
    let (x, y, w, h) = unsafe { *widget.data::<(i32, i32, i32, i32)>(KEY)?.as_ref() };
    Some(gtk::Allocation::new(x, y, w, h))
}

/// Wrap the workspace view in an overlay once, and return that overlay.
fn overlay(vbox: &gtk::Box, tab: &WebView) -> Option<gtk::Overlay> {
    let children = vbox.children();
    if let Some(existing) = children
        .iter()
        .find_map(|w| w.clone().downcast::<gtk::Overlay>().ok())
    {
        return Some(existing);
    }
    let workspace = children
        .iter()
        .find(|w| w.is::<WebView>() && *w != tab.upcast_ref::<gtk::Widget>())?
        .clone();
    let overlay = gtk::Overlay::new();
    overlay.connect_get_child_position(|_, child| wanted(child));
    // `workspace` holds a reference while the view moves, so its page and
    // state survive the move.
    vbox.remove(&workspace);
    overlay.add(&workspace);
    vbox.pack_start(&overlay, true, true, 0);
    overlay.show();
    workspace.show();
    Some(overlay)
}

fn set(tab: &WebView, x: i32, y: i32, w: i32, h: i32) {
    // SAFETY: the value type matches `wanted`.
    unsafe { tab.set_data(KEY, (x, y, w, h)) };
    tab.queue_resize();
}

pub(super) fn embed(view: &Webview) {
    let _ = view.with_webview(|platform| {
        let tab = platform.inner();
        let Some(vbox) = tab.parent().and_then(|p| p.downcast::<gtk::Box>().ok()) else {
            return;
        };
        let Some(overlay) = overlay(&vbox, &tab) else {
            return;
        };
        vbox.remove(&tab);
        set(&tab, 0, 0, 1, 1);
        overlay.add_overlay(&tab);
        overlay.set_overlay_pass_through(&tab, false);
    });
}

pub(super) fn place(view: &Webview, bounds: Bounds) {
    let (x, y) = (bounds.x.round() as i32, bounds.y.round() as i32);
    let (w, h) = (
        bounds.width.round().max(1.0) as i32,
        bounds.height.round().max(1.0) as i32,
    );
    let _ = view.with_webview(move |platform| set(&platform.inner(), x, y, w, h));
}

/// University views on WebKitGTK: camera/microphone support, which the
/// engine ships switched off (permission is still decided by
/// `browser::on_permission`), and the navigation policy.
///
/// WebKitGTK asks about every frame's navigation and reports the frame only
/// for responses. Subframes (sign-in captchas, embedded players) load; a
/// main-frame page outside the university hosts is stopped at its response
/// and handed to `browser::on_navigation`, which opens it externally.
/// Downloads keep their own check in `on_download`.
pub(crate) fn prepare(app: &tauri::AppHandle, view: &Webview, popup: bool) {
    use webkit2gtk::{
        PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt,
        SettingsExt, URIRequestExt, WebViewExt,
    };
    let app = app.clone();
    let label = view.label().to_string();
    let _ = view.with_webview(move |platform| {
        let view = platform.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_media_stream(true);
            settings.set_enable_webrtc(true);
        }
        view.connect_decide_policy(move |_, decision, kind| {
            if kind != PolicyDecisionType::Response {
                return false;
            }
            let Some(response) = decision.downcast_ref::<ResponsePolicyDecision>() else {
                return false;
            };
            if !response.is_main_frame_main_resource() || !response.is_mime_type_supported() {
                return false;
            }
            let Some(url) = response
                .request()
                .and_then(|r| r.uri())
                .and_then(|u| tauri::Url::parse(&u).ok())
            else {
                return false;
            };
            if super::on_navigation(&app, &label, &url, popup) {
                return false;
            }
            decision.ignore();
            true
        });
    });
}
