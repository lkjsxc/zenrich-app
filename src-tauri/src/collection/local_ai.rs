// This command is available to the workspace only. Never expose the archive
// helper's file methods, executable paths or model URLs to a webview.
use super::helper::Helper;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview};

/// The current job and its helper. The helper stays after an answer, because it
/// keeps the model loaded for a short while: a lookup and the answer after it,
/// or a follow-up question, then need no second start.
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
                let warm = match active.take() {
                    Some((id, mut helper)) => {
                        match helper.call_ai("status", &serde_json::json!({"job": id})) {
                            Ok(s) if s["state"] == "running" => {
                                *active = Some((id, helper));
                                return Ok(serde_json::json!({"state":"draining"}));
                            }
                            Ok(_) => Some(helper),
                            Err(_) => None,
                        }
                    }
                    None => None,
                };
                let helper = match warm {
                    Some(helper) => helper,
                    None => Helper::start(&app)?,
                };
                *active = Some((job.to_owned(), helper));
            }
            "status" | "cancel" => (),
            _ => return Err("Unsupported local AI method.".into()),
        }
        let (_, helper) = active
            .as_mut()
            .filter(|(id, _)| id == job)
            .ok_or("Local AI job unavailable.")?;
        helper.call_ai(&method, &params)
    })
    .await
    .map_err(|_| "Local AI unavailable.".to_string())?
}
