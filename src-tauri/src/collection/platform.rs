//! Only native-owned evaluations. Remote content has no IPC capability, and
//! no script is ever installed in the page world for the private fetch path.
use serde_json::Value;
#[cfg(not(target_os = "linux"))]
use std::{sync::mpsc, time::Duration};
use tauri::WebviewWindow;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as engine;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as engine;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as engine;

pub(crate) use engine::Isolated;
pub(super) use engine::{abort, initialize};

/// Each use of an isolated world gets its own named world, so the collector
/// and page capture never share globals.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum World {
    /// The private fetch path of a dedicated collector window.
    Collection,
    /// "Save page" reads of a university tab (selection, title, playback).
    Capture,
    /// The Study runner of a university tab (see browser/study.rs).
    Runner,
}
impl World {
    #[cfg(not(target_os = "macos"))]
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Collection => "zenrich-private-collection",
            Self::Capture => "zenrich-page-capture",
            Self::Runner => "zenrich-study-runner",
        }
    }
    /// Documents this world may be created in (checked by engines that create
    /// worlds explicitly).
    #[cfg(windows)]
    pub(super) fn admits(self, url: &tauri::Url) -> bool {
        match self {
            Self::Collection => crate::collection::runner::fetch_origin_allowed(url),
            Self::Capture => crate::browser::allowed(url),
            Self::Runner => crate::browser::study::runnable(url),
        }
    }
}
pub(super) const SCRIPT_ERROR: &str = "Study browser request failed.";
pub(super) fn decode(raw: &str) -> Result<Value, String> {
    serde_json::from_str(raw).map_err(|_| "Study browser returned an invalid response.".into())
}

// The runtime is trusted local packaged content, not a university page.
// Native callbacks are used so errors don't get lost in Wry's pre-load eval queue.
pub(super) fn poll(window: &WebviewWindow) -> Result<Value, String> {
    engine::poll(window)
}
pub(super) fn ready(world: &mut Isolated) -> bool {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    let fixture = crate::fixture::origin();
    #[cfg(not(all(debug_assertions, feature = "browser-fixture")))]
    let fixture: Option<String> = None;
    let origins = serde_json::json!(["https://www.nnn.ed.nico", "https://nnn.ed.nico", fixture]);
    world.evaluate(format!("return JSON.stringify({{ready: {origins}.includes(location.origin) && document.readyState === 'complete'}});"))
        .ok()
        .and_then(|v| v.get("ready").and_then(Value::as_bool))
        == Some(true)
}
#[cfg(not(target_os = "linux"))]
fn poll_callback(window: &WebviewWindow) -> Result<Value, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .eval_with_callback(
            "JSON.stringify(window.__zenrichArchive?.take() ?? null)",
            move |raw| {
                let _ = tx.send(raw);
            },
        )
        .map_err(|_| "Collector runtime closed.")?;
    let raw = rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Collector runtime did not respond.")?;
    let raw: String = serde_json::from_str(&raw).map_err(|_| "Collector runtime is loading.")?;
    decode(&raw)
}
