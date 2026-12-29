//! Study runner inside a university tab.
//!
//! The packaged runner (companion/tab-runner.ts, built by
//! scripts/build-desktop.mjs) is evaluated in Zenrich's own isolated world
//! of the tab. Only this packaged code is ever evaluated there: the workspace
//! sends data (JSON values), never code. The page world can neither see nor
//! call the runner, and the page still has no IPC.
//!
//! The workspace polls `take` for the runner's requests and progress and
//! answers with `send`. A world's globals end with its document, so after a
//! navigation `take` reports `lost` and the workspace attaches again and
//! resumes from the saved checkpoint.
use super::{allowed, sign_in_host, study_host, TAB};
use crate::collection::{Isolated, World};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, State, Url, Webview};

const BUNDLE: &str = include_str!("../../../.cache/desktop/study-runner.js");
/// companion/page-volume.ts, for the same world of every Study tab.
const VOLUME: &str = include_str!("../../../.cache/desktop/page-volume.js");
/// Messages carry a run record (labels of at most 1,000 materials); lecture
/// prompts never cross.
const MESSAGE_BYTES: usize = 4 * 1024 * 1024;
const TYPES: [&str; 6] = ["hello", "inspect", "prepare", "start", "pause", "reply"];

struct Attached {
    label: String,
    world: Isolated,
}

/// The one tab a Study run may drive.
#[derive(Default)]
pub struct StudyRunner(Mutex<Option<Arc<Mutex<Attached>>>>);

/// The student's video volume, 0 to 1. None until they first choose one:
/// Study's players are then left as they are.
#[derive(Default)]
pub struct PageVolume {
    level: Mutex<Option<f64>>,
    /// One world is made at a time in each tab. On Windows making one resets
    /// the debugging session a second one would be waiting on.
    gates: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

fn gate(app: &AppHandle, label: &str) -> Result<Arc<Mutex<()>>, String> {
    let state = app.state::<PageVolume>();
    let mut gates = state.gates.lock().map_err(|_| "Study state unavailable.")?;
    Ok(gates.entry(label.into()).or_default().clone())
}

/// Give the volume to one Study page. The caller holds the tab's gate. A tab
/// with the runner is asked through the runner's own world.
fn apply_volume(app: &AppHandle, label: &str) -> Result<(), String> {
    let level = *app
        .state::<PageVolume>()
        .level
        .lock()
        .map_err(|_| "Study state unavailable.")?;
    let view = app.get_webview(label).ok_or("Browser is closed.")?;
    if !view.url().is_ok_and(|url| runnable(&url)) {
        return Ok(());
    }
    let script = format!(
        "{VOLUME}\nreturn globalThis.__zenrichVolume.set({});",
        json!(level)
    );
    if let Some(attached) = slot(app)? {
        let mut attached = attached.lock().map_err(|_| "Study state unavailable.")?;
        if attached.label == label && attached.world.evaluate(script.clone()).is_ok() {
            return Ok(());
        }
    }
    Isolated::new(view, World::Runner)
        .evaluate(script)
        .map(|_| ())
}

/// A Study page has loaded: its new document needs the volume again.
pub(crate) fn page_loaded(app: &AppHandle, label: &str) {
    let chosen = app
        .state::<PageVolume>()
        .level
        .lock()
        .is_ok_and(|level| level.is_some());
    if !chosen {
        return;
    }
    let (app, label) = (app.clone(), label.to_string());
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(gate) = gate(&app, &label) {
            let _held = gate.lock();
            let _ = apply_volume(&app, &label);
        }
    });
}

fn valid_volume(volume: Option<f64>) -> bool {
    volume.is_none_or(|v| (0.0..=1.0).contains(&v))
}

/// Study pages only: never a sign-in page, the Portal or another site.
pub(crate) fn runnable(url: &Url) -> bool {
    allowed(url) && study_host(url) && !sign_in_host(url)
}

fn valid(message: &Value) -> Result<String, String> {
    let kind = message.get("type").and_then(Value::as_str).unwrap_or("");
    if !message.is_object() || !TYPES.contains(&kind) {
        return Err("Unknown Study request.".into());
    }
    // JSON is a JavaScript expression: the message is data, never code.
    let text = serde_json::to_string(message).map_err(|_| "Invalid Study request.")?;
    if text.len() > MESSAGE_BYTES {
        return Err("Study request is too large.".into());
    }
    Ok(text)
}

