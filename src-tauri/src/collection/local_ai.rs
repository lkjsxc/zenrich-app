// This command is available to the workspace only. Never expose the archive
// helper's file methods, executable paths or model URLs to a webview.
use super::helper::Helper;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview};

#[derive(Default)]
pub struct LocalAi(Mutex<Option<(String, Helper)>>);

#[tauri::command]
pub async fn desktop_local_ai(
    webview: Webview,
    app: AppHandle,
    method: String,
    params: Value,
) -> Result<Value, String> {
    crate::browser::require_workspace(&webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        if method == "ai-info" {
            return Helper::start(&app)?.call_ai(&method, &params);
        }
        let job = params["job"]
            .as_str()
            .filter(|s| super::valid_id(s))
            .ok_or("Invalid local job.")?;
        let state = app.state::<LocalAi>();
        let mut active = state.0.lock().map_err(|_| "Local helper unavailable.")?;
        match method.as_str() {
            "ai-prepare" | "ai-generate" => {
                // A reload can leave a completed job without a final poll.
                if let Some((id, helper)) = active.as_mut() {
                    let status = helper.call_ai("status", &serde_json::json!({"job": id}));
                    if status.is_ok_and(|s| s["state"] == "running") {
                        return Err("Local AI is busy.".into());
                    }
                }
                *active = Some((job.to_owned(), Helper::start(&app)?));
            }
            "status" | "cancel" => (),
            _ => return Err("Unsupported local AI method.".into()),
        }
        let (_, helper) = active
            .as_mut()
            .filter(|(id, _)| id == job)
            .ok_or("Local AI job unavailable.")?;
        let result = helper.call_ai(&method, &params);
        if !matches!(&result, Ok(s) if s["state"] == "running") {
            *active = None;
        }
        result
    })
    .await
    .map_err(|_| "Local AI unavailable.".to_string())?
}
