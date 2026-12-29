use super::{
    helper::Helper,
    platform::{self, Isolated, World},
    valid_id, CollectionState, Status, Task,
};
use serde_json::{json, Value};
use std::{
    thread,
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Manager, State, Url, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
const RUNTIME: &str = "archive-runtime";
const FETCH: &str = "university-collection-fetch";

fn modify(app: &AppHandle, token: &str, f: impl FnOnce(&mut Status)) {
    if let Ok(mut s) = app.state::<CollectionState>().0.lock() {
        if s.token == token {
            f(&mut s);
            drop(s);
            let _ = tauri::Emitter::emit_to(app, "main", "collection-changed", ());
        }
    }
}
fn cancelled(app: &AppHandle, token: &str) -> bool {
    app.state::<CollectionState>()
        .0
        .lock()
        .map(|s| s.token != token || s.cancelled)
        .unwrap_or(true)
}
fn study_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url
            .host_str()
            .is_some_and(|h| h == "nnn.ed.nico" || h.ends_with(".nnn.ed.nico"))
}
fn local_runtime(url: &Url, main: &Url) -> bool {
    url.scheme() == main.scheme()
        && url.host_str() == main.host_str()
        && url.port_or_known_default() == main.port_or_known_default()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/archive-runtime.html"
        && url.query().is_none()
        && url.fragment().is_none()
}

fn request_fetch(world: &mut Isolated, op: &str, args: &Value) -> Result<Value, String> {
    // Validate every target before passing it to the browser, even though the
    // local collector already validates the same URLs.
    let mut host = None;
    if op == "get" {
        let url = args
            .get("url")
            .and_then(Value::as_str)
            .and_then(|s| Url::parse(s).ok())
            .filter(study_url)
            .ok_or("Unsupported Study source.")?;
        // Only the validated Study host is named in errors, never a path or query.
        host = url.host_str().map(str::to_owned);
        if let Some(range) = args.get("range").filter(|v| !v.is_null()) {
            let start = range
                .get("start")
                .and_then(Value::as_u64)
                .ok_or("Invalid media range.")?;
            let length = range
                .get("length")
                .and_then(Value::as_u64)
                .filter(|v| *v > 0)
                .ok_or("Invalid media range.")?;
            start
                .checked_add(length - 1)
                .ok_or("Invalid media range.")?;
        }
    }
    let input = serde_json::to_string(args).map_err(|_| "Invalid private request.")?;
    let operation = serde_json::to_string(op).map_err(|_| "Invalid private request.")?;
    // The code is packaged, not supplied by remote content. The engine
    // enforces normal CORS and CSP; unsupported redirects fail closed.
    #[cfg(not(all(debug_assertions, feature = "browser-fixture")))]
    let fixture_origins: [Option<String>; 2] = [None, None];
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    let fixture_origins = [crate::fixture::origin(), crate::fixture::cdn_origin()];
    let fixture = serde_json::to_string(&fixture_origins[0]).unwrap();
    let cdn = serde_json::to_string(&fixture_origins[1]).unwrap();
    let body = format!(
        "const op = {operation}; const args = {input}; const fixtureOrigin = {fixture}; const fixtureCdnOrigin = {cdn};\n{}",
        include_str!("fetch.js")
    );
    let value = world.evaluate(body)?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        // Only fixed error codes are returned from the isolated world.
        return Err(read_error(error, host.as_deref()));
    }
    Ok(value)
}

fn read_error(code: &str, host: Option<&str>) -> String {
    match (code, host) {
        ("authentication", _) => "Open ZEN Study in Zenrich and sign in, then retry.".into(),
        ("expired", _) => "Download expired. Choose Resume.".into(),
        ("aborted", _) => "The read was interrupted. Choose Resume.".into(),
        ("blocked", Some(host)) => format!(
            "The Study server {host} did not allow this read (a redirect, a cross-origin rule or no network). Check your connection, then choose Resume."
        ),
        _ => "Study refused this read. Open ZEN Study in Zenrich, check that you are signed in, then retry.".into(),
    }
}

