//! The university browser embedded in the workspace window.
//!
//! Tabs are child webviews of the main window, placed by the workspace over a
//! reserved viewport rectangle. Pop-ups opened by pages stay separate windows.
//! Remote webviews deliberately have no capability; never add their labels to
//! a local or remote capability.
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    webview::{
        DownloadEvent, NewWindowFeatures, NewWindowResponse, PageLoadEvent, PermissionKind,
        PermissionResponse,
    },
    AppHandle, LogicalPosition, LogicalSize, Manager, State, Url, Webview, WebviewBuilder,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

mod capture;
pub(crate) mod keys;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
pub(crate) mod study;
pub(crate) mod volume;

#[cfg(target_os = "macos")]
pub(crate) fn profile_identifier() -> [u8; 16] {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    if crate::fixture::origin().is_some() {
        return *b"zenrich-fixture1";
    }
    *b"zenrich-study-v1"
}
const PREFIX: &str = "university-";
const TAB: &str = "university-tab-";
const POPUP: &str = "university-popup-";
/// Tabs and pop-ups together; each is a full web engine view.
const LIMIT: usize = 12;
const TITLE_CHARS: usize = 120;
/// Saved downloads remembered for import; older ones stay on disk.
const SAVED: usize = 20;
/// Same limit as importing a document in the workspace.
const IMPORT_BYTES: u64 = 50 * 1024 * 1024;
#[cfg(test)]
const STUDY: &str = "https://www.nnn.ed.nico/home";
#[cfg(test)]
const PORTAL: &str = "https://portal.zen.ac.jp/";
static NEXT: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Tab,
    Popup,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserView {
    label: String,
    kind: Kind,
    address: String,
    title: String,
    loading: bool,
    status: String,
    /// False until the engine exists; see `browser_views`.
    #[serde(skip)]
    created: bool,
    /// The last file this page saved, offered for import into Library.
    download: Option<SavedDownload>,
    /// The tab's volume, 0 to 1, kept while it is muted.
    volume: f64,
    muted: bool,
    /// The tab a pop-up belongs to: they share their volume.
    #[serde(skip)]
    opener: Option<String>,
}

/// A finished download in Downloads/Zenrich. The workspace sees an id and a
/// display name, never the path.
#[derive(Clone, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SavedDownload {
    id: u64,
    name: String,
}

struct Download {
    name: String,
    path: std::path::PathBuf,
}

/// Viewport rectangle in CSS (logical) pixels of the workspace page.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Default)]
struct Tabs {
    views: BTreeMap<String, BrowserView>,
    order: Vec<String>,
    /// The tab last selected or opened (focus and Study default to it).
    active: Option<String>,
    /// Tabs the workspace shows, each at its tile's viewport; all others are hidden.
    places: Vec<(String, Bounds)>,
    /// Started downloads by request URL; Finished reports only the URL on macOS.
    pending: BTreeMap<String, (u64, Download)>,
    /// Finished downloads the workspace may read back, oldest first.
    saved: BTreeMap<u64, Download>,
    /// The volume of a new tab: the last one chosen, 1 until then.
    start: Option<f64>,
}

#[derive(Default)]
pub struct BrowserState(Mutex<Tabs>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabs {
    tabs: Vec<BrowserView>,
    active: Option<String>,
}

pub(crate) fn allowed(url: &Url) -> bool {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    if crate::fixture::allowed(url) {
        return true;
    }
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some(
                "nnn.ed.nico"
                    | "www.nnn.ed.nico"
                    | "portal.zen.ac.jp"
                    | "account.nicovideo.jp"
                    | "zen.ac.jp"
                    | "auth.zenid.jp"
                    | "zenid.jp"
            )
        )
}

fn sign_in_host(url: &Url) -> bool {
    matches!(
        url.host_str(),
        Some("account.nicovideo.jp" | "auth.zenid.jp" | "zenid.jp" | "zen.ac.jp")
    )
}

fn study_host(url: &Url) -> bool {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    if crate::fixture::allowed(url) {
        return true;
    }
    matches!(url.host_str(), Some("nnn.ed.nico" | "www.nnn.ed.nico"))
}

