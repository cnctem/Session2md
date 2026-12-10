//! Reveal a path in the platform file manager.

use std::path::Path;

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

pub(crate) fn reveal_path(app: &AppHandle, path: &Path) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|error| error.to_string())
}
