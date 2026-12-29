use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

pub struct Helper {
    child: Child,
    input: Option<ChildStdin>,
    output: ChildStdout,
}
impl Helper {
    pub fn start(app: &AppHandle) -> Result<Self, String> {
        let root = app
            .path()
            .resource_dir()
            .map_err(|_| "Local helper unavailable.")?;
        let name = if cfg!(windows) {
            "zenrich-host.exe"
        } else {
            "zenrich-host"
        };
        let path = root.join("local-helper").join(name);
        let mut command = Command::new(&path);
        #[cfg(all(debug_assertions, feature = "browser-fixture"))]
        // Exercise the installed resource lookup for the opt-in lecture test.
        let fixture = crate::fixture::origin().is_some()
            && std::env::var_os("ZENRICH_FIXTURE_LECTURE").is_none();
        #[cfg(not(all(debug_assertions, feature = "browser-fixture")))]
        let fixture = false;
        if fixture {
            let python =
                std::env::var_os("ZENRICH_FIXTURE_PYTHON").ok_or("Fixture Python unavailable.")?;
            let script =
                std::env::var_os("ZENRICH_FIXTURE_HELPER").ok_or("Fixture helper unavailable.")?;
            command = Command::new(python);
            command.arg(script);
        } else if !path.is_file() {
            return Err("Install the full Zenrich desktop package for local processing.".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Local helper could not start.")?;
        let input = child.stdin.take().ok_or("Local helper disconnected.")?;
        let output = child.stdout.take().ok_or("Local helper disconnected.")?;
        Ok(Self {
            child,
            input: Some(input),
            output,
        })
    }
    pub fn call(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        let keys: &[&str] = match method {
            "hello" | "prepare" => &[],
            "status" | "cancel" | "files" => &["job"],
            "begin-file" | "commit-file" | "ocr" => &["job", "file"],
            "append-file" => &["job", "file", "offset", "data"],
            "read-text" => &["job", "file", "offset"],
            "transcribe" => &["job", "files", "keepVideo"],
            _ => return Err("Unsupported local helper method.".into()),
        };
        let object = params.as_object().ok_or("Invalid local request.")?;
        if object.keys().any(|key| !keys.contains(&key.as_str())) {
            return Err("Invalid local request.".into());
        }
        let identifier = |v: &Value| {
            v.as_str().is_some_and(|s| {
                s.len() <= 200
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            })
        };
        for key in ["job", "file"] {
            if params.get(key).is_some_and(|v| !identifier(v)) {
                return Err("Invalid local identifier.".into());
            }
        }
        if params.get("files").is_some_and(|v| {
            !v.as_array()
                .is_some_and(|items| items.iter().all(identifier))
        }) {
            return Err("Invalid local filename.".into());
        }
        self.exchange(method, params)
    }
    pub(super) fn call_ai(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        check_ai(method, params)?;
        self.exchange(method, params)
    }
    pub(super) fn exchange(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        let data = serde_json::to_vec(&json!({"id":"desktop","method":method,"params":params}))
            .map_err(|_| "Invalid local request.")?;
        if data.len() > 1024 * 1024 {
            return Err("Local request too large.".into());
        }
        let input = self.input.as_mut().ok_or("Local helper disconnected.")?;
        input
            .write_all(&(data.len() as u32).to_le_bytes())
            .and_then(|_| input.write_all(&data))
            .and_then(|_| input.flush())
            .map_err(|_| "Local helper disconnected.")?;
        let mut prefix = [0u8; 4];
        self.output
            .read_exact(&mut prefix)
            .map_err(|_| "Local helper disconnected.")?;
        let size = u32::from_le_bytes(prefix) as usize;
        if size > 1024 * 1024 {
            return Err("Invalid local response.".into());
        }
        let mut body = vec![0; size];
        self.output
            .read_exact(&mut body)
            .map_err(|_| "Local helper disconnected.")?;
        let value: Value = serde_json::from_slice(&body).map_err(|_| "Invalid local response.")?;
        if let Some(error) = value.get("error").and_then(Value::as_str) {
            return Err(error.to_owned());
        }
        value
            .get("result")
            .cloned()
            .ok_or("Invalid local response.".into())
    }
}
/// The exact fields of each local AI request. The helper checks their values.
fn check_ai(method: &str, params: &Value) -> Result<(), String> {
    let (required, optional): (&[&str], &[&str]) = match method {
        "ai-embed" => (&["job", "texts"], &[]),
        "ai-models" => (&[], &[]),
        "ai-info" => (&[], &["model"]),
        "ai-remove" => (&["job", "model"], &[]),
        "status" | "cancel" => (&["job"], &[]),
        // The part that looks at pictures is a separate, optional download.
        "ai-prepare" => (&["job"], &["vision", "model"]),
        "ai-generate" if params.get("chat").is_some() => {
            (&["job", "system", "chat", "maxTokens"], &["model"])
        }
        // A quiz may come with its pictures, and a quiz retry constrains the
        // reply to the answer format.
        "ai-generate" => (
            &["job", "system", "prompt", "maxTokens"],
            &["schema", "pictures", "model"],
        ),
        _ => return Err("Unsupported local AI method.".into()),
    };
    let object = params.as_object().ok_or("Invalid local AI request.")?;
    if required.iter().any(|k| !object.contains_key(*k))
        || object
            .keys()
            .any(|k| !required.contains(&k.as_str()) && !optional.contains(&k.as_str()))
    {
        return Err("Invalid local AI request.".into());
    }
    Ok(())
}

impl Drop for Helper {
    fn drop(&mut self) {
        drop(self.input.take());
        let until = Instant::now() + Duration::from_secs(6);
        while Instant::now() < until {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiz_retry_may_carry_an_answer_schema() {
        let mut request = json!({"job": "a", "system": "s", "prompt": "p", "maxTokens": 1});
        assert!(check_ai("ai-generate", &request).is_ok());
        request["schema"] = json!({"type": "object"});
        assert!(check_ai("ai-generate", &request).is_ok());
        request["pictures"] = json!([]);
        assert!(check_ai("ai-generate", &request).is_ok());
        request["path"] = json!("/etc");
        assert!(check_ai("ai-generate", &request).is_err());
    }

    #[test]
    fn other_local_ai_requests_keep_their_exact_fields() {
        let chat = json!({"job": "a", "system": "s", "chat": {"messages": []}, "maxTokens": 1});
        assert!(check_ai("ai-generate", &chat).is_ok());
        assert!(check_ai("ai-generate", &json!({"job": "a", "system": "s"})).is_err());
        assert!(check_ai("status", &json!({"job": "a", "schema": {}})).is_err());
        assert!(check_ai("ai-info", &json!({})).is_ok());
        assert!(check_ai("ai-prepare", &json!({"job": "a", "vision": true})).is_ok());
        assert!(check_ai("ai-prepare", &json!({"job": "a", "url": "x"})).is_err());
        assert!(check_ai("transcribe", &json!({"job": "a"})).is_err());
    }
}
