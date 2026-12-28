fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "install_local_helper",
            "desktop_local_ai",
            "desktop_export",
            "browser_open",
            "browser_views",
            "browser_action",
            "browser_layout",
            "browser_download_read",
            "browser_capture",
            "browser_volume",
            "workspace_inset",
            "study_attach",
            "study_send",
            "study_take",
            "study_detach",
            "desktop_collection_supported",
            "desktop_collection_start",
            "desktop_collection_status",
            "desktop_collection_stop",
        ]),
    ))
    .expect("Tauri build configuration failed");
}