/// The runner answers `{ok}` or `{error}`; see `call` in tab-runner.ts.
fn answer(value: Value) -> Result<Value, String> {
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        return Err(error.chars().take(1000).collect());
    }
    value
        .get("ok")
        .cloned()
        .ok_or_else(|| "Study returned an invalid response.".into())
}

fn slot(app: &AppHandle) -> Result<Option<Arc<Mutex<Attached>>>, String> {
    app.state::<StudyRunner>()
        .0
        .lock()
        .map(|s| s.clone())
        .map_err(|_| "Study state unavailable.".into())
}

fn attach(app: &AppHandle, label: &str) -> Result<Value, String> {
    if !label.starts_with(TAB) {
        return Err("Study runs in university tabs only.".into());
    }
    let view = app.get_webview(label).ok_or("Browser is closed.")?;
    let url = view.url().map_err(|_| "Address unavailable.")?;
    if !runnable(&url) {
        return Err("Open a ZEN Study chapter in this tab.".into());
    }
    let gate = gate(app, label)?;
    let _held = gate.lock().map_err(|_| "Study state unavailable.")?;
    // The runner already in this document keeps its run: reuse its world.
    if let Some(attached) = slot(app)? {
        let mut attached = attached.lock().map_err(|_| "Study state unavailable.")?;
        if attached.label == label {
            if let Ok(value) = attached.world.evaluate(
                "return globalThis.__zenrichRunner?.call({type:\"hello\"}) ?? JSON.stringify({missing: true});"
                    .into(),
            ) {
                if value.get("missing").is_none() {
                    return answer(value);
                }
            }
        }
    }
    let mut world = Isolated::new(view, World::Runner);
    let value = world
        .evaluate(format!(
            "{BUNDLE}\nreturn globalThis.__zenrichRunner.call({{type:\"hello\"}});"
        ))
        .map_err(|_| "Study could not start in this page. Wait for it to load and try again.")?;
    let hello = answer(value)?;
    let attached = Arc::new(Mutex::new(Attached {
        label: label.into(),
        world,
    }));
    *app.state::<StudyRunner>()
        .0
        .lock()
        .map_err(|_| "Study state unavailable.")? = Some(attached);
    // A run may play a video at once: do not wait for the load event.
    let chosen = app
        .state::<PageVolume>()
        .level
        .lock()
        .is_ok_and(|level| level.is_some());
    if chosen {
        let _ = apply_volume(app, label);
    }
    Ok(hello)
}

fn send(app: &AppHandle, message: &Value) -> Result<Value, String> {
    let text = valid(message)?;
    let attached = slot(app)?.ok_or("Study is not attached to a tab.")?;
    let mut attached = attached.lock().map_err(|_| "Study state unavailable.")?;
    if app.get_webview(&attached.label).is_none() {
        return Err("The Study tab was closed.".into());
    }
    let value = attached
        .world
        .evaluate(format!("return globalThis.__zenrichRunner.call({text});"))
        .map_err(|_| "The Study page changed. Your saved position is kept.")?;
    answer(value)
}

/// Requests and progress since the last take, or why there are none.
fn take(app: &AppHandle) -> Result<Value, String> {
    let Some(attached) = slot(app)? else {
        return Ok(json!({"detached": true}));
    };
    let mut attached = attached.lock().map_err(|_| "Study state unavailable.")?;
    let Some(view) = app.get_webview(&attached.label) else {
        return Ok(json!({"closed": true}));
    };
    if !view.url().is_ok_and(|url| runnable(&url)) {
        return Ok(json!({"lost": true}));
    }
    Ok(attached
        .world
        .evaluate(
            "return JSON.stringify((await globalThis.__zenrichRunner?.next()) ?? {lost: true});".into(),
        )
        .unwrap_or_else(|_| json!({"lost": true})))
}

/// Evaluations wait for the engine's answer; keep them off the async workers.
async fn blocking(
    f: impl FnOnce() -> Result<Value, String> + Send + 'static,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "Study request failed.".to_string())?
}

/// Load the runner into the tab's isolated world; returns what it sees.
#[tauri::command]
pub async fn study_attach(
    webview: Webview,
    app: AppHandle,
    label: String,
) -> Result<Value, String> {
    super::require_workspace(&webview)?;
    blocking(move || attach(&app, &label)).await
}

