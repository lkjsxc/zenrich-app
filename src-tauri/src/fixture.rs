// Explicit debug-only integration fixture. No fixture behavior is compiled into release.
use crate::browser;
use serde_json::Value;
use std::{sync::mpsc, thread, time::Duration};
use tauri::{AppHandle, Manager, Url, Webview};

pub fn origin() -> Option<String> {
    let port: u16 = std::env::var("ZENRICH_FIXTURE_PORT").ok()?.parse().ok()?;
    Some(format!("http://127.0.0.1:{port}"))
}
/// A second origin standing in for Study's CloudFront hosts, which answer
/// `Access-Control-Allow-Origin: *` and authorize by the signed query.
pub fn cdn_origin() -> Option<String> {
    let port: u16 = std::env::var("ZENRICH_FIXTURE_CDN_PORT")
        .ok()?
        .parse()
        .ok()?;
    Some(format!("http://127.0.0.1:{port}"))
}
pub fn allowed(url: &Url) -> bool {
    origin().is_some_and(|origin| url.origin().ascii_serialization() == origin)
        && url.username().is_empty()
        && url.password().is_none()
}
fn evaluate(window: &Webview, js: &str) -> Result<Value, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .eval_with_callback(js, move |value| {
            let _ = tx.send(value);
        })
        .map_err(|_| "eval failed")?;
    let raw = rx
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "eval timeout")?;
    let value: String = serde_json::from_str(&raw).unwrap_or(raw);
    serde_json::from_str(&value).map_err(|_| "eval invalid".into())
}
fn wait(window: &Webview, expression: &str) -> Result<Value, String> {
    wait_seconds(window, expression, 30)
}
fn wait_seconds(window: &Webview, expression: &str, seconds: u32) -> Result<Value, String> {
    for _ in 0..seconds * 4 {
        if let Ok(v) = evaluate(window, expression) {
            if !v.is_null() {
                return Ok(v);
            }
        }
        thread::sleep(Duration::from_millis(250));
    }
    Err("fixture wait timeout".into())
}
fn screenshot(name: &str) {
    if let Ok(dir) = std::env::var("ZENRICH_QA_REPORT") {
        let path = std::path::Path::new(&dir).join(name);
        let _ = std::process::Command::new("import")
            .args(["-window", "root"])
            .arg(path)
            .status();
    }
}
fn public_qa(app: AppHandle) {
    let result = (|| -> Result<(), String> {
        let study = tab(&app, "https://www.nnn.ed.nico/home".parse().unwrap())?;
        thread::sleep(Duration::from_secs(8));
        let study_state = evaluate(&study, "JSON.stringify({host:location.hostname,ready:document.readyState,body:!!document.body?.innerText.trim()})")?;
        report(&format!("public Study: {study_state}"));
        screenshot("study-login.png");
        let _ = study.close();
        let portal = tab(
            &app,
            "https://portal.zen.ac.jp/uprx/ShibbolethAuthServlet"
                .parse()
                .unwrap(),
        )?;
        thread::sleep(Duration::from_secs(10));
        let portal_state = evaluate(&portal, "JSON.stringify({host:location.hostname,ready:document.readyState,body:!!document.body?.innerText.trim()})")?;
        report(&format!("public Portal SSO: {portal_state}"));
        screenshot("portal-sso.png");
        Ok(())
    })();
    if let Err(e) = result {
        report(&format!("PUBLIC FAIL: {e}"));
        app.exit(1);
    } else {
        app.exit(0);
    }
}
/// Open an embedded tab, shown alone at a fixed area of the workspace window.
fn tab(app: &AppHandle, url: Url) -> Result<Webview, String> {
    let label = browser::open_tab(app, url)?;
    show(app, &label, 800.0, 520.0)?;
    app.get_webview(&label).ok_or_else(|| "missing tab".into())
}
/// Place one tab, as a tile would, and hide every other tab.
fn show(app: &AppHandle, label: &str, width: f64, height: f64) -> Result<(), String> {
    let bounds = browser::valid_bounds(240.0, 170.0, width, height).ok_or("bounds")?;
    browser::layout(app, vec![(label.to_string(), bounds)])
}
fn size(view: &Webview) -> Result<Value, String> {
    evaluate(
        view,
        "JSON.stringify({w:innerWidth,h:innerHeight,state:document.visibilityState})",
    )
}
/// Wait up to 5 s for the page to report `w`x`h`; on failure, describe what
/// the native side thinks the bounds are.
fn sized(app: &AppHandle, view: &Webview, w: u64, h: u64) -> Result<Value, String> {
    let mut last = Value::Null;
    for _ in 0..20 {
        last = size(view)?;
        if last["w"] == w && last["h"] == h {
            return Ok(last);
        }
        thread::sleep(Duration::from_millis(250));
    }
    let native = view
        .bounds()
        .map(|b| format!("{b:?}"))
        .unwrap_or_else(|_| "unavailable".into());
    let window = app
        .get_window("main")
        .and_then(|w| Some((w.inner_size().ok()?, w.scale_factor().ok()?)))
        .map(|(s, f)| format!("{}x{} @{f}", s.width, s.height))
        .unwrap_or_default();
    Err(format!(
        "page {last} native {native} window {window} children {}",
        app.webviews().len()
    ))
}
/// Ctrl+`letter` inside a page. Linux delivers a real GTK key event to the
/// engine; elsewhere the native key hook cannot be driven headlessly, so the
/// fixture enters at the shared dispatcher.
fn press(app: &AppHandle, view: &Webview, letter: char) {
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        browser::keys::press_ctrl(view, letter);
    }
    #[cfg(not(target_os = "linux"))]
    {
        use browser::keys::{dispatch, Shortcut};
        let shortcut = if letter == 't' {
            Shortcut::NewTab
        } else {
            Shortcut::CloseTab
        };
        dispatch(app, view.label(), shortcut);
    }
}
/// Saved Study runs, read from the workspace database.
const STUDY_RUNS: &str = "window.__runs=null;(async()=>{const db=await new Promise((ok,no)=>{const q=indexedDB.open('zenrich');q.onsuccess=()=>ok(q.result);q.onerror=no});const all=await new Promise((ok,no)=>{const q=db.transaction('studyRuns').objectStore('studyRuns').getAll();q.onsuccess=()=>ok(q.result);q.onerror=no});db.close();window.__runs=all.map(r=>({status:r.status,phase:r.checkpoint.phase,completed:r.checkpoint.completed,skipped:r.checkpoint.skipped,attempts:r.checkpoint.attempts,index:r.checkpoint.index,message:r.checkpoint.message,session:r.session,chapters:r.plan.chapters.map(c=>c.path),quizzes:r.plan.quizzes,labels:r.checkpoint.labels,notices:r.checkpoint.notices.map(n=>n.failed?n.basis+' failed':n.basis),context:r.checkpoint.context&&{status:r.checkpoint.context.status,sources:r.checkpoint.context.sources.map(s=>s.title),sent:r.checkpoint.context.prompt.includes('two plus two is 4.')&&r.checkpoint.context.prompt.includes('Synthetic CDN attachment text.')}}))})().catch(e=>window.__runs={error:String(e)})";
fn study_runs(main: &Webview) -> Result<Value, String> {
    main.eval(STUDY_RUNS).map_err(|_| "read runs")?;
    wait(main, "JSON.stringify(window.__runs)")
}
/// The lecture's transcript as "Save transcripts as you go" keeps it; the
/// fixture has no speech model, so it is saved here instead.
const LECTURE: &str = "window.__seeded=null;(async()=>{const db=await new Promise((ok,no)=>{const q=indexedDB.open('zenrich');q.onsuccess=()=>ok(q.result);q.onerror=no});await new Promise((ok,no)=>{const t=db.transaction('courseArchives','readwrite');t.objectStore('courseArchives').put({id:'fixture-course-1',courseId:'1',title:'Synthetic course',sourceUrl:'https://www.nnn.ed.nico/courses/1',chapters:[{id:'2',title:'Synthetic chapter',order:0}],items:[{id:'1-2-audio-1',courseId:'1',chapterId:'2',materialId:'1',chapterTitle:'Synthetic chapter',title:'Short video',order:0,kind:'audio',sourceUrl:'https://www.nnn.ed.nico/courses/1/chapters/2/movie/1',selected:true,status:'done',text:'[00:00–00:02] In this lecture, two plus two is 4.',files:[]}],createdAt:1,updatedAt:1,keepVideo:false});t.oncomplete=ok;t.onerror=no});db.close();window.__seeded=true})().catch(e=>window.__seeded=String(e))";
/// Study inside the tab: the workspace's Study panel starts a course run;
/// the runner, in an isolated world, reads the course, opens the chapter
/// (two full navigations, each attaching the runner again) and plays the
/// video through the official player. At the short quiz the private
/// collector prepares the lecture, local AI (a stand-in that answers only
/// from the lecture text: quiz_helper.py) answers, and the runner checks the
/// answer once on the synthetic page. A written question about a figure follows,
/// then the run finishes. When local AI always fails, another quiz with choices
/// comes first instead and the fallback pick gets it wrong:
/// the run tries each other choice once until the page accepts one. The page world
/// tampers with play() and querySelectorAll and never sees the runner. The
/// player is stuck twice: the run reloads the page, then pauses and plays. It is
/// then paused from outside once, and the run plays it on. The first quiz page
/// stays empty once, and the run opens the chapter again by itself.
fn study(app: &AppHandle, main: &Webview, origin: &str) -> Result<(), String> {
    main.eval(LECTURE).map_err(|_| "seed lecture")?;
    if wait(main, "JSON.stringify(window.__seeded)")? != true {
        return Err("seed lecture failed".into());
    }
    // The volume of new tabs, set in Settings before any lesson is open.
    main.eval("location.hash='#/settings'")
        .map_err(|_| "open settings")?;
    wait(
        main,
        "JSON.stringify((i=>{if(!i)return null;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'35');i.dispatchEvent(new Event('input',{bubbles:true}));return true})(document.querySelector('.settings-section .tab-volume input')))",
    )
    .map_err(|e| format!("volume in Settings: {e}"))?;
    thread::sleep(Duration::from_secs(1));
    main.eval(format!(
        "location.hash='#/browser';window.__TAURI_INTERNALS__.invoke('browser_open',{{url:'{origin}/courses/1/chapters/2'}})"
    ))
    .map_err(|_| "open chapter")?;
    thread::sleep(Duration::from_secs(2));
    let tab = browser::active(app)
        .and_then(|label| app.get_webview(&label))
        .ok_or("no chapter tab")?;
    wait(
        &tab,
        "JSON.stringify(document.body?.innerText.includes('Four-choice practice') || null)",
    )
    .map_err(|e| format!("chapter page: {e}"))?;
    main.eval("document.querySelector('button[aria-label=\"Study helper\"]').click()")
        .map_err(|_| "open study panel")?;
    let listed = wait(
        main,
        "JSON.stringify(document.getElementById('study-start')?.options.length || null)",
    )
    .map_err(|e| {
        let shown = evaluate(main, "JSON.stringify({hash:location.hash,tabs:[...document.querySelectorAll('[role=tab]')].map(t=>t.id+(t.getAttribute('aria-selected')==='true'?'*':'')),panel:document.querySelector('.browser-side')?.innerText.slice(0,200)??null})");
        format!("study panel: {e} {shown:?}")
    })?;
    let failing = std::env::var("ZENRICH_FIXTURE_AI").as_deref() == Ok("fail");
    let quizzes = 2;
    if listed != quizzes + 1 {
        return Err(format!("study panel materials: {listed}"));
    }
    let beside = evaluate(
        main,
        "JSON.stringify((v=>({w:Math.round(v.width),h:Math.round(v.height),right:Math.round(v.right),panel:Math.round(document.querySelector('.browser-side[data-side=study]')?.getBoundingClientRect().left ?? -1)}))(document.querySelector('.browser-viewport').getBoundingClientRect()))",
    )?;
    thread::sleep(Duration::from_millis(500));
    let page = size(&tab)?;
    if page["w"] != beside["w"] || beside["panel"].as_i64() < beside["right"].as_i64() {
        return Err(format!("study panel layout: viewport {beside} page {page}"));
    }
    screenshot("study-panel.png");
    main.eval(
        "document.querySelector('.browser-side[data-side=study] .study-start-button').click()",
    )
    .map_err(|_| "start run")?;
    // Pacing keeps 10 s between page actions: course page, chapter, video,
    // quiz, answer. Allow for all of them and the lecture preparation.
    let mut runs = Value::Null;
    let mut heard = Value::Null;
    for _ in 0..480 {
        thread::sleep(Duration::from_secs(1));
        // What the engine plays at; the page only sees its own 0.8.
        if let Some(volume) = browser::study::probe(
            app,
            "const v=[...document.querySelectorAll('iframe')].map(f=>f.contentDocument?.querySelector('video')).find(Boolean);return JSON.stringify(v&&v.currentTime>0.5?v.volume.toFixed(2):null);",
        )
        .filter(|v| !v.is_null())
        {
            heard = volume;
        }
        runs = study_runs(main)?;
        if runs[0]["status"] != "running" && !runs[0]["status"].is_null() {
            break;
        }
    }
    let run = &runs[0];
    // The stand-in answers only the retry with an answer schema. When it
    // always fails, both questions get a fallback pick. The first is wrong and
    // its right choice is the last one: four submissions, then the other quiz.
    let submissions = if failing { 5 } else { 2 };
    let notices = if failing {
        serde_json::json!(["guess", "guess"])
    } else {
        // Local AI looked at pictures, so its answers are ones to check.
        serde_json::json!(["unsure", "unsure"])
    };
    if runs.as_array().map(Vec::len) != Some(1)
        || run["status"] != "done"
        || run["completed"] != quizzes + 1
        || run["index"] != quizzes + 1
        || run["attempts"] != quizzes
        || run["quizzes"] != true
        || run["notices"] != notices
        || run["chapters"] != serde_json::json!(["/courses/1/chapters/2"])
        || run["context"]
            != serde_json::json!({"status": "ready", "sources": [
                "Short video",
                "Short video · Lecture materials",
                "Short video · Lecture materials · Document 1 of 2",
                "Short video · Lecture materials · Image 2 of 2"
            ], "sent": true})
        || !run["session"]
            .as_str()
            .is_some_and(|s| s.starts_with("desktop-"))
        || !run["message"]
            .as_str()
            .is_some_and(|m| m.starts_with("Videos and short quizzes finished"))
    {
        screenshot("study-failed.png");
        let panel = evaluate(
            main,
            "JSON.stringify(document.querySelector('.browser-side[data-side=study]')?.innerText ?? null)",
        )
        .unwrap_or_default();
        return Err(format!("study run: {runs}; panel {panel}"));
    }
    let seen = evaluate(
        &tab,
        "JSON.stringify({runner:typeof window.__zenrichRunner,stuck:sessionStorage.stuck,blank:sessionStorage.blank,volume:sessionStorage.volume,poisoned:window.__poisoned,counts:document.getElementById('counts').textContent,watched:document.getElementById('watched').textContent,path:location.pathname})",
    )?;
    // No answer is checked twice by the page. The run above counts only a
    // 合格 result as completed; the finished chapter's material is closed.
    if seen["runner"] != "undefined"
        || seen["poisoned"] != 0
        || seen["stuck"] != "halted"
        || seen["blank"] != "once"
        || seen["volume"] != "0.80"
        || heard != "0.28"
        || seen["counts"] != format!("Submissions: {submissions}")
        || seen["watched"] != "視聴済み"
        || seen["path"] != "/courses/1/chapters/2"
    {
        return Err(format!("study page: {seen}; heard at {heard}"));
    }
    // The run is finished: the panel shows it and offers neither Pause nor Resume.
    let panel = wait(
        main,
        "JSON.stringify((p=>{const b=[...(p?.querySelectorAll('button')??[])].map(x=>x.textContent.trim());return p?.innerText.includes('Videos and short quizzes finished')&&p.innerText.includes('Answer quizzes with AI')&&!b.includes('Resume saved run')&&!b.includes('Pause')||null})(document.querySelector('.browser-side[data-side=study]')))",
    )
    .map_err(|e| format!("finished study panel: {e}"))?;
    let review = evaluate(
        main,
        "JSON.stringify(document.querySelector('.study-failed')?.innerText ?? '')",
    )?;
    println!("Study run with {quizzes} quiz(zes): {run}; review {review}");
    if review != "" {
        return Err(format!("quizzes to review: {review}"));
    }
    screenshot("study-finished.png");
    // Transcription has its own helper tab beside the page; it is on.
    main.eval("document.querySelector('.browser-side [id^=browser-side-transcript]').click()")
        .map_err(|_| "open transcript helper")?;
    wait(
        main,
        "JSON.stringify(document.querySelector('.browser-side[data-side=transcript] .study-transcripts input')?.checked || null)",
    )
    .map_err(|e| format!("transcript helper: {e}"))?;
    // The finished video starts one background transcript pass for the
    // course (after a short delay); its outcome is shown in the panel. The
    // fixture serves no API for this course, so the pass reports the read
    // error and offers Retry.
    let mut transcripts = Value::Null;
    for _ in 0..60 {
        thread::sleep(Duration::from_secs(1));
        transcripts = evaluate(
            main,
            "JSON.stringify(document.querySelector('.study-transcripts [role=status]')?.textContent ?? null)",
        )?;
        if transcripts.as_str().is_some_and(|t| {
            t.starts_with("Transcripts paused") || t.starts_with("Transcripts saved")
        }) {
            break;
        }
    }
    if !transcripts
        .as_str()
        .is_some_and(|t| t.starts_with("Transcripts "))
    {
        screenshot("study-transcripts-failed.png");
        return Err(format!("transcripts after a finished video: {transcripts}"));
    }
    screenshot("study-transcripts.png");
    report(&format!(
        "study in tab: run {run}; page {seen}; panel shows the finished run {panel}; transcripts {transcripts}"
    ));
    Ok(())
}
/// Opt-in: a real local transcription of a speech file through the desktop
/// collector and the local helper (models download on first use).
fn transcribe(main: &Webview, path: &std::ffi::OsStr) -> Result<(), String> {
    let bytes = std::fs::read(path).map_err(|_| "read speech file")?;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    main.eval(format!(
        "const SPEECH_HEX = \"{hex}\";\n{}",
        include_str!("fixture-transcribe.js")
    ))
    .map_err(|_| "transcribe eval")?;
    for _ in 0..(26 * 60) {
        thread::sleep(Duration::from_secs(1));
        let result = evaluate(main, "JSON.stringify(window.fixtureTranscript ?? null)")?;
        if result.is_null() {
            continue;
        }
        if result["ok"] != true {
            return Err(format!("local transcription failed: {result}"));
        }
        report(&format!("local transcription: {result}"));
        return Ok(());
    }
    Err("local transcription timeout".into())
}
/// Host and path of every university view, never a query or fragment.
fn views(app: &AppHandle) -> String {
    let mut out: Vec<String> = app
        .webviews()
        .into_iter()
        .filter(|(label, _)| label.starts_with("university-"))
        .map(|(label, view)| {
            let place = view
                .url()
                .map(|u| format!("{}{}", u.host_str().unwrap_or(""), u.path()))
                .unwrap_or_else(|_| "?".into());
            format!("{label}={place}")
        })
        .collect();
    out.sort();
    out.join(" ")
}
/// Probe the two reported breakages against the public sites, signed out:
/// where ZEN Portal leads, and whether a university page can reach the camera.
/// Prints `FIXTURE probe …` lines and never types into a page.
/// A script click is not a user gesture, so engines refuse the new window it
/// asks for. Let the probe's page open windows as a real click would.
fn allow_script_windows(view: &Webview) {
    let _ = view.with_webview(|platform| {
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::{SettingsExt, WebViewExt};
            if let Some(settings) = WebViewExt::settings(&platform.inner()) {
                settings.set_javascript_can_open_windows_automatically(true);
                // A container has no camera; WebKitGTK's mock device
                // exercises the permission path instead.
                settings.set_enable_mock_capture_devices(true);
            }
        }
        #[cfg(target_os = "macos")]
        unsafe {
            let view = &*platform.inner().cast::<objc2_web_kit::WKWebView>();
            view.configuration()
                .preferences()
                .setJavaScriptCanOpenWindowsAutomatically(true);
        }
        #[cfg(windows)]
        let _ = platform;
    });
}
fn public_probe(app: AppHandle) {
    let result = (|| -> Result<(), String> {
        // The workspace's Portal link (PORTAL_HOME in src/core/browser-tabs.ts).
        let entry = tab(
            &app,
            "https://portal.zen.ac.jp/uprx/ShibbolethAuthServlet"
                .parse()
                .unwrap(),
        )?;
        thread::sleep(Duration::from_secs(10));
        report(&format!("probe portal entry -> {}", views(&app)));
        browser::perform(&app, entry.label(), "close")?;
        // ZEN's student sign-in page, where the bare Portal address leads.
        let portal = tab(&app, "https://portal.zen.ac.jp/".parse().unwrap())?;
        thread::sleep(Duration::from_secs(10));
        report(&format!("probe portal home -> {}", views(&app)));
        allow_script_windows(&portal);
        let link = evaluate(&portal, "JSON.stringify((()=>{const a=document.querySelector('a[href*=\"ShibbolethAuthServlet\"]');if(!a)return 'none';let prevented=null;addEventListener('click',e=>{prevented=e.defaultPrevented},{once:true});a.click();return (a.target||'self')+(prevented?' cancelled by a script':'')})())")?;
        report(&format!("probe portal link target {link}"));
        thread::sleep(Duration::from_secs(10));
        report(&format!("probe after portal link -> {}", views(&app)));
        // What the newest tab shows (public, signed-out page text).
        if let Some((_, newest)) = app
            .webviews()
            .into_iter()
            .filter(|(label, _)| label.starts_with("university-tab-"))
            .max_by_key(|(label, _)| {
                label
                    .trim_start_matches("university-tab-")
                    .parse::<u64>()
                    .unwrap_or(0)
            })
        {
            let seen = evaluate(&newest, "JSON.stringify(document.title+' | '+(document.body?.innerText||'').replace(/\\s+/g,' ').slice(0,200))")?;
            report(&format!("probe newest tab shows {seen}"));
        }
        // Listing devices never prompts; requesting the camera shows the
        // system prompt on first use, so the probe asks only when told to.
        let camera = if std::env::var_os("ZENRICH_PROBE_CAMERA").is_some() {
            "window.__cam='pending';navigator.mediaDevices?navigator.mediaDevices.getUserMedia({video:true}).then(s=>{window.__cam='granted';s.getTracks().forEach(t=>t.stop())},e=>window.__cam=e.name):window.__cam='no mediaDevices'"
        } else {
            "window.__cam='pending';navigator.mediaDevices?navigator.mediaDevices.enumerateDevices().then(d=>window.__cam='devices '+d.map(x=>x.kind).join(','),e=>window.__cam=e.name):window.__cam='no mediaDevices'"
        };
        // WebKit holds capture requests from hidden pages; show this tab.
        browser::perform(&app, portal.label(), "activate")?;
        thread::sleep(Duration::from_secs(1));
        portal.eval(camera).map_err(|_| "camera eval")?;
        thread::sleep(Duration::from_secs(8));
        let state = evaluate(&portal, "JSON.stringify(String(window.__cam))")?;
        report(&format!(
            "probe camera on {} -> {state}",
            portal
                .url()
                .map(|u| u.host_str().unwrap_or("").to_string())
                .unwrap_or_default()
        ));
        Ok(())
    })();
    if let Err(e) = result {
        report(&format!("PROBE FAIL: {e}"));
    }
    app.exit(0);
}
fn report(message: &str) {
    println!("FIXTURE {message}");
}
// This mode deliberately has no fixture origin. It uses the packaged
// helper and the regular local command path, with no mock university site.
fn local_speech(app: &AppHandle, path: &std::ffi::OsStr) -> Result<(), String> {
    let main = app.get_webview("main").ok_or("missing main")?;
    wait(&main, "JSON.stringify(document.readyState === 'complete' && window.__TAURI_INTERNALS__ ? true : null)")?;
    if browser::study_open(app) || !views(app).is_empty() {
        return Err("unexpected university view".into());
    }
    main.eval(include_str!("fixture-prepare.js"))
        .map_err(|_| "speech setup eval")?;
    let status = wait_seconds(
        &main,
        "JSON.stringify(window.fixturePreparation ?? null)",
        1200,
    )?;
    if evaluate(&main, "JSON.stringify(window.fixtureColdReady === true)")? == true {
        report("first speech setup passed");
    }
    if status != "ready" {
        return Err(format!("speech setup failed: {status}"));
    }
    report("cached speech setup passed and courses rejected");
    transcribe(&main, path)?;
    if browser::study_open(app) || !views(app).is_empty() {
        return Err("unexpected university view".into());
    }
    let text = evaluate(&main, "JSON.stringify(window.fixtureTranscript.text)")?;
    let text = text.as_str().unwrap_or_default().to_lowercase();
    let hits = ["hello", "lecture", "transcription", "mathematics"]
        .iter()
        .filter(|word| text.contains(**word))
        .count();
    if hits < 3 {
        return Err("synthetic speech mismatch".into());
    }
    report(&format!("matched {hits} of 4 words without Study"));
    Ok(())
}
pub fn start(app: AppHandle) {
    if let Some(path) = std::env::var_os("ZENRICH_FIXTURE_LOCAL_SPEECH") {
        thread::spawn(move || match local_speech(&app, &path) {
            Ok(()) => {
                report("PASS");
                app.exit(0);
            }
            Err(error) => {
                report(&format!("FAIL: {error}"));
                app.exit(1);
            }
        });
        return;
    }
    let Some(origin) = origin() else {
        match std::env::var("ZENRICH_PUBLIC_QA").as_deref() {
            Ok("probe") => {
                thread::spawn(move || public_probe(app));
            }
            Ok(_) => {
                thread::spawn(move || public_qa(app));
            }
            Err(_) => {}
        }
        return;
    };
    thread::spawn(move || {
        let result = (|| -> Result<(), String> {
            let main = app.get_webview("main").ok_or("missing main")?;
            let url = Url::parse(&format!("{origin}/home")).map_err(|_| "url")?;
            let remote = tab(&app, url)?;
            let label = remote.label().to_string();
            let denied = wait(&remote, "JSON.stringify(window.fixtureDenied ?? null)")?;
            if denied.get("allDenied").and_then(Value::as_bool) != Some(true) {
                return Err(format!("remote IPC denial failed: {denied}"));
            }
            report(&format!("remote IPC rejected {}", denied["count"]));
            screenshot("remote-ipc-denied.png");
            // The tab is inside the workspace window at the requested area.
            let shown =
                sized(&app, &remote, 800, 520).map_err(|e| format!("embedded tab bounds: {e}"))?;
            screenshot("embedded-tab.png");
            show(&app, &label, 640.0, 400.0)?;
            thread::sleep(Duration::from_millis(500));
            let resized = size(&remote)?;
            if resized["w"] != 640 || resized["h"] != 400 {
                return Err(format!("embedded tab resize: {resized}"));
            }
            // macOS only: there the workspace view spans the title bar and
            // WebKit starts the page below it, so a tab framed at the page's
            // CSS y must land that inset lower.
            #[cfg(target_os = "macos")]
            {
                let scale = main.window().scale_factor().map_err(|e| e.to_string())?;
                let page = evaluate(&main, "JSON.stringify(innerHeight)")?
                    .as_f64()
                    .ok_or("workspace height")?;
                let window = main.bounds().map_err(|e| e.to_string())?;
                let tab = remote.bounds().map_err(|e| e.to_string())?;
                let inset = window.size.to_logical::<f64>(scale).height - page;
                let top = tab.position.to_logical::<f64>(scale).y;
                if inset < 1.0 || (top - (170.0 + inset)).abs() > 1.0 {
                    return Err(format!("embedded tab top {top}, page inset {inset}"));
                }
                report(&format!("embedded tab below title bar inset {inset}"));
            }
            browser::layout(&app, vec![])?;
            thread::sleep(Duration::from_millis(500));
            let hidden = size(&remote)?;
            show(&app, &label, 640.0, 400.0)?;
            thread::sleep(Duration::from_millis(500));
            let workspace = evaluate(
                &main,
                "JSON.stringify({w:innerWidth,h:innerHeight,ready:document.readyState})",
            )?;
            report(&format!(
                "embedded tab bounds {shown} resized {resized} hidden {hidden} workspace {workspace}"
            ));
            let lecture = std::env::var_os("ZENRICH_FIXTURE_LECTURE").is_some();
            main.eval(format!(
                "const FIXTURE_LECTURE = {lecture};\n{}",
                include_str!("fixture-main.js")
            ))
            .map_err(|_| "main eval failed")?;
            let result = wait_seconds(
                &main,
                "JSON.stringify(window.fixtureResult ?? null)",
                if lecture { 26 * 60 } else { 30 },
            )?;
            if result.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err(format!("local collection failed: {result}"));
            }
            report(&format!("collection and workspace records: {result}"));
            if let Some(path) = std::env::var_os("ZENRICH_FIXTURE_SPEECH") {
                transcribe(&main, &path)?;
            }
            remote
                .eval("location.href='/page2'")
                .map_err(|_| "navigate")?;
            thread::sleep(Duration::from_secs(1));
            if remote.url().map_err(|_| "address")?.path() != "/page2" {
                return Err("navigation failed".into());
            }
            browser::perform(&app, &label, "back")?;
            thread::sleep(Duration::from_secs(1));
            if remote.url().map_err(|_| "address")?.path() != "/home" {
                return Err("back failed".into());
            }
            browser::perform(&app, &label, "forward")?;
            thread::sleep(Duration::from_secs(1));
            if remote.url().map_err(|_| "address")?.path() != "/page2" {
                return Err("forward failed".into());
            }
            browser::perform(&app, &label, "reload")?;
            thread::sleep(Duration::from_secs(1));
            remote
                .eval("location.href='http://127.0.0.1:1/private'")
                .map_err(|_| "blocked navigation")?;
            thread::sleep(Duration::from_secs(1));
            if remote.url().map_err(|_| "address")?.path() != "/page2" {
                return Err("blocked link navigated".into());
            }
            let _ = main.set_focus();
            thread::sleep(Duration::from_millis(800));
            screenshot("blocked-link.png");
            report("navigation/back/forward/reload/blocked link verified");
            // A saved download is readable by the workspace for Library import.
            remote
                .eval("location.href='/handout-download'")
                .map_err(|_| "download")?;
            main.eval(
                "window.__download=null;(async()=>{for(let i=0;i<40;++i){const v=await window.__TAURI_INTERNALS__.invoke('browser_views');const d=v.tabs.map(t=>t.download).find(Boolean);if(d){const b=await window.__TAURI_INTERNALS__.invoke('browser_download_read',{id:d.id});window.__download={name:d.name,text:new TextDecoder().decode(b)};return}await new Promise(r=>setTimeout(r,250))}window.__download={error:'no download',status:(await window.__TAURI_INTERNALS__.invoke('browser_views')).tabs.map(t=>t.status+' @'+t.address)}})().catch(e=>window.__download={error:String(e)})",
            )
            .map_err(|_| "download read")?;
            let download = wait(&main, "JSON.stringify(window.__download)")?;
            // The engine picks the suggested name: the ubuntu-latest CI
            // runner's WebKitGTK replaces spaces with underscores (measured:
            // run 49296531517), Arch's WebKitGTK and WebView2 keep them.
            let named = ["Week 3 handout.txt", "Week_3_handout.txt"]
                .iter()
                .any(|name| download["name"] == *name);
            if !named || download["text"] != "Synthetic downloaded handout." {
                return Err(format!("download import: {download}"));
            }
            report(&format!("download saved and read back {download}"));
            // "Save page" reads the page from an isolated world: the page
            // world's own patches to Selection do not reach the capture.
            remote
                .eval("Selection.prototype.toString=()=>'tampered';document.title='Week 3 reading';const r=document.createRange();r.selectNodeContents(document.querySelector('h1'));getSelection().removeAllRanges();getSelection().addRange(r);")
                .map_err(|_| "select")?;
            thread::sleep(Duration::from_millis(500));
            main.eval(format!(
                "window.__capture=null;window.__TAURI_INTERNALS__.invoke('browser_capture',{{label:'{label}'}}).then(c=>window.__capture=c,e=>window.__capture={{error:String(e)}})"
            ))
            .map_err(|_| "capture")?;
            let capture = wait(&main, "JSON.stringify(window.__capture)")?;
            if capture["text"] != "Synthetic Study fixture"
                || capture["title"] != "Week 3 reading"
                || capture["url"] != origin.as_str()
                || capture["site"] != "study"
                || capture.get("mediaTime").is_some()
            {
                return Err(format!("page capture: {capture}"));
            }
            report(&format!("page capture from isolated world {capture}"));
            let url = Url::parse(&format!("{origin}/home")).map_err(|_| "url")?;
            let second = tab(&app, url)?;
            thread::sleep(Duration::from_millis(800));
            let second_size = size(&second)?;
            let first_hidden = size(&remote)?;
            if second_size["w"] != 800 || second_size["h"] != 520 {
                return Err(format!("second tab bounds: {second_size}"));
            }
            screenshot("second-tab.png");
            browser::perform(&app, second.label(), "close")?;
            thread::sleep(Duration::from_millis(800));
            if app.get_webview(second.label()).is_some() {
                return Err("closed tab still exists".into());
            }
            // The workspace shows the neighbour in the closed tab's tile.
            show(&app, &label, 800.0, 520.0)?;
            thread::sleep(Duration::from_millis(800));
            let first_again = size(&remote)?;
            if first_again["w"] != 800 || first_again["state"] != "visible" {
                return Err(format!("first tab after close: {first_again}"));
            }
            report(&format!(
                "second tab {second_size} while first {first_hidden}; after close first {first_again}"
            ));
            // The workspace places tabs itself: open one through the same
            // command the UI uses and compare the page with the viewport.
            main.eval(format!(
                "location.hash='#/browser';window.__TAURI_INTERNALS__.invoke('browser_open',{{url:'{origin}/home'}})"
            ))
            .map_err(|_| "workspace open")?;
            thread::sleep(Duration::from_secs(3));
            let area = evaluate(
                &main,
                "JSON.stringify((r=>({w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.left),y:Math.round(r.top)}))(document.querySelector('.browser-viewport').getBoundingClientRect()))",
            )?;
            let shown = browser::active(&app)
                .and_then(|label| app.get_webview(&label))
                .ok_or("no visible tab")?;
            let page = size(&shown)?;
            if page["w"] != area["w"] || page["h"] != area["h"] || page["state"] != "visible" {
                return Err(format!("workspace layout: viewport {area} page {page}"));
            }
            screenshot("browser-route.png");
            // Save to Library sits beside the page: the page narrows to the
            // viewport and nothing of the workspace lies over it.
            main.eval("document.querySelector('[aria-label=\"Save to Library\"]').click()")
                .map_err(|_| "open save panel")?;
            thread::sleep(Duration::from_secs(1));
            let beside = evaluate(
                &main,
                "JSON.stringify((v=>({w:Math.round(v.width),h:Math.round(v.height),right:Math.round(v.right),panel:Math.round(document.querySelector('.browser-side[data-side=save]')?.getBoundingClientRect().left ?? -1)}))(document.querySelector('.browser-viewport').getBoundingClientRect()))",
            )?;
            let narrowed = size(&shown)?;
            if narrowed["w"] != beside["w"]
                || narrowed["h"] != beside["h"]
                || beside["panel"].as_i64() < beside["right"].as_i64()
                || narrowed["w"] == page["w"]
            {
                return Err(format!(
                    "save panel layout: viewport {beside} page {narrowed}"
                ));
            }
            screenshot("save-panel.png");
            main.eval("document.querySelector('[aria-label=\"Save to Library\"]').click()")
                .map_err(|_| "close save panel")?;
            thread::sleep(Duration::from_secs(1));
            if size(&shown)?["w"] != page["w"] {
                return Err("page did not widen after closing Save to Library".into());
            }
            report(&format!(
                "save panel beside page: viewport {beside} page {narrowed}"
            ));
            main.eval("location.hash='#/library'")
                .map_err(|_| "leave browser")?;
            thread::sleep(Duration::from_secs(1));
            let away = size(&shown)?;
            if away["state"] != "hidden" {
                return Err(format!("page visible outside Browser: {away}"));
            }
            screenshot("library-route.png");
            report(&format!(
                "workspace-driven layout viewport {area} page {page}; on Library {away}"
            ));
            // Browser shortcuts pressed inside a page reach the workspace.
            main.eval("location.hash='#/browser'")
                .map_err(|_| "back to browser")?;
            thread::sleep(Duration::from_secs(1));
            press(&app, &shown, 't');
            thread::sleep(Duration::from_secs(1));
            let new_tab = evaluate(
                &main,
                "JSON.stringify(document.body.innerText.includes('Where to?'))",
            )?;
            let behind = size(&shown)?;
            if new_tab != true || behind["state"] != "hidden" {
                return Err(format!("Ctrl+T in page: new tab {new_tab} page {behind}"));
            }
            main.eval(format!(
                "document.getElementById('tab-{}').click()",
                shown.label()
            ))
            .map_err(|_| "select tab")?;
            thread::sleep(Duration::from_secs(1));
            press(&app, &shown, 'w');
            thread::sleep(Duration::from_secs(1));
            if app.get_webview(shown.label()).is_some() {
                return Err("Ctrl+W in page did not close the tab".into());
            }
            report(&format!(
                "page shortcuts: Ctrl+T showed New tab ({}), Ctrl+W closed the tab",
                if cfg!(target_os = "linux") {
                    "GTK key event"
                } else {
                    "dispatched"
                }
            ));
            study(&app, &main, &origin)?;
            report("PASS");
            Ok(())
        })();
        if let Err(e) = result {
            report(&format!("FAIL: {e}"));
            app.exit(1);
        } else {
            app.exit(0);
        }
    });
}