fn clean_message(value: &str) -> String {
    if value.contains("://") {
        "Collection paused. Review Study sign-in and retry.".into()
    } else {
        value.chars().take(400).collect()
    }
}
fn run(
    app: AppHandle,
    runtime: WebviewWindow,
    fetch: Option<WebviewWindow>,
    token: String,
    task: Task,
) {
    let mut helper: Option<Helper> = None;
    let mut archive_id = None;
    let result = (|| -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(45);
        loop {
            if cancelled(&app, &token) {
                return Err("Collection stopped.".into());
            }
            if app.get_webview_window(RUNTIME).is_none() {
                return Err("Collector closed.".into());
            }
            if platform::poll(&runtime)
                .ok()
                .and_then(|v| v.get("op").and_then(Value::as_str).map(str::to_owned))
                .as_deref()
                == Some("ready")
            {
                break;
            }
            if Instant::now() >= deadline {
                return Err("Collector runtime did not start.".into());
            }
            thread::sleep(Duration::from_millis(50));
        }
        let mut world = if let Some(fetch) = &fetch {
            let mut world = Isolated::new(fetch.as_ref().clone(), World::Collection);
            // Wait for the browser to have loaded the Study origin before starting.
            loop {
                if cancelled(&app, &token) {
                    return Err("Collection stopped.".into());
                }
                let url = fetch.url().map_err(|_| "Study browser unavailable.")?;
                if fetch_origin_allowed(&url) && world.ready() {
                    break;
                }
                if Instant::now() >= deadline {
                    return Err("Study could not load. Open Study and sign in first.".into());
                }
                thread::sleep(Duration::from_millis(100));
            }
            #[cfg(all(debug_assertions, feature = "browser-fixture"))]
            if crate::fixture::origin().is_some() {
                let probe = world.evaluate("return JSON.stringify({isolated: typeof globalThis.__zenrichPageSentinel === 'undefined'});".into())?;
                if probe["isolated"].as_bool() != Some(true) {
                    return Err("Fixture page world is not isolated.".into());
                }
                if request_fetch(
                    &mut world,
                    "get",
                    &json!({"url":"https://www.nnn.ed.nico/fixture-redirect"}),
                )
                .is_ok()
                {
                    return Err("Fixture redirect was not refused.".into());
                }
            }
            Some(world)
        } else {
            None
        };
        if cancelled(&app, &token) {
            return Err("Collection stopped.".into());
        }
        let task = serde_json::to_string(&task).map_err(|_| "Invalid collection task.")?;
        runtime
            .eval(format!("window.__zenrichArchive.start({task})"))
            .map_err(|_| "Collector runtime could not start.")?;
        loop {
            if app.get_webview_window(RUNTIME).is_none() {
                return Err("Collector closed.".into());
            }
            let value = platform::poll(&runtime)?;
            let Some(op) = value.get("op").and_then(Value::as_str) else {
                thread::sleep(Duration::from_millis(15));
                continue;
            };
            if op == "finish" {
                archive_id = value
                    .get("archiveId")
                    .and_then(Value::as_str)
                    .filter(|id| valid_id(id))
                    .map(str::to_owned);
                return match value.get("error").and_then(Value::as_str) {
                    Some(error) => Err(clean_message(error)),
                    None => Ok(()),
                };
            }
            if op == "progress" {
                if let Some(message) = value.get("message").and_then(Value::as_str) {
                    modify(&app, &token, |s| s.progress = clean_message(message));
                }
                continue;
            }
            let id = value
                .get("id")
                .and_then(Value::as_u64)
                .ok_or("Invalid collector request.")?;
            let args = value.get("args").unwrap_or(&Value::Null);
            let reply = (|| -> Result<Value, String> {
                match op {
                    "get" | "read" | "close" => {
                        if cancelled(&app, &token) {
                            Err("Collection stopped.".into())
                        } else {
                            request_fetch(
                                world.as_mut().ok_or("Study browser unavailable.")?,
                                op,
                                args,
                            )
                        }
                    }
                    "helper-open" => {
                        if helper.is_none() {
                            helper = Some(Helper::start(&app)?);
                        }
                        Ok(Value::Null)
                    }
                    "helper-call" => helper.as_mut().ok_or("Local helper disconnected.")?.call(
                        args.get("method")
                            .and_then(Value::as_str)
                            .ok_or("Invalid local method.")?,
                        args.get("params").ok_or("Invalid local parameters.")?,
                    ),
                    "helper-close" => {
                        helper = None;
                        Ok(Value::Null)
                    }
                    _ => Err("Unsupported collector operation.".into()),
                }
            })();
            let reply = match reply {
                Ok(value) => json!({"value":value}),
                Err(error) => json!({"error":error}),
            };
            let payload =
                serde_json::to_string(&reply).map_err(|_| "Invalid collector response.")?;
            runtime
                .eval(format!("window.__zenrichArchive.resolve({id}, {payload})"))
                .map_err(|_| "Collector closed.")?;
        }
    })();
    drop(helper);
    if let Some(fetch) = fetch {
        let _ = fetch.close();
    }
    let _ = runtime.close();
    modify(&app, &token, |s| {
        s.running = false;
        s.archive_id = archive_id;
        s.error = result.err();
    });
}

