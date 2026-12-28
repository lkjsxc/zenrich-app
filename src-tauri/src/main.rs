#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use tauri::{Manager, Webview};
mod browser;
mod collection;
#[cfg(all(debug_assertions, feature = "browser-fixture"))]
mod fixture;

#[tauri::command]
fn install_local_helper(
    webview: Webview,
    app: tauri::AppHandle,
    extension_id: String,
) -> Result<(), String> {
    browser::require_workspace(&webview)?;
    if extension_id.len() != 32 || !extension_id.chars().all(|c| ('a'..='p').contains(&c)) {
        return Err("Enter the Zenrich extension ID shown at edge://extensions.".into());
    }
    let root = app.path().resource_dir().map_err(|e| e.to_string())?;
    let name = if cfg!(windows) {
        "zenrich-host.exe"
    } else {
        "zenrich-host"
    };
    let executable = root.join("local-helper").join(name);
    if !executable.is_file() {
        return Err(
            "This build does not include local processing. Install the full desktop package."
                .into(),
        );
    }
    let mut command = std::process::Command::new(executable);
    command.args(["--install", &extension_id]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let result = command.status().map_err(|e| e.to_string())?;
    if result.success() {
        Ok(())
    } else {
        Err("Local setup failed. Check that Zenrich is installed in a writable location.".into())
    }
}
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(all(debug_assertions, feature = "browser-fixture"))]
            fixture::start(app.handle().clone());
            #[cfg(target_os = "macos")]
            {
                app.set_menu(browser::keys::menu(app.handle())?)?;
                app.on_menu_event(|app, event| browser::keys::on_menu(app, event.id().as_ref()));
            }
            let _ = app;
            Ok(())
        })
        .manage(browser::BrowserState::default())
        .manage(browser::study::StudyRunner::default())
        .manage(browser::study::PageVolume::default())
        .manage(collection::CollectionState::default())
        .manage(collection::local_ai::LocalAi::default())
        .manage(collection::export::Export::default())
        .invoke_handler(tauri::generate_handler![
            install_local_helper,
            collection::local_ai::desktop_local_ai,
            collection::export::desktop_export,
            browser::browser_open,
            browser::browser_views,
            browser::browser_action,
            browser::browser_layout,
            browser::browser_download_read,
            browser::browser_capture,
            browser::study::browser_volume,
            browser::workspace_inset,
            browser::study::study_attach,
            browser::study::study_send,
            browser::study::study_take,
            browser::study::study_detach,
            collection::desktop_collection_supported,
            collection::desktop_collection_start,
            collection::desktop_collection_status,
            collection::desktop_collection_stop
        ])
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                for (label, remote) in window.app_handle().webview_windows() {
                    if label.starts_with("university-") || label == "archive-runtime" {
                        let _ = remote.close();
                    }
                }
            }
        })
        .plugin(tauri_plugin_http::init())
        // The plugin's default page script runs in every webview, university
        // tabs included: it cancelled each target="_blank" click there and
        // asked for IPC that tabs never get, so links such as ZEN's own
        // Portal sign-in did nothing. The workspace opens its own links
        // (src/ui/App.tsx); tabs open new-window links as tabs.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .run(tauri::generate_context!())
        .expect("Zenrich could not start");
}