#[tauri::command]
pub async fn study_send(webview: Webview, app: AppHandle, message: Value) -> Result<Value, String> {
    super::require_workspace(&webview)?;
    blocking(move || send(&app, &message)).await
}

#[tauri::command]
pub async fn study_take(webview: Webview, app: AppHandle) -> Result<Value, String> {
    super::require_workspace(&webview)?;
    blocking(move || take(&app)).await
}

/// Set the volume of the videos in every open Study page and in the pages
/// loaded later. The workspace saves it and sends it at each start.
#[tauri::command]
pub async fn browser_volume(
    webview: Webview,
    app: AppHandle,
    volume: Option<f64>,
) -> Result<(), String> {
    super::require_workspace(&webview)?;
    if !valid_volume(volume) {
        return Err("Invalid volume.".into());
    }
    *app.state::<PageVolume>()
        .level
        .lock()
        .map_err(|_| "Study state unavailable.")? = volume;
    let labels: Vec<String> = app
        .webviews()
        .into_keys()
        .filter(|label| label.starts_with(super::PREFIX))
        .collect();
    let mut work = Vec::new();
    for label in labels {
        let app = app.clone();
        work.push(tauri::async_runtime::spawn_blocking(move || {
            let gate = gate(&app, &label)?;
            let _held = gate.lock().map_err(|_| "Study state unavailable.")?;
            apply_volume(&app, &label)
        }));
    }
    // A page that is still loading gets it when it has loaded.
    for task in work {
        let _ = task.await;
    }
    Ok(())
}

/// Forget the tab. The workspace pauses the runner first.
#[tauri::command]
pub fn study_detach(webview: Webview, state: State<'_, StudyRunner>) -> Result<(), String> {
    super::require_workspace(&webview)?;
    *state.0.lock().map_err(|_| "Study state unavailable.")? = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_on_study_pages_only() {
        for ok in [
            "https://www.nnn.ed.nico/courses/1/chapters/2",
            "https://nnn.ed.nico/home",
        ] {
            assert!(runnable(&Url::parse(ok).unwrap()), "{ok}");
        }
        for refused in [
            "https://portal.zen.ac.jp/uprx/",
            "https://account.nicovideo.jp/login",
            "https://auth.zenid.jp/x",
            "http://www.nnn.ed.nico/home",
            "https://example.com/courses/1/chapters/2",
        ] {
            assert!(!runnable(&Url::parse(refused).unwrap()), "{refused}");
        }
    }

    #[test]
    fn volumes_are_a_share_or_nothing() {
        for ok in [None, Some(0.0), Some(0.35), Some(1.0)] {
            assert!(valid_volume(ok), "{ok:?}");
        }
        for refused in [-0.1, 1.01, f64::NAN, f64::INFINITY] {
            assert!(!valid_volume(Some(refused)), "{refused}");
        }
    }

    #[test]
    fn messages_are_bounded_data() {
        assert!(valid(&json!({"type": "inspect"})).is_ok());
        let text = valid(&json!({"type": "reply", "id": "x", "error": "</script>\u{2028}`${a}`"}))
            .unwrap();
        // A JSON literal: quotes and template syntax stay inside the string.
        assert_eq!(
            serde_json::from_str::<Value>(&text).unwrap()["error"],
            "</script>\u{2028}`${a}`"
        );
        for refused in [
            json!({"type": "eval", "code": "alert(1)"}),
            json!(["start"]),
            json!("start"),
            json!({"kind": "start"}),
        ] {
            assert!(valid(&refused).is_err(), "{refused}");
        }
        let huge = json!({"type": "reply", "id": "x", "data": "x".repeat(MESSAGE_BYTES)});
        assert!(valid(&huge).is_err());
    }

    #[test]
    fn runner_answers_are_unwrapped() {
        assert_eq!(
            answer(json!({"ok": {"started": true}})).unwrap(),
            json!({"started": true})
        );
        assert_eq!(answer(json!({"ok": null})).unwrap(), Value::Null);
        assert_eq!(
            answer(json!({"error": "A run is already active."})).unwrap_err(),
            "A run is already active."
        );
        assert!(answer(json!({"lost": true})).is_err());
    }
}