pub(super) fn fetch_origin_allowed(url: &Url) -> bool {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    if crate::fixture::allowed(url) {
        return true;
    }
    study_url(url) && matches!(url.host_str(), Some("www.nnn.ed.nico" | "nnn.ed.nico"))
}

fn open_study(app: &AppHandle) -> Result<WebviewWindow, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Browser profile unavailable.")?
        .join("university-browser-v1");
    let study_home = "https://www.nnn.ed.nico/home".to_string();
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    let study_home = crate::fixture::origin()
        .map(|origin| format!("{origin}/collector"))
        .unwrap_or(study_home);
    let builder = WebviewWindowBuilder::new(
        app,
        FETCH,
        WebviewUrl::External(study_home.parse().unwrap()),
    )
    .title("Zenrich private Study reads")
    .visible(false)
    .skip_taskbar(true)
    .data_directory(dir)
    .devtools(false)
    .on_navigation(fetch_origin_allowed)
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .on_download(|_, _| false);
    #[cfg(target_os = "macos")]
    let builder = builder.data_store_identifier(crate::browser::profile_identifier());
    let fetch = builder
        .build()
        .map_err(|_| "Study browser could not open.")?;
    if let Err(error) = platform::initialize(&fetch) {
        let _ = fetch.close();
        return Err(error);
    }
    Ok(fetch)
}

fn needs_study(task: &Task) -> bool {
    !matches!(task, Task::PrepareSpeech | Task::Transcribe { .. })
}

