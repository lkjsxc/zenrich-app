use super::{decode, poll_callback, ready, World, SCRIPT_ERROR};
use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker};
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::{WKContentWorld, WKWebView};
use serde_json::Value;
use std::{sync::mpsc, time::Duration};
use tauri::{Webview, WebviewWindow};

thread_local! {
    /// Main-thread only, like every WebKit call here.
    static RUNNER: std::cell::OnceCell<Retained<WKContentWorld>> = const { std::cell::OnceCell::new() };
}

pub(crate) struct Isolated(Webview, World);
impl Isolated {
    pub(crate) fn new(view: Webview, world: World) -> Self {
        Self(view, world)
    }
    pub(in crate::collection) fn ready(&mut self) -> bool {
        ready(self)
    }
    pub(crate) fn evaluate(&mut self, body: String) -> Result<Value, String> {
        let (tx, rx) = mpsc::sync_channel(1);
        let kind = self.1;
        self.0
            .with_webview(move |platform| {
                // Tauri's hook supplies the live WKWebView on the main thread.
                // The dedicated collector view has no other client-world
                // scripts. Apple's stable defaultClientWorld is distinct from
                // pageWorld and retains globals across calls for streaming
                // reads. Page capture and the Study runner use their own
                // named worlds.
                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(Err(SCRIPT_ERROR));
                    return;
                };
                unsafe {
                    let view = &*platform.inner().cast::<WKWebView>();
                    let world = match kind {
                        World::Collection => WKContentWorld::defaultClientWorld(mtm),
                        World::Capture => WKContentWorld::worldWithName(
                            &NSString::from_str("zenrich-page-capture"),
                            mtm,
                        ),
                        // Held for the app's life: the runner's globals must
                        // survive between evaluations (see linux.rs retain).
                        World::Runner => RUNNER.with(|world| {
                            world
                                .get_or_init(|| {
                                    WKContentWorld::worldWithName(
                                        &NSString::from_str("zenrich-study-runner"),
                                        mtm,
                                    )
                                })
                                .clone()
                        }),
                    };
                    let handler =
                        RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
                            let result = if error.is_null() && !value.is_null() {
                                // All packaged isolated functions return a JSON NSString.
                                (&*value)
                                    .downcast_ref::<NSString>()
                                    .map(|s| s.to_string())
                                    .ok_or(SCRIPT_ERROR)
                            } else {
                                Err(SCRIPT_ERROR)
                            };
                            let _ = tx.send(result);
                        });
                    view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                        &NSString::from_str(&body),
                        None,
                        None,
                        &world,
                        Some(&handler),
                    );
                }
            })
            .map_err(|_| "Study browser closed.")?;
        let raw = rx
            .recv_timeout(Duration::from_secs(45))
            .map_err(|_| "Study browser request timed out.")??;
        decode(&raw)
    }
}
pub(in crate::collection) fn initialize(_: &WebviewWindow) -> Result<(), String> {
    Ok(())
}
pub(super) fn poll(window: &WebviewWindow) -> Result<Value, String> {
    poll_callback(window)
}

pub(in crate::collection) fn abort(window: &WebviewWindow) {
    let _ = window.with_webview(|platform| {
        if let Some(mtm) = MainThreadMarker::new() {
            unsafe {
                let view = &*platform.inner().cast::<WKWebView>();
                let world = WKContentWorld::defaultClientWorld(mtm);
                view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                    &NSString::from_str("globalThis.__zenrichTransfer?.controller.abort()"),
                    None,
                    &world,
                    None,
                );
            }
        }
    });
}