// Never disclose an authentication URL, query, fragment or a signed resource
// address to the workspace, title bar, logs, or external browser.
fn public_address(url: &Url) -> String {
    let origin = url.origin().ascii_serialization();
    let path = url.path();
    match url.host_str() {
        Some("nnn.ed.nico" | "www.nnn.ed.nico")
            if path == "/home"
                || path == "/"
                || (path.starts_with("/courses/")
                    && path.trim_end_matches('/').split('/').skip(2).all(|part| {
                        !part.is_empty()
                            && (part.bytes().all(|b| b.is_ascii_digit())
                                || matches!(
                                    part,
                                    "chapters" | "movie" | "report" | "reference" | "quiz"
                                ))
                    })) =>
        {
            format!("{origin}{path}")
        }
        Some("portal.zen.ac.jp") => format!("{origin}/uprx/"),
        Some("zen.ac.jp") if path == "/mypage_login" => format!("{origin}{path}"),
        _ => origin,
    }
}

/// Page titles are shown in the tab strip. Sign-in pages get a fixed name, so
/// nothing an identity provider puts in its title reaches the workspace.
fn tab_title(url: &Url, title: &str) -> String {
    if sign_in_host(url) {
        return "Sign in".into();
    }
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    title.chars().take(TITLE_CHARS).collect()
}

fn external_target(url: &Url) -> Option<String> {
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str()?.ends_with(".localhost")
        || url.host_str()? == "localhost"
        || url.host_str()?.parse::<std::net::IpAddr>().is_ok()
        || url.port().is_some()
    {
        return None;
    }
    if allowed(url) {
        return Some(public_address(url));
    }
    // Do not forward authentication/signed query strings across profiles.
    // A credential-bearing or opaque external link needs manual navigation.
    if url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    Some(url.to_string())
}

/// Reject anything that is not a plausible on-screen rectangle.
pub(crate) fn valid_bounds(x: f64, y: f64, width: f64, height: f64) -> Option<Bounds> {
    let ok = |v: f64| v.is_finite() && (0.0..=100_000.0).contains(&v);
    (ok(x) && ok(y) && ok(width) && ok(height) && width >= 1.0 && height >= 1.0).then_some(Bounds {
        x,
        y,
        width,
        height,
    })
}

/// After closing `closing`, the active tab: unchanged unless the active tab
/// closed, then its right neighbour, else its left neighbour.
fn next_active(order: &[String], closing: &str, active: Option<&str>) -> Option<String> {
    if active != Some(closing) {
        return active.map(Into::into);
    }
    let index = order.iter().position(|l| l == closing)?;
    order
        .get(index + 1)
        .or_else(|| index.checked_sub(1).and_then(|i| order.get(i)))
        .cloned()
}

fn update(app: &AppHandle, label: &str, f: impl FnOnce(&mut BrowserView)) {
    if let Ok(mut tabs) = app.state::<BrowserState>().0.lock() {
        if let Some(view) = tabs.views.get_mut(label) {
            f(view);
        }
    }
}

fn route_external(app: &AppHandle, label: &str, url: &Url) {
    // The fixture records what would leave the app and never opens the
    // tester's browser.
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    if std::env::var_os("ZENRICH_PUBLIC_QA").is_some() {
        println!(
            "FIXTURE routed external {}://{}",
            url.scheme(),
            url.host_str().unwrap_or("")
        );
        return;
    }
    let opened =
        external_target(url).is_some_and(|url| app.opener().open_url(url, None::<&str>).is_ok());
    update(app, label, |view| {
        view.loading = false;
        view.status = if opened {
            "Opened an external link".into()
        } else {
            "Blocked an external or sensitive link".into()
        };
    });
}

fn download_allowed(url: &Url) -> bool {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    if crate::fixture::allowed(url) {
        return true;
    }
    if url.scheme() == "blob" {
        return Url::parse(url.path()).is_ok_and(|url| download_allowed(&url));
    }
    allowed(url)
        || (url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.host_str().is_some_and(|h| h.ends_with(".nnn.ed.nico")))
}

fn download_path(app: &AppHandle, suggested: &std::path::Path) -> Option<std::path::PathBuf> {
    // Without an XDG user-dirs entry (common on minimal Linux installs) the
    // platform reports no Downloads folder; use the conventional one.
    let downloads = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Downloads")))
        .ok()?;
    let dir = downloads.join("Zenrich");
    std::fs::create_dir_all(&dir).ok()?;
    // Do not use remote-controlled directory components or overwrite files.
    // A generated name also avoids leaking signed URL path components.
    let suffix = suggested.extension().and_then(|e| e.to_str()).unwrap_or("");
    let suffix = if !suffix.is_empty()
        && suffix.len() <= 10
        && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        format!(".{suffix}")
    } else {
        String::new()
    };
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    Some(dir.join(format!(
        "Zenrich-{time}-{}{suffix}",
        NEXT.fetch_add(1, Ordering::Relaxed)
    )))
}

