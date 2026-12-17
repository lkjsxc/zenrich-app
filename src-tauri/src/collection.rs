// Native-owned private runtime. No remote or collector capability is granted.
// Browser authentication stays in its own profile: normal engine fetch,
// with an isolated JavaScript world, never reads credentials into Rust.
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, State, Webview};

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Task {
    Discover {
        course: String,
        #[serde(rename = "preferredId")]
        preferred_id: Option<String>,
    },
    Collect {
        id: String,
    },
    Courses,
    Deadlines,
    /// Transcribe one imported recording (a Library lecture note).
    Transcribe {
        note: String,
        #[serde(default)]
        restart: bool,
    },
    /// Download (once) and verify the local speech models without transcribing.
    PrepareSpeech,
    /// Collect a course's completed lectures while or after a Study run plays
    /// them; `run` is the run that owns the collection while it is active.
    Follow {
        course: String,
        run: Option<String>,
    },
}

fn valid_course(course: &str) -> bool {
    !course.is_empty() && course.len() <= 32 && course.bytes().all(|b| b.is_ascii_digit())
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 160
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl Task {
    fn valid(&self) -> bool {
        match self {
            Self::Discover {
                course,
                preferred_id,
            } => valid_course(course) && preferred_id.as_ref().is_none_or(|id| valid_id(id)),
            Self::Collect { id } => valid_id(id),
            Self::Courses | Self::Deadlines | Self::PrepareSpeech => true,
            Self::Transcribe { note, .. } => valid_id(note),
            Self::Follow { course, run } => {
                valid_course(course) && run.as_ref().is_none_or(|id| valid_id(id))
            }
        }
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    token: String,
    running: bool,
    progress: String,
    archive_id: Option<String>,
    error: Option<String>,
    #[serde(skip)]
    cancelled: bool,
}
#[derive(Default)]
pub struct CollectionState(Mutex<Status>);

#[tauri::command]
pub fn desktop_collection_supported(window: Webview) -> Result<bool, String> {
    crate::browser::require_workspace(&window)?;
    Ok(cfg!(any(
        target_os = "linux",
        target_os = "macos",
        target_os = "windows"
    )))
}

#[tauri::command]
pub async fn desktop_collection_start(
    window: Webview,
    app: AppHandle,
    state: State<'_, CollectionState>,
    token: String,
    task: Task,
) -> Result<(), String> {
    crate::browser::require_workspace(&window)?;
    if !valid_id(&token) || !task.valid() {
        return Err("Invalid collection task.".into());
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    return runner::start(window, app, state, token, task);
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, state, token, task);
        Err(
            "In-app collection is not available on this platform yet. Use the Edge fallback."
                .into(),
        )
    }
}

#[tauri::command]
pub fn desktop_collection_status(
    window: Webview,
    state: State<'_, CollectionState>,
    token: String,
) -> Result<Status, String> {
    crate::browser::require_workspace(&window)?;
    let s = state
        .0
        .lock()
        .map_err(|_| "Collection state unavailable.")?;
    if s.token != token {
        return Err("Collection is no longer active.".into());
    }
    Ok(s.clone())
}

#[tauri::command]
pub async fn desktop_collection_stop(
    window: Webview,
    app: AppHandle,
    state: State<'_, CollectionState>,
    token: String,
) -> Result<(), String> {
    crate::browser::require_workspace(&window)?;
    {
        let mut s = state
            .0
            .lock()
            .map_err(|_| "Collection state unavailable.")?;
        if s.token != token || !s.running {
            return Ok(());
        }
        s.cancelled = true;
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    return runner::stop(&app);
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        Ok(())
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
mod helper;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub mod local_ai;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
mod platform;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub(crate) use platform::{Isolated, World};
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
mod runner;

#[cfg(test)]
mod tests {
    use super::Task;

    fn task(json: &str) -> Option<Task> {
        serde_json::from_str::<Task>(json).ok().filter(Task::valid)
    }

    #[test]
    fn accepts_the_workspace_tasks() {
        for json in [
            r#"{"kind":"courses"}"#,
            r#"{"kind":"deadlines"}"#,
            r#"{"kind":"prepareSpeech"}"#,
            r#"{"kind":"collect","id":"a1-b2"}"#,
            r#"{"kind":"discover","course":"123"}"#,
            r#"{"kind":"transcribe","note":"0b6a2c1e-7f1d-4c8e-9a44-2f0a6c1d9e11"}"#,
            r#"{"kind":"follow","course":"123","run":"run-1"}"#,
            r#"{"kind":"follow","course":"123","run":null}"#,
            r#"{"kind":"transcribe","note":"n1","restart":true}"#,
        ] {
            assert!(task(json).is_some(), "{json}");
        }
    }

    #[test]
    fn refuses_malformed_tasks() {
        for json in [
            r#"{"kind":"follow","course":"12a"}"#,
            r#"{"kind":"follow","course":"","run":null}"#,
            r#"{"kind":"follow","course":"1","run":"../x"}"#,
            r#"{"kind":"transcribe","note":""}"#,
            r#"{"kind":"transcribe","note":"a/b"}"#,
            r#"{"kind":"unknown"}"#,
        ] {
            assert!(task(json).is_none(), "{json}");
        }
    }
}
