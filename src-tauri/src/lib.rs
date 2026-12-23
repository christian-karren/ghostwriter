mod atomic;
mod backup;
mod budget;
mod corrections;
mod draft_export;
mod error;
mod hash;
mod history;
mod openai;
mod paths;
mod proxy;
mod samples;
mod secrets;
mod settings;
mod studio;
mod voice;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::paths::DataRoot;

async fn root(app: &AppHandle) -> AppResult<DataRoot> {
    let r = DataRoot::resolve(app)?;
    r.ensure_all().await?;
    Ok(r)
}

#[tauri::command]
async fn has_openai_key() -> AppResult<bool> {
    Ok(secrets::openai_key()?.is_some())
}

#[tauri::command]
async fn save_openai_key(key: String) -> AppResult<()> {
    secrets::save_openai_key(&key)
}

#[tauri::command]
async fn remove_openai_key() -> AppResult<()> {
    secrets::remove_openai_key()
}

#[tauri::command]
fn register_generate_text(requests: State<'_, proxy::GenerationRequests>) -> String {
    requests.register()
}

#[tauri::command]
fn cancel_generate_text(requests: State<'_, proxy::GenerationRequests>, request_id: String) {
    requests.cancel(&request_id);
}

#[tauri::command]
async fn generate_text(
    app: AppHandle,
    client: State<'_, reqwest::Client>,
    proxy_client: State<'_, proxy::ProxyClient>,
    input: openai::GenerateInput,
    operation: Option<String>,
    device_id: Option<String>,
    requests: State<'_, proxy::GenerationRequests>,
    request_id: Option<String>,
) -> AppResult<openai::GenerateResult> {
    requests.run(request_id.as_deref(), async {
        let key = drafting_key()?;
        proxy::dispatch_generate(
            key,
            |api_key, validated| async move {
                let ledger = root(&app).await?.0.join("openai-usage.json");
                openai::generate(&client, &ledger, &api_key, validated).await
            },
            &proxy_client,
            proxy::configured_base_url(),
            operation.as_deref(),
            device_id.as_deref(),
            input,
        )
        .await
    }).await
}

fn drafting_key() -> AppResult<Option<String>> {
    if cfg!(target_os = "macos") {
        secrets::openai_key()
    } else {
        Ok(None)
    }
}

#[tauri::command]
async fn check_drafting_readiness(
    proxy_client: State<'_, proxy::ProxyClient>,
    device_id: Option<String>,
) -> AppResult<proxy::DraftingReadiness> {
    let has_key = drafting_key()?.is_some();
    Ok(proxy::check_readiness(has_key, &proxy_client, proxy::configured_base_url(), device_id.as_deref()).await)
}

#[tauri::command]
async fn list_samples(app: AppHandle) -> AppResult<Vec<samples::SampleMeta>> {
    let r = root(&app).await?;
    samples::list(&r).await
}

#[tauri::command]
async fn read_sample(app: AppHandle, id: String) -> AppResult<samples::SamplePayload> {
    let r = root(&app).await?;
    samples::read(&r, &id).await
}

#[tauri::command]
async fn add_sample(app: AppHandle, input: samples::AddSampleInput) -> AppResult<samples::SampleMeta> {
    let r = root(&app).await?;
    samples::add(&r, input).await
}

#[tauri::command]
async fn update_sample(app: AppHandle, id: String, input: samples::UpdateSampleInput) -> AppResult<samples::SampleMeta> {
    let r = root(&app).await?;
    samples::update(&r, &id, input).await
}

#[tauri::command]
async fn delete_sample(app: AppHandle, id: String) -> AppResult<()> {
    let r = root(&app).await?;
    samples::delete(&r, &id).await
}

#[tauri::command]
async fn read_profile(app: AppHandle) -> AppResult<voice::ProfileReadResult> {
    let r = root(&app).await?;
    voice::read_profile(&r).await
}

#[tauri::command]
async fn write_profile(app: AppHandle, input: voice::WriteProfileInput) -> AppResult<()> {
    let r = root(&app).await?;
    voice::write_profile(&r, input).await
}

#[tauri::command]
async fn read_corrections_digest(app: AppHandle) -> AppResult<voice::DigestReadResult> {
    let r = root(&app).await?;
    voice::read_digest(&r).await
}

#[tauri::command]
async fn write_corrections_digest(app: AppHandle, input: voice::WriteDigestInput) -> AppResult<()> {
    let r = root(&app).await?;
    voice::write_digest(&r, input).await
}

#[tauri::command]
async fn list_corrections(app: AppHandle) -> AppResult<Vec<corrections::Correction>> {
    let r = root(&app).await?;
    corrections::list(&r).await
}

#[tauri::command]
async fn append_correction(app: AppHandle, correction: corrections::Correction) -> AppResult<corrections::Correction> {
    let r = root(&app).await?;
    corrections::append(&r, correction).await
}

#[tauri::command]
async fn delete_correction(app: AppHandle, id: String) -> AppResult<()> {
    let r = root(&app).await?;
    corrections::delete(&r, &id).await
}

#[tauri::command]
async fn read_settings(app: AppHandle) -> AppResult<settings::Settings> {
    let r = root(&app).await?;
    settings::read(&r).await
}

#[tauri::command]
async fn write_settings(app: AppHandle, settings: settings::Settings) -> AppResult<settings::Settings> {
    let r = root(&app).await?;
    settings::write(&r, settings).await
}

#[tauri::command]
async fn list_generations(app: AppHandle) -> AppResult<Vec<history::GenerationSummary>> {
    let r = root(&app).await?;
    history::list(&r).await
}

#[tauri::command]
async fn read_generation(app: AppHandle, id: String) -> AppResult<history::GenerationFull> {
    let r = root(&app).await?;
    history::read(&r, &id).await
}

#[tauri::command]
async fn open_data_dir(app: AppHandle) -> AppResult<()> {
    let r = root(&app).await?;
    let path = r.0.to_string_lossy().to_string();
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| AppError::Invalid(format!("failed to open data dir: {e}")))?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(openai::client().expect("failed to initialize OpenAI HTTP client"))
        .manage(proxy::ProxyClient::new().expect("failed to initialize Ghostwriter proxy HTTP client"))
        .manage(proxy::GenerationRequests::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let _ = secrets::delete_legacy_key();
                if let Ok(r) = DataRoot::resolve(&handle) {
                    if let Err(e) = r.ensure_all().await {
                        log::error!("failed to ensure data dir: {e}");
                    } else {
                        log::info!("data dir ready at {}", r.0.display());
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            has_openai_key,
            save_openai_key,
            remove_openai_key,
            register_generate_text,
            cancel_generate_text,
            generate_text,
            check_drafting_readiness,
            list_samples,
            read_sample,
            add_sample,
            update_sample,
            delete_sample,
            read_profile,
            write_profile,
            read_corrections_digest,
            write_corrections_digest,
            list_corrections,
            append_correction,
            delete_correction,
            read_settings,
            write_settings,
            list_generations,
            read_generation,
            open_data_dir,
            draft_export::export_draft,
            studio::read_studio,
            studio::write_studio,
            studio::migrate_studio,
            backup::export_backup,
            backup::import_backup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