/// A display name for a download: the page's suggested file name without
/// directories, query-like tails or control characters, and with the
/// extension actually used on disk.
fn download_name(suggested: &std::path::Path, saved: &std::path::Path) -> String {
    let stem = suggested
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stem = stem.split(['?', '#']).next().unwrap_or("");
    let stem: String = stem
        .chars()
        .filter(|c| !c.is_control())
        .take(TITLE_CHARS)
        .collect();
    let stem = stem.trim();
    let stem = if stem.is_empty() { "Download" } else { stem };
    match saved.extension().and_then(|e| e.to_str()) {
        Some(ext) => format!("{stem}.{ext}"),
        None => stem.to_string(),
    }
}

fn remember_saved(tabs: &mut Tabs, id: u64, download: Download) {
    tabs.saved.insert(id, download);
    while tabs.saved.len() > SAVED {
        tabs.saved.pop_first();
    }
}

// Handlers shared by embedded tabs and pop-up windows.

pub(crate) fn on_navigation(app: &AppHandle, label: &str, url: &Url, popup: bool) -> bool {
    if allowed(url) || (popup && url.as_str() == "about:blank") {
        true
    } else {
        route_external(app, label, url);
        false
    }
}

/// Camera and microphone for university pages only: ZEN pages set up a
/// camera or microphone for classes and exams. The operating system still
/// asks the student once (macOS privacy prompt, Windows privacy settings).
fn on_permission(view: &Webview, kind: PermissionKind) -> PermissionResponse {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    println!("FIXTURE permission {kind:?}");
    match kind {
        PermissionKind::Camera | PermissionKind::Microphone => {
            if view.url().is_ok_and(|url| allowed(&url)) {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Deny
            }
        }
        _ => PermissionResponse::Default,
    }
}

/// A plain link that asks for a new window (`target="_blank"`, or
/// `window.open(url)` without a size) opens as a tab, as in a browser.
/// Scripted pop-ups (`about:blank` first, or a requested size or position)
/// stay windows: sign-in pop-ups need their opener.
fn opens_as_tab(url: &Url, sized: bool) -> bool {
    url.as_str() != "about:blank" && !sized
}

fn on_new_window(
    app: &AppHandle,
    opener: &str,
    url: Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    #[cfg(all(debug_assertions, feature = "browser-fixture"))]
    println!(
        "FIXTURE new window {}://{}{} sized {}",
        url.scheme(),
        url.host_str().unwrap_or(""),
        url.path(),
        features.size().is_some()
    );
    let sized = features.size().is_some() || features.position().is_some();
    if allowed(&url) && opens_as_tab(&url, sized) {
        // Create the tab after WebKit's callback returns; the engine is
        // made on the main thread.
        let app = app.clone();
        let opener = opener.to_string();
        std::thread::spawn(move || {
            if let Err(message) = open_tab(&app, url) {
                update(&app, &opener, |v| v.status = message);
            }
        });
        NewWindowResponse::Deny
    } else if allowed(&url) || url.as_str() == "about:blank" {
        // Pop-ups stay windows: OAuth/SAML flows need the opener relationship,
        // and Tauri can satisfy window.open only with a window.
        let label = format!("{POPUP}{}", NEXT.fetch_add(1, Ordering::Relaxed));
        match create_popup(app, opener, &label, url, features) {
            Ok(window) => NewWindowResponse::Create { window },
            Err(_e) => {
                #[cfg(all(debug_assertions, feature = "browser-fixture"))]
                println!("FIXTURE popup failed: {_e}");
                update(app, opener, |v| v.status = "Could not open popup".into());
                NewWindowResponse::Deny
            }
        }
    } else {
        route_external(app, opener, &url);
        NewWindowResponse::Deny
    }
}

fn on_page_load(app: &AppHandle, label: &str, url: &Url, started: bool) {
    let address = public_address(url);
    update(app, label, |view| {
        view.address = address;
        view.loading = started;
        if started {
            view.status.clear();
        } else if sign_in_host(url) {
            view.status = "Sign-in page".into();
            view.title = "Sign in".into();
        }
    });
    volume::page_loaded(app, label);
    if !started && study::runnable(url) {
        let _ = tauri::Emitter::emit_to(app, "main", "study-page-loaded", label);
    }
}

fn on_title(app: &AppHandle, label: &str, url: Option<Url>, title: &str) {
    if let Some(url) = url {
        let title = tab_title(&url, title);
        update(app, label, |view| view.title = title);
    }
}