pub fn start(
    window: Webview,
    app: AppHandle,
    state: State<'_, CollectionState>,
    token: String,
    task: Task,
) -> Result<(), String> {
    let needs_study = needs_study(&task);
    if needs_study && !crate::browser::study_open(&app) {
        return Err("Open ZEN Study in Zenrich and sign in first.".into());
    }
    let main = window.url().map_err(|_| "Workspace unavailable.")?;
    if app.get_webview_window(RUNTIME).is_some() || app.get_webview_window(FETCH).is_some() {
        return Err("Another collection is running.".into());
    }
    {
        let mut s = state
            .0
            .lock()
            .map_err(|_| "Collection state unavailable.")?;
        if s.running {
            return Err("Another collection is running.".into());
        }
        *s = Status {
            token: token.clone(),
            running: true,
            progress: "Preparing collection".into(),
            ..Status::default()
        };
    }
    let created = (|| -> Result<(WebviewWindow, Option<WebviewWindow>), String> {
        let fetch = if needs_study {
            Some(open_study(&app)?)
        } else {
            None
        };
        let runtime = WebviewWindowBuilder::new(
            &app,
            RUNTIME,
            WebviewUrl::App("archive-runtime.html".into()),
        )
        .title("Zenrich private collection")
        .visible(false)
        .skip_taskbar(true)
        .devtools(false)
        .on_navigation(move |url| local_runtime(url, &main))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build();
        match runtime {
            Ok(runtime) => Ok((runtime, fetch)),
            Err(_) => {
                if let Some(fetch) = fetch {
                    let _ = fetch.close();
                }
                Err("Collector runtime could not open.".into())
            }
        }
    })();
    match created {
        Ok((runtime, fetch)) => {
            thread::spawn(move || run(app, runtime, fetch, token, task));
            Ok(())
        }
        Err(error) => {
            modify(&app, &token, |s| {
                s.running = false;
                s.error = Some(error.clone());
            });
            Err(error)
        }
    }
}
pub fn stop(app: &AppHandle) -> Result<(), String> {
    if let Some(runtime) = app.get_webview_window(RUNTIME) {
        runtime
            .eval("window.__zenrichArchive?.stop()")
            .map_err(|_| "Collector closed.")?;
    }
    if let Some(fetch) = app.get_webview_window(FETCH) {
        platform::abort(&fetch);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refused_reads_name_only_the_study_host() {
        let message = read_error("blocked", Some("cdn-private.nnn.ed.nico"));
        assert!(message.contains("cdn-private.nnn.ed.nico") && !message.contains("://"));
        assert!(!message.contains("signed in"));
        assert!(read_error("blocked", None).contains("signed in"));
        assert_eq!(
            read_error("aborted", None),
            "The read was interrupted. Choose Resume."
        );
    }
    #[test]
    fn only_local_speech_tasks_run_without_study() {
        assert!(!needs_study(&Task::PrepareSpeech));
        assert!(!needs_study(&Task::Transcribe {
            note: "recording".into(),
            restart: false
        }));
        assert!(needs_study(&Task::Courses));
        assert!(needs_study(&Task::Deadlines));
        assert!(needs_study(&Task::Discover {
            course: "42".into(),
            preferred_id: None
        }));
        assert!(needs_study(&Task::Collect { id: "a".into() }));
        assert!(needs_study(&Task::Follow {
            course: "42".into(),
            run: None
        }));
        assert!(needs_study(&Task::QuizContext {
            run: "run".into(),
            quiz: serde_json::json!({}),
            pictures: serde_json::Value::Null
        }));
    }

    #[test]
    fn runtime_navigation_is_local_only() {
        let main = Url::parse("tauri://localhost/").unwrap();
        assert!(local_runtime(
            &Url::parse("tauri://localhost/archive-runtime.html").unwrap(),
            &main
        ));
        assert!(!local_runtime(
            &Url::parse("https://localhost/archive-runtime.html").unwrap(),
            &main
        ));
        assert!(!local_runtime(
            &Url::parse("tauri://localhost/index.html").unwrap(),
            &main
        ));
        assert!(!local_runtime(
            &Url::parse("tauri://localhost/archive-runtime.html?remote=1").unwrap(),
            &main
        ));
    }
    #[test]
    fn get_target_scope() {
        assert!(study_url(
            &Url::parse("https://api.nnn.ed.nico/v2/material/courses/1").unwrap()
        ));
        for value in [
            "https://nnn.ed.nico.evil.test/",
            "https://account.nicovideo.jp/",
            "http://api.nnn.ed.nico/",
            "https://api.nnn.ed.nico:8443/",
            "https://user@api.nnn.ed.nico/",
        ] {
            assert!(!study_url(&Url::parse(value).unwrap()));
        }
    }
}
