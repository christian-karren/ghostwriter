use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult};

/// The native picker, not a renderer-provided path, chooses where writing is saved.
#[tauri::command]
pub async fn export_draft(app: AppHandle, text: String, filename: String) -> AppResult<bool> {
    if text.len() > 2_000_000 {
        return Err(AppError::Invalid("Draft is too large to export".into()));
    }
    let filename = filename
        .chars()
        .filter(|c| c.is_alphanumeric() || "-_. ".contains(*c))
        .take(100)
        .collect::<String>();
    let filename = if filename.is_empty() {
        "ghostwriter-draft.md".to_string()
    } else {
        filename
    };
    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Export your draft")
            .set_file_name(filename)
            .add_filter("Markdown", &["md"])
            .blocking_save_file()
    })
    .await
    .map_err(|_| AppError::Invalid("Could not open the save dialog".into()))?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::Invalid("Choose a file on this Mac".into()))?;
    crate::atomic::write_atomic_string(&path, &text).await?;
    Ok(true)
}