fn on_download(app: &AppHandle, label: &str, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            if !download_allowed(&url) {
                update(app, label, |v| v.status = "Download blocked".into());
                return false;
            }
            let Some(path) = download_path(app, destination) else {
                update(app, label, |v| {
                    v.status = "Download folder unavailable".into()
                });
                return false;
            };
            let name = download_name(destination, &path);
            *destination = path.clone();
            if let Ok(mut tabs) = app.state::<BrowserState>().0.lock() {
                let id = NEXT.fetch_add(1, Ordering::Relaxed);
                let download = Download { name, path };
                tabs.pending.insert(url.to_string(), (id, download));
            }
            update(app, label, |v| {
                v.status = "Downloading to Downloads/Zenrich".into()
            });
            true
        }
        DownloadEvent::Finished { url, success, .. } => {
            let state = app.state::<BrowserState>();
            let Ok(mut tabs) = state.0.lock() else {
                return true;
            };
            // A refused download was never recorded; keep its explanation
            // ("blocked", "folder unavailable") instead of a generic failure.
            let Some((id, download)) = tabs.pending.remove(url.as_str()) else {
                return true;
            };
            let saved = success.then(|| {
                let shown = SavedDownload {
                    id,
                    name: download.name.clone(),
                };
                remember_saved(&mut tabs, id, download);
                shown
            });
            drop(tabs);
            update(app, label, |v| match saved {
                Some(saved) => {
                    v.status = "Download saved to Downloads/Zenrich".into();
                    v.download = Some(saved);
                }
                None => v.status = "Download failed".into(),
            });
            true
        }
        _ => false,
    }
}

fn profile_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Browser profile unavailable.")?
        .join("university-browser-v1");
    std::fs::create_dir_all(&dir).map_err(|_| "Browser profile unavailable.")?;
    Ok(dir)
}

/// Reserve a slot and record the view before its engine exists.
///
/// Returns the volume its pages start at: a pop-up belongs to the page that
/// opened it, so it is as loud as that tab.
fn register(
    app: &AppHandle,
    label: &str,
    kind: Kind,
    url: &Url,
    opener: Option<&str>,
) -> Result<f64, String> {
    let state = app.state::<BrowserState>();
    let mut tabs = state.0.lock().map_err(|_| "Browser state unavailable.")?;
    if tabs.views.len() >= LIMIT {
        return Err("Close a university tab first.".into());
    }
    let from = opener.and_then(|label| tabs.views.get(label));
    let (volume, muted) = from
        .map(|view| (view.volume, view.muted))
        .unwrap_or((tabs.start.unwrap_or(1.0), false));
    let opener = from.map(|view| view.opener.clone().unwrap_or(view.label.clone()));
    tabs.views.insert(
        label.into(),
        BrowserView {
            label: label.into(),
            kind,
            address: public_address(url),
            title: String::new(),
            loading: true,
            status: String::new(),
            created: false,
            download: None,
            volume,
            muted,
            opener,
        },
    );
    tabs.order.push(label.into());
    if kind == Kind::Tab {
        tabs.active = Some(label.into());
    }
    Ok(volume::heard(volume, muted))
}

fn mark_created(app: &AppHandle, label: &str) {
    update(app, label, |view| view.created = true);
}

fn forget(app: &AppHandle, label: &str) {
    if let Ok(mut tabs) = app.state::<BrowserState>().0.lock() {
        tabs.active = next_active(&tabs.order, label, tabs.active.as_deref());
        tabs.views.remove(label);
        tabs.order.retain(|l| l != label);
        tabs.places.retain(|(l, _)| l != label);
    }
}

