use super::{decode, ready, World, SCRIPT_ERROR};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    sync::{mpsc, Mutex},
    time::Duration,
};
use tauri::{Webview, WebviewWindow};
use webkit2gtk::{
    UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime,
    WebViewExt,
};

pub(crate) struct Isolated(Webview, World);
impl Isolated {
    pub(crate) fn new(view: Webview, world: World) -> Self {
        Self(view, world)
    }
    pub(in crate::collection) fn ready(&mut self) -> bool {
        ready(self)
    }
    pub(crate) fn evaluate(&mut self, body: String) -> Result<Value, String> {
        if self.1 == World::Runner {
            retain(&self.0, self.1)?;
        }
        let (tx, rx) = mpsc::sync_channel(1);
        let world = self.1.name();
        self.0
            .with_webview(move |platform| {
                platform.inner().call_async_javascript_function(
                    &body,
                    None,
                    Some(world),
                    None,
                    None::<&webkit2gtk::gio::Cancellable>,
                    move |result| {
                        let _ = tx.send(result.map(|v| v.to_string()).map_err(|_| SCRIPT_ERROR));
                    },
                );
            })
            .map_err(|_| "Study browser closed.")?;
        let value = rx
            .recv_timeout(Duration::from_secs(45))
            .map_err(|_| "Study browser request timed out.")??;
        decode(&value)
    }
}
/// A named world lives only while the UI process holds it; between two
/// evaluations its globals would be lost. A user script for the world holds
/// it for the life of the view (the collector does the same in
/// `initialize`). The script itself does nothing.
fn retain(view: &Webview, world: World) -> Result<(), String> {
    static RETAINED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    let key = format!("{}/{}", view.label(), world.name());
    if RETAINED.lock().map_err(|_| SCRIPT_ERROR)?.contains(&key) {
        return Ok(());
    }
    let (tx, rx) = mpsc::sync_channel(1);
    view.with_webview(move |platform| {
        let ok = platform
            .inner()
            .user_content_manager()
            .map(|manager| {
                manager.add_script(&UserScript::for_world(
                    "void 0;",
                    UserContentInjectedFrames::TopFrame,
                    UserScriptInjectionTime::Start,
                    world.name(),
                    &[],
                    &[],
                ));
            })
            .is_some();
        let _ = tx.send(ok);
    })
    .map_err(|_| "Study browser closed.")?;
    if rx.recv_timeout(Duration::from_secs(5)) != Ok(true) {
        return Err(SCRIPT_ERROR.into());
    }
    RETAINED.lock().map_err(|_| SCRIPT_ERROR)?.insert(key);
    Ok(())
}
pub(in crate::collection) fn initialize(window: &WebviewWindow) -> Result<(), String> {
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .with_webview(move |platform| {
            let view = platform.inner();
            let ok = view
                .user_content_manager()
                .map(|manager| {
                    let script = UserScript::for_world(
                        "void 0;",
                        UserContentInjectedFrames::TopFrame,
                        UserScriptInjectionTime::Start,
                        World::Collection.name(),
                        &[],
                        &[],
                    );
                    manager.add_script(&script);
                    view.reload();
                })
                .is_some();
            let _ = tx.send(ok);
        })
        .map_err(|_| "Study browser could not initialize.")?;
    if rx.recv_timeout(Duration::from_secs(5)) == Ok(true) {
        Ok(())
    } else {
        Err("Study browser could not initialize.".into())
    }
}
pub(super) fn poll(window: &WebviewWindow) -> Result<Value, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .with_webview(move |platform| {
            platform.inner().evaluate_javascript(
                "JSON.stringify(window.__zenrichArchive?.take() ?? null)",
                None,
                None,
                None::<&webkit2gtk::gio::Cancellable>,
                move |result| {
                    let _ = tx.send(result.map(|v| v.to_string()));
                },
            );
        })
        .map_err(|_| "Collector runtime closed.")?;
    let raw = rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Collector runtime did not respond.")?
        .map_err(|_| "Collector runtime is loading.")?;
    decode(&raw)
}

pub(in crate::collection) fn abort(window: &WebviewWindow) {
    let _ = window.with_webview(|platform| {
        platform.inner().evaluate_javascript(
            "globalThis.__zenrichTransfer?.controller.abort()",
            Some(World::Collection.name()),
            None,
            None::<&webkit2gtk::gio::Cancellable>,
            |_| {},
        );
    });
}
