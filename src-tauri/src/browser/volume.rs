//! The volume of each tab.
//!
//! No engine offers a volume per tab, so companion/tab-volume.ts (built by
//! scripts/build-desktop.mjs) runs at the start of every document and frame
//! and scales every sound the page makes: elements, Web Audio and speech.
//! It is the only Zenrich script in the page's own world. It reads nothing
//! from the page, reports nothing, and leaves sign-in pages alone.
use super::{BrowserState, PREFIX};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview};

const SCRIPT: &str = include_str!("../../../.cache/desktop/tab-volume.js");

/// What the tab's pages are scaled by.
pub(super) fn heard(volume: f64, muted: bool) -> f64 {
    if muted {
        0.0
    } else {
        volume
    }
}

/// The script for a new tab, at its first level.
pub(super) fn script(level: f64) -> String {
    format!("(function(__zenrichLevel){{{SCRIPT}\n}})({level:?});")
}

/// A document created with an older level, or before its listeners were in
/// place, gets the current one.
fn send(app: &AppHandle, label: &str) {
    // One at a time from the read to the page: the last one sent is current.
    static SENDING: Mutex<()> = Mutex::new(());
    let _held = SENDING.lock();
    let level = match app.state::<BrowserState>().0.lock() {
        Ok(tabs) => match tabs.views.get(label) {
            Some(view) => heard(view.volume, view.muted),
            None => return,
        },
        Err(_) => return,
    };
    if let Some(view) = app.get_webview(label) {
        let _ = view.eval(format!(
            "(l=>{{const f=window[Symbol.for('zenrich.tabVolume')];if(f)f(l);else Object.defineProperty(window,Symbol.for('zenrich.tabVolume.early'),{{value:l,configurable:true}})}})({level:?})"
        ));
    }
}

/// A page starts or has loaded. Off the engine's callback: `eval` may need
/// the thread that is running it.
pub(super) fn page_loaded(app: &AppHandle, label: &str) {
    let (app, label) = (app.clone(), label.to_string());
    tauri::async_runtime::spawn_blocking(move || send(&app, &label));
}

fn valid(volume: f64) -> bool {
    (0.0..=1.0).contains(&volume)
}

/// `target`: a tab's label, "all" for every open tab and new ones, or
/// "start" for new tabs only (the saved volume, at each start). `muted` is
/// left as it is when absent.
#[tauri::command]
pub async fn browser_volume(
    webview: Webview,
    app: AppHandle,
    target: String,
    volume: f64,
    muted: Option<bool>,
) -> Result<(), String> {
    super::require_workspace(&webview)?;
    if !valid(volume) {
        return Err("Invalid volume.".into());
    }
    let changed: Vec<String> = {
        let state = app.state::<BrowserState>();
        let mut tabs = state.0.lock().map_err(|_| "Browser state unavailable.")?;
        let everywhere = matches!(target.as_str(), "all" | "start");
        if everywhere {
            tabs.start = Some(volume);
        } else if !target.starts_with(PREFIX) || !tabs.views.contains_key(&target) {
            return Err("Browser is closed.".into());
        }
        tabs.views
            .iter_mut()
            .filter(|(label, view)| {
                // A pop-up has no slider of its own; it follows its tab.
                target == "all" || **label == target || view.opener.as_ref() == Some(&target)
            })
            .map(|(label, view)| {
                view.volume = volume;
                view.muted = muted.unwrap_or(view.muted);
                label.clone()
            })
            .collect()
    };
    for label in changed {
        send(&app, &label);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volumes_are_a_share() {
        for ok in [0.0, 0.35, 1.0] {
            assert!(valid(ok), "{ok}");
        }
        for refused in [-0.1, 1.01, f64::NAN, f64::INFINITY] {
            assert!(!valid(refused), "{refused}");
        }
        assert_eq!(heard(0.35, false), 0.35);
        assert_eq!(heard(0.35, true), 0.0);
    }

    #[test]
    fn the_script_takes_its_level_and_leaves_no_global() {
        let script = script(1.0);
        assert!(script.starts_with("(function(__zenrichLevel){"));
        assert!(script.trim_end().ends_with("})(1.0);"));
        assert!(SCRIPT.contains("__zenrichLevel"));
    }
}