/// Open a new embedded tab in the main window, hidden until the workspace
/// places it in a tile.
pub(crate) fn open_tab(app: &AppHandle, url: Url) -> Result<String, String> {
    let main = app.get_window("main").ok_or("Workspace unavailable.")?;
    let profile = profile_dir(app)?;
    let label = format!("{TAB}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let level = register(app, &label, Kind::Tab, &url, None)?;
    let (nav, new, load, title, download) = (
        app.clone(),
        app.clone(),
        app.clone(),
        app.clone(),
        app.clone(),
    );
    let (l_nav, l_new) = (label.clone(), label.clone());
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .initialization_script_for_all_frames(volume::script(level))
        .data_directory(profile)
        .devtools(false)
        .on_permission_request(|view, kind| on_permission(&view, kind));
    // WebKitGTK reports frames only on responses; linux.rs applies the same
    // policy there. Elsewhere the handler sees top-level navigations
    // (macos.rs lets subframes pass first).
    #[cfg(not(target_os = "linux"))]
    let builder = builder.on_navigation(move |url| on_navigation(&nav, &l_nav, url, false));
    #[cfg(target_os = "linux")]
    let _ = (nav, l_nav);
    let builder = builder
        .on_new_window(move |url, features| on_new_window(&new, &l_new, url, features))
        .on_page_load(move |view, page| {
            on_page_load(
                &load,
                view.label(),
                page.url(),
                page.event() == PageLoadEvent::Started,
            )
        })
        .on_document_title_changed(move |view, text| {
            on_title(&title, view.label(), view.url().ok(), &text)
        })
        .on_download(move |view, event| on_download(&download, view.label(), event));
    #[cfg(target_os = "macos")]
    let builder = builder.data_store_identifier(profile_identifier());
    // Start hidden-size; layout() places it once the workspace reports bounds.
    match main.add_child(
        builder,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(1.0, 1.0),
    ) {
        Ok(view) => {
            #[cfg(target_os = "linux")]
            {
                linux::embed(&view);
                linux::prepare(app, &view, false);
            }
            #[cfg(target_os = "macos")]
            macos::install(&view);
            #[cfg(any(target_os = "linux", windows))]
            keys::attach(app, &view);
            let _ = view;
            mark_created(app, &label);
            apply_layout(app);
            Ok(label)
        }
        Err(_) => {
            forget(app, &label);
            Err("University browser could not be created.".into())
        }
    }
}

pub(crate) fn create_popup(
    app: &AppHandle,
    opener: &str,
    label: &str,
    url: Url,
    features: NewWindowFeatures,
) -> Result<WebviewWindow, String> {
    let profile = profile_dir(app)?;
    let level = register(app, label, Kind::Popup, &url, Some(opener))?;
    let (nav, new, load, title, download) = (
        app.clone(),
        app.clone(),
        app.clone(),
        app.clone(),
        app.clone(),
    );
    let (l_nav, l_new) = (label.to_string(), label.to_string());
    // Wry requires about:blank and the opener's native environment/config
    // when satisfying window.open (including OAuth and SAML popup flows).
    let builder = WebviewWindowBuilder::new(
        app,
        label,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .title("ZEN University — Zenrich")
    .inner_size(720.0, 720.0)
    .min_inner_size(360.0, 450.0)
    .initialization_script_for_all_frames(volume::script(level))
    .data_directory(profile)
    .devtools(false)
    .window_features(features)
    .on_permission_request(|view, kind| on_permission(&view, kind));
    #[cfg(not(target_os = "linux"))]
    let builder = builder.on_navigation(move |url| on_navigation(&nav, &l_nav, url, true));
    #[cfg(target_os = "linux")]
    let _ = (nav, l_nav);
    let builder = builder
        .on_new_window(move |url, features| on_new_window(&new, &l_new, url, features))
        .on_page_load(move |window, page| {
            on_page_load(
                &load,
                window.label(),
                page.url(),
                page.event() == PageLoadEvent::Started,
            );
            let _ = window.set_title(&format!("{} — Zenrich", public_address(page.url())));
        })
        .on_document_title_changed(move |window, text| {
            on_title(&title, window.label(), window.url().ok(), &text)
        })
        .on_download(move |view, event| on_download(&download, view.label(), event));
    #[cfg(target_os = "macos")]
    let builder = builder.data_store_identifier(profile_identifier());
    match builder.build() {
        Ok(window) => {
            #[cfg(target_os = "linux")]
            linux::prepare(app, window.as_ref(), true);
            #[cfg(target_os = "macos")]
            macos::install(window.as_ref());
            #[cfg(any(target_os = "linux", windows))]
            keys::attach(app, window.as_ref());
            mark_created(app, label);
            let app = app.clone();
            let label = label.to_string();
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    forget(&app, &label);
                }
            });
            Ok(window)
        }
        Err(_) => {
            forget(app, label);
            Err("University browser could not be created.".into())
        }
    }
}

/// Show each placed tab at its tile's viewport and hide every other tab.
pub(crate) fn apply_layout(app: &AppHandle) {
    let (order, places) = match app.state::<BrowserState>().0.lock() {
        Ok(tabs) => (
            tabs.order
                .iter()
                .filter(|l| tabs.views.get(*l).is_some_and(|v| v.kind == Kind::Tab))
                .cloned()
                .collect::<Vec<_>>(),
            tabs.places.clone(),
        ),
        Err(_) => return,
    };
    let placed = |label: &str| places.iter().any(|(l, _)| l == label);
    // Hide first, so two pages never overlap for a frame.
    for label in order.iter().filter(|l| !placed(l)) {
        if let Some(view) = app.get_webview(label) {
            let _ = view.hide();
        }
    }
    for (label, bounds) in places.iter().filter(|(l, _)| order.contains(l)) {
        if let Some(view) = app.get_webview(label) {
            show_at(app, &view, *bounds);
        }
    }
}

