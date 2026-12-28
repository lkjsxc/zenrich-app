// Adds files kept by the local helper to a zip the student has just saved.
// Workspace only. The helper reads its own archive folder and writes only to
// a file the student chose in the save dialog, which the file scope records.
use super::helper::Helper;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_fs::FsExt;

#[derive(Default)]
pub struct Export(Mutex<Option<(String, Helper)>>);

fn check(method: &str, params: &Value) -> Result<(), String> {
    let keys: &[&str] = match method {
        "export-sizes" => &["files"],
        "export-files" => &["job", "target", "files"],
        "status" | "cancel" => &["job"],
        _ => return Err("Unsupported export method.".into()),
    };
    let object = params.as_object().ok_or("Invalid export request.")?;
    if object.len() != keys.len() || !keys.iter().all(|k| object.contains_key(*k)) {
        return Err("Invalid export request.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_export(
    webview: Webview,
    app: AppHandle,
    method: String,
    params: Value,
) -> Result<Value, String> {
    crate::browser::require_workspace(&webview)?;
    check(&method, &params)?;
    if method == "export-files" {
        let target = params["target"].as_str().ok_or("Invalid export request.")?;
        if !app.fs_scope().is_allowed(target) {
            return Err("Choose where to save the export first.".into());
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        if method == "export-sizes" {
            return Helper::start(&app)?.exchange(&method, &params);
        }
        let job = params["job"]
            .as_str()
            .filter(|s| super::valid_id(s))
            .ok_or("Invalid export job.")?;
        let state = app.state::<Export>();
        let mut active = state.0.lock().map_err(|_| "Local helper unavailable.")?;
        if method == "export-files" {
            *active = Some((job.to_owned(), Helper::start(&app)?));
        }
        let (_, helper) = active
            .as_mut()
            .filter(|(id, _)| id == job)
            .ok_or("This export is no longer running.")?;
        let reply = helper.exchange(&method, &params);
        // The helper is only needed while it copies.
        if method == "status" && !matches!(&reply, Ok(s) if s["state"] == "running") {
            *active = None;
        }
        reply
    })
    .await
    .map_err(|_| "The export stopped unexpectedly.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::check;
    use serde_json::json;

    #[test]
    fn accepts_only_the_export_requests() {
        assert!(check("export-sizes", &json!({"files": []})).is_ok());
        assert!(check(
            "export-files",
            &json!({"job": "a", "target": "/x.zip", "files": []})
        )
        .is_ok());
        assert!(check("status", &json!({"job": "a"})).is_ok());
        assert!(check("export-files", &json!({"job": "a", "files": []})).is_err());
        assert!(check("status", &json!({"job": "a", "target": "/x"})).is_err());
        assert!(check("read-text", &json!({"job": "a"})).is_err());
    }
}
