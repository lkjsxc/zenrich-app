// WebView2 ExecuteScript (including frames) does not select an isolated
// world. The in-process CDP API does, without a remote-debugging listener.
use super::{decode, poll_callback, ready, World, SCRIPT_ERROR};
use serde_json::{json, Value};
use std::{sync::mpsc, time::Duration};
use tauri::{Url, Webview, WebviewWindow};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR,
    DevToolsProtocolEventReceivedEventHandler,
};
use windows_core::PWSTR;

pub(crate) struct Isolated {
    view: Webview,
    world: World,
    context: Option<String>,
}
impl Isolated {
    pub(crate) fn new(view: Webview, world: World) -> Self {
        Self {
            view,
            world,
            context: None,
        }
    }
    pub(in crate::collection) fn ready(&mut self) -> bool {
        if ready(self) {
            true
        } else {
            // Before the first request only, allow the initial navigation
            // to replace the document. Once collecting, a destroyed context
            // fails closed instead of silently switching worlds.
            self.context = None;
            false
        }
    }
    pub(crate) fn evaluate(&mut self, body: String) -> Result<Value, String> {
        if self.context.is_none() {
            self.context = Some(create_context(&self.view, self.world)?);
        }
        let result = cdp(
            &self.view,
            "Runtime.evaluate",
            json!({
                "expression": format!("(async () => {{\n{body}\n}})()"),
                // A numeric contextId may be recycled across renderer processes.
                // The browser-issued unique ID prevents evaluating in a different
                // document after a concurrent navigation.
                "uniqueContextId": self.context.as_ref().ok_or(SCRIPT_ERROR)?,
                "awaitPromise": true,
                "returnByValue": true,
                "allowUnsafeEvalBlockedByCSP": false,
                "includeCommandLineAPI": false
            }),
        )?;
        if result.get("exceptionDetails").is_some() {
            return Err(SCRIPT_ERROR.into());
        }
        decode(
            result
                .pointer("/result/value")
                .and_then(Value::as_str)
                .ok_or(SCRIPT_ERROR)?,
        )
    }
}
fn cdp(window: &Webview, method: &'static str, args: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .with_webview(move |platform| unsafe {
            let result = (|| {
                let core = platform.controller().CoreWebView2()?;
                let method = CoTaskMemPWSTR::from(method);
                let payload = args.to_string();
                let payload = CoTaskMemPWSTR::from(payload.as_str());
                let reply = tx.clone();
                let callback = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, raw| {
                        let _ = reply.send(status.map(|_| raw).map_err(|_| SCRIPT_ERROR));
                        Ok(())
                    },
                ));
                core.CallDevToolsProtocolMethod(
                    *method.as_ref().as_pcwstr(),
                    *payload.as_ref().as_pcwstr(),
                    &callback,
                )
            })();
            if result.is_err() {
                let _ = tx.send(Err(SCRIPT_ERROR));
            }
        })
        .map_err(|_| "Study browser closed.")?;
    let raw = rx
        .recv_timeout(Duration::from_secs(45))
        .map_err(|_| "Study browser request timed out.")??;
    decode(&raw)
}
fn create_context(window: &Webview, world: World) -> Result<String, String> {
    let tree = cdp(window, "Page.getFrameTree", json!({}))?;
    let frame = tree
        .pointer("/frameTree/frame/id")
        .and_then(Value::as_str)
        .ok_or(SCRIPT_ERROR)?;
    let url = tree
        .pointer("/frameTree/frame/url")
        .and_then(Value::as_str)
        .and_then(|s| Url::parse(s).ok())
        .filter(|url| world.admits(url))
        .ok_or(SCRIPT_ERROR)?;
    let _ = url;
    // No universal access or page-world fallback. Register an event receiver
    // for browser-generated context identities, not web messages.
    let created = cdp(
        window,
        "Page.createIsolatedWorld",
        json!({"frameId":frame,"worldName":world.name()}),
    )?;
    let id = created["executionContextId"].as_u64().ok_or(SCRIPT_ERROR)?;
    // Runtime.enable replays existing contexts. Disable first for a retry
    // before navigation has finished.
    cdp(window, "Runtime.disable", json!({}))?;
    let (events_tx, events_rx) = mpsc::sync_channel(1);
    let (registered_tx, registered_rx) = mpsc::sync_channel(1);
    let frame = frame.to_owned();
    window
        .with_webview(move |platform| unsafe {
            let result = (|| {
                let core = platform.controller().CoreWebView2()?;
                let event = CoTaskMemPWSTR::from("Runtime.executionContextCreated");
                let receiver =
                    core.GetDevToolsProtocolEventReceiver(*event.as_ref().as_pcwstr())?;
                let handler =
                    DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args {
                            let mut raw = PWSTR::null();
                            args.ParameterObjectAsJson(&mut raw)?;
                            if let Ok(value) = serde_json::from_str::<Value>(&take_pwstr(raw)) {
                                let context = &value["context"];
                                if context["id"].as_u64() == Some(id)
                                    && context["name"].as_str() == Some(world.name())
                                    && context.pointer("/auxData/frameId").and_then(Value::as_str)
                                        == Some(frame.as_str())
                                    && context
                                        .pointer("/auxData/isDefault")
                                        .and_then(Value::as_bool)
                                        == Some(false)
                                {
                                    if let Some(unique) =
                                        context["uniqueId"].as_str().filter(|s| !s.is_empty())
                                    {
                                        let _ = events_tx.try_send(unique.to_owned());
                                    }
                                }
                            }
                        }
                        Ok(())
                    }));
                let mut token = 0;
                receiver.add_DevToolsProtocolEventReceived(&handler, &mut token)?;
                Ok::<_, windows_core::Error>(token)
            })();
            let _ = registered_tx.send(result.map_err(|_| SCRIPT_ERROR));
        })
        .map_err(|_| "Study browser closed.")?;
    let token = registered_rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| SCRIPT_ERROR)??;
    let result = cdp(window, "Runtime.enable", json!({})).and_then(|_| {
        events_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| SCRIPT_ERROR.into())
    });
    let _ = window.with_webview(move |platform| unsafe {
        if let Ok(core) = platform.controller().CoreWebView2() {
            let event = CoTaskMemPWSTR::from("Runtime.executionContextCreated");
            if let Ok(receiver) = core.GetDevToolsProtocolEventReceiver(*event.as_ref().as_pcwstr())
            {
                let _ = receiver.remove_DevToolsProtocolEventReceived(token);
            }
        }
    });
    result
}
pub(in crate::collection) fn initialize(_: &WebviewWindow) -> Result<(), String> {
    Ok(())
}
pub(super) fn poll(window: &WebviewWindow) -> Result<Value, String> {
    poll_callback(window)
}

pub(in crate::collection) fn abort(window: &WebviewWindow) {
    // Destruction cancels the renderer-owned read without a page-world eval.
    let _ = window.close();
}