/// Move a tab to `bounds` (workspace CSS pixels), then show it.
fn show_at(app: &AppHandle, view: &Webview, bounds: Bounds) {
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        linux::place(view, bounds);
        let _ = view.show();
    }
    #[cfg(target_os = "macos")]
    macos::show_at(app, view, bounds);
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = app;
        set_bounds(view, bounds);
        let _ = view.show();
    }
}

#[cfg(not(target_os = "linux"))]
fn set_bounds(view: &Webview, bounds: Bounds) {
    let _ = view.set_bounds(tauri::Rect {
        position: LogicalPosition::new(bounds.x, bounds.y).into(),
        size: LogicalSize::new(bounds.width, bounds.height).into(),
    });
}

/// Where each shown tab goes; an empty list hides every tab.
pub(crate) fn layout(app: &AppHandle, places: Vec<(String, Bounds)>) -> Result<(), String> {
    {
        let state = app.state::<BrowserState>();
        let mut tabs = state.0.lock().map_err(|_| "Browser state unavailable.")?;
        tabs.places = places;
    }
    apply_layout(app);
    Ok(())
}

#[cfg(all(debug_assertions, feature = "browser-fixture"))]
pub(crate) fn active(app: &AppHandle) -> Option<String> {
    app.state::<BrowserState>().0.lock().ok()?.active.clone()
}

/// Collection reads through the same profile; it needs a tab on ZEN Study.
pub(crate) fn study_open(app: &AppHandle) -> bool {
    let labels = match app.state::<BrowserState>().0.lock() {
        Ok(tabs) => tabs.order.clone(),
        Err(_) => return false,
    };
    labels.iter().any(|label| {
        app.get_webview(label)
            .and_then(|view| view.url().ok())
            .is_some_and(|url| study_host(&url))
    })
}

pub(crate) fn perform(app: &AppHandle, label: &str, action: &str) -> Result<(), String> {
    if !label.starts_with(PREFIX) {
        return Err("Not a university browser.".into());
    }
    let view = app.get_webview(label).ok_or("Browser is closed.")?;
    let popup = label.starts_with(POPUP);
    let result = match action {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        "activate" | "focus" if popup => app
            .get_webview_window(label)
            .ok_or("Browser is closed.")?
            .set_focus(),
        "activate" | "focus" => {
            if let Ok(mut tabs) = app.state::<BrowserState>().0.lock() {
                tabs.active = Some(label.into());
            }
            apply_layout(app);
            if action == "focus" {
                view.set_focus()
            } else {
                Ok(())
            }
        }
        "close" if popup => app
            .get_webview_window(label)
            .ok_or("Browser is closed.")?
            .close(),
        "close" => {
            forget(app, label);
            let _ = view.close();
            apply_layout(app);
            Ok(())
        }
        "external" => {
            let url = view.url().map_err(|_| "Address unavailable.")?;
            let target =
                external_target(&url).ok_or("This address cannot be opened externally.")?;
            return app
                .opener()
                .open_url(target, None::<&str>)
                .map_err(|_| "System browser could not be opened.".into());
        }
        _ => return Err("Unknown browser action.".into()),
    };
    result.map_err(|_| "Browser action failed.".into())
}

pub fn require_workspace(webview: &Webview) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Only the local workspace may use this command.".into());
    }
    Ok(())
}

/// Open `url` in a new tab. Returns its label; the workspace places it.
#[tauri::command]
pub async fn browser_open(webview: Webview, app: AppHandle, url: String) -> Result<String, String> {
    require_workspace(&webview)?;
    let url = Url::parse(&url).map_err(|_| "Invalid address.")?;
    if !allowed(&url) {
        return Err("This is not a supported university address.".into());
    }
    open_tab(&app, url)
}

