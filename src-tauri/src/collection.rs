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
    /// Collect the lecture at `movie` (a Study path) while `run` plays it.
    Lecture {
        movie: String,
        run: String,
    },
    /// Prepare the lecture before a quiz of the running Study run `run` and
    /// save the exact request text on that run. The quiz is page text that
    /// the collector validates; it never reaches Rust as anything but data.
    QuizContext {
        run: String,
        quiz: serde_json::Value,
        /// Where the quiz shows pictures and their Study addresses. The
        /// collector checks each one; `null` when there are none.
        #[serde(default)]
        pictures: serde_json::Value,
    },
}

/// A quiz is bounded by its schema (20 questions); this caps the transport.
const QUIZ_BYTES: usize = 2 * 1024 * 1024;

fn valid_course(course: &str) -> bool {
    !course.is_empty() && course.len() <= 32 && course.bytes().all(|b| b.is_ascii_digit())
}

/// `/courses/1/chapters/2/movie/3`
fn valid_movie(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    matches!(
        parts.as_slice(),
        ["", "courses", course, "chapters", chapter, "movie", movie]
            if [course, chapter, movie].iter().all(|id| valid_course(id))
    )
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
            Self::Lecture { movie, run } => valid_movie(movie) && valid_id(run),
            Self::QuizContext {
                run,
                quiz,
                pictures,
            } => {
                valid_id(run)
                    && quiz.is_object()
                    && (pictures.is_null() || pictures.is_array())
                    && [quiz, pictures].iter().all(|value| {
                        serde_json::to_string(value).is_ok_and(|text| text.len() <= QUIZ_BYTES)
                    })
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
pub mod export;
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
            r#"{"kind":"lecture","movie":"/courses/1/chapters/2/movie/3","run":"run-1"}"#,
            r#"{"kind":"transcribe","note":"n1","restart":true}"#,
            r#"{"kind":"quizContext","run":"run-1","quiz":{"title":"","statement":"x","questions":[]}}"#,
            r#"{"kind":"quizContext","run":"r","quiz":{},"pictures":[{"at":"q1","url":"https://x"}]}"#,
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
            r#"{"kind":"lecture","movie":"/courses/1/chapters/2/exercise/3","run":"run-1"}"#,
            r#"{"kind":"lecture","movie":"/courses/1/chapters/2/movie/3?x","run":"run-1"}"#,
            r#"{"kind":"lecture","movie":"/courses/1/chapters/2/movie/3"}"#,
            r#"{"kind":"unknown"}"#,
            r#"{"kind":"quizContext","run":"../x","quiz":{}}"#,
            r#"{"kind":"quizContext","run":"run-1","quiz":"code()"}"#,
            r#"{"kind":"quizContext","run":"run-1","quiz":{},"pictures":"code()"}"#,
            r#"{"kind":"quizContext","run":"run-1"}"#,
        ] {
            assert!(task(json).is_none(), "{json}");
        }
        let huge = format!(
            r#"{{"kind":"quizContext","run":"r","quiz":{{"statement":"{}"}}}}"#,
            "x".repeat(super::QUIZ_BYTES)
        );
        assert!(task(&huge).is_none());
    }
}