#[tauri::command]
pub async fn browser_views(
    webview: Webview,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<BrowserTabs, String> {
    require_workspace(&webview)?;
    let (order, mut views, active) = {
        let tabs = state.0.lock().map_err(|_| "Browser state unavailable.")?;
        (tabs.order.clone(), tabs.views.clone(), tabs.active.clone())
    };
    let mut out = Vec::with_capacity(order.len());
    for label in order {
        let Some(mut view) = views.remove(&label) else {
            continue;
        };
        // A page may close itself; a closed engine is forgotten. A tab whose
        // engine is still being created (slow on WebView2) is not closed:
        // forgetting it here would clear the active tab, so it was never
        // placed and stayed 1x1 on Windows.
        let Some(remote) = app.get_webview(&label) else {
            if view.created {
                forget(&app, &label);
            } else {
                out.push(view);
            }
            continue;
        };
        // URL polling also accounts for SPA history updates; do not emit raw URLs.
        if let Ok(url) = remote.url() {
            if allowed(&url) {
                view.address = public_address(&url);
            }
        }
        out.push(view);
    }
    Ok(BrowserTabs { tabs: out, active })
}

#[tauri::command]
pub async fn browser_action(
    webview: Webview,
    app: AppHandle,
    label: String,
    action: String,
) -> Result<(), String> {
    require_workspace(&webview)?;
    perform(&app, &label, &action)
}

/// Bytes of a file this session saved to Downloads/Zenrich, for importing
/// into Library. Only ids reported by `browser_views` are readable.
#[tauri::command]
pub async fn browser_download_read(
    webview: Webview,
    state: State<'_, BrowserState>,
    id: u64,
) -> Result<tauri::ipc::Response, String> {
    require_workspace(&webview)?;
    let path = {
        let tabs = state.0.lock().map_err(|_| "Browser state unavailable.")?;
        tabs.saved.get(&id).map(|d| d.path.clone())
    }
    .ok_or("That download is no longer available. Download it again.")?;
    let gone = "The file is no longer in Downloads/Zenrich. Download it again.";
    let meta = std::fs::metadata(&path).map_err(|_| gone)?;
    if !meta.is_file() {
        return Err(gone.into());
    }
    if meta.len() > IMPORT_BYTES {
        return Err("Choose a file smaller than 50 MB.".into());
    }
    let bytes = std::fs::read(&path).map_err(|_| gone)?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// "Save page": the selected passage, title and playback position of a tab,
/// read from an isolated world (see capture.rs).
#[tauri::command]
pub async fn browser_capture(
    webview: Webview,
    app: AppHandle,
    label: String,
) -> Result<capture::PageCapture, String> {
    require_workspace(&webview)?;
    // The read waits for the engine's answer; keep it off the async workers.
    tauri::async_runtime::spawn_blocking(move || capture::read(&app, &label))
        .await
        .map_err(|_| "This page could not be read. Try again.".to_string())?
}

/// One tab the workspace shows, at its tile's viewport (logical pixels).
#[derive(Deserialize)]
pub struct Place {
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Where the workspace page starts inside the window, `{ left, top }` in
/// logical pixels, so a native menu can open under a workspace control.
/// Non-zero only on macOS, where the page starts below the title bar.
#[tauri::command]
pub async fn workspace_inset(webview: Webview) -> Result<Inset, String> {
    require_workspace(&webview)?;
    #[cfg(target_os = "macos")]
    let (left, top) = macos::inset(&webview)?;
    #[cfg(not(target_os = "macos"))]
    let (left, top) = (0.0, 0.0);
    Ok(Inset { left, top })
}

#[derive(Serialize)]
pub struct Inset {
    left: f64,
    top: f64,
}

/// The workspace reports where each shown page goes. Tabs not listed are
/// hidden (another tool in front, an open dialog or menu, a New tab page).
#[tauri::command]
pub async fn browser_layout(
    webview: Webview,
    app: AppHandle,
    places: Vec<Place>,
) -> Result<(), String> {
    require_workspace(&webview)?;
    let mut out = Vec::with_capacity(places.len());
    for p in places {
        let bounds = valid_bounds(p.x, p.y, p.width, p.height).ok_or("Invalid browser area.")?;
        if !p.label.starts_with(TAB) || out.iter().any(|(l, _)| l == &p.label) {
            return Err("Invalid browser area.".into());
        }
        out.push((p.label, bounds));
    }
    layout(&app, out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_https_navigation_hosts() {
        for value in [
            STUDY,
            PORTAL,
            "https://account.nicovideo.jp/login",
            "https://zen.ac.jp/mypage_login",
            "https://auth.zenid.jp/u/login/identifier",
            "https://zenid.jp/home",
        ] {
            assert!(allowed(&Url::parse(value).unwrap()), "{value}");
        }
        for value in [
            "http://www.nnn.ed.nico",
            "https://www.nnn.ed.nico.evil.test",
            "https://evil.nnn.ed.nico",
            "https://portal.zen.ac.jp:8443",
            "https://evil@portal.zen.ac.jp",
            "https://127.0.0.1",
            "http://tauri.localhost",
            "tauri://localhost",
            "javascript:alert(1)",
            "https://api.nnn.ed.nico/v2/material",
        ] {
            assert!(!allowed(&Url::parse(value).unwrap()), "{value}");
        }
    }
    #[test]
    fn signed_addresses_do_not_cross_boundary() {
        let url = Url::parse("https://auth.zenid.jp/samlp/secret?state=private#token").unwrap();
        assert_eq!(public_address(&url), "https://auth.zenid.jp");
        assert_eq!(external_target(&url).unwrap(), "https://auth.zenid.jp");
        let url =
            Url::parse("https://www.nnn.ed.nico/courses/12/chapters/34/movie/56?signature=secret")
                .unwrap();
        assert_eq!(
            public_address(&url),
            "https://www.nnn.ed.nico/courses/12/chapters/34/movie/56"
        );
        assert!(
            external_target(&Url::parse("https://other.test/path?token=secret").unwrap()).is_none()
        );
        assert!(external_target(&Url::parse("http://127.0.0.1:4173/").unwrap()).is_none());
    }
    #[test]
    fn sign_in_titles_never_reach_the_tab_strip() {
        let login = Url::parse("https://auth.zenid.jp/u/login?state=x").unwrap();
        assert_eq!(
            tab_title(&login, "Log in as student@example.test"),
            "Sign in"
        );
        let study = Url::parse(STUDY).unwrap();
        assert_eq!(tab_title(&study, "  ZEN\n Study  "), "ZEN Study");
        assert_eq!(
            tab_title(&study, &"あ".repeat(300)).chars().count(),
            TITLE_CHARS
        );
    }
    #[test]
    fn closing_the_visible_tab_shows_a_neighbour() {
        let order: Vec<String> = ["a", "b", "c"].map(String::from).to_vec();
        assert_eq!(next_active(&order, "b", Some("b")).as_deref(), Some("c"));
        assert_eq!(next_active(&order, "c", Some("c")).as_deref(), Some("b"));
        assert_eq!(next_active(&order, "a", Some("c")).as_deref(), Some("c"));
        assert_eq!(next_active(&["a".into()], "a", Some("a")), None);
        assert_eq!(next_active(&order, "a", None), None);
    }
    #[test]
    fn download_names_drop_directories_and_query_tails() {
        use std::path::Path;
        let saved = Path::new("/d/Zenrich/Zenrich-1-2.pdf");
        assert_eq!(
            download_name(Path::new("/tmp/Week 3 handout.pdf"), saved),
            "Week 3 handout.pdf"
        );
        assert_eq!(
            download_name(Path::new("/tmp/file?Signature=abc.pdf"), saved),
            "file.pdf"
        );
        assert_eq!(
            download_name(Path::new("/tmp/\u{7}.pdf"), saved),
            "Download.pdf"
        );
        assert_eq!(
            download_name(Path::new("/tmp/x"), Path::new("/d/Zenrich/Zenrich-1-2")),
            "x"
        );
        let long = "a".repeat(400) + ".pdf";
        assert_eq!(
            download_name(Path::new(&long), saved).len(),
            TITLE_CHARS + ".pdf".len()
        );
    }
    #[test]
    fn only_recent_downloads_stay_readable() {
        let mut tabs = Tabs::default();
        for id in 0..(SAVED as u64 + 5) {
            let download = Download {
                name: "a.pdf".into(),
                path: "/d/a.pdf".into(),
            };
            remember_saved(&mut tabs, id, download);
        }
        assert_eq!(tabs.saved.len(), SAVED);
        assert!(!tabs.saved.contains_key(&4));
        assert!(tabs.saved.contains_key(&5));
    }
    #[test]
    fn plain_new_window_links_open_as_tabs() {
        // ZEN's own sign-in page links to ZEN Portal with target="_blank".
        let portal = Url::parse("https://portal.zen.ac.jp/uprx/ShibbolethAuthServlet").unwrap();
        assert!(opens_as_tab(&portal, false));
        // A sized window.open, or about:blank filled in by script, is a
        // pop-up whose opener must survive.
        assert!(!opens_as_tab(&portal, true));
        assert!(!opens_as_tab(&Url::parse("about:blank").unwrap(), false));
    }

    #[test]
    fn browser_area_must_be_a_real_rectangle() {
        assert!(valid_bounds(232.0, 160.0, 1048.0, 690.0).is_some());
        for (x, y, w, h) in [
            (f64::NAN, 0.0, 10.0, 10.0),
            (0.0, f64::INFINITY, 10.0, 10.0),
            (-1.0, 0.0, 10.0, 10.0),
            (0.0, 0.0, 0.0, 10.0),
            (0.0, 0.0, 10.0, 1e9),
        ] {
            assert!(valid_bounds(x, y, w, h).is_none(), "{x} {y} {w} {h}");
        }
    }
}
