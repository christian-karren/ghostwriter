mod atomic;
mod auth;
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

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_opener::OpenerExt;

use crate::auth::{Account, Auth};
use crate::error::{AppError, AppResult};
use crate::paths::DataRoot;

async fn root(app: &AppHandle) -> AppResult<DataRoot> {
    let r = DataRoot::resolve(app)?;
    r.ensure_all().await?;
    Ok(r)
}

#[derive(serde::Serialize)]
struct AuthStatus {
    configured: bool,
    account: Option<Account>,
    /// Why the signed-in account's folder cannot be used.
    error: Option<String>,
}

/// Reported rather than returned as a failure, so the account can still be signed out.
async fn folder_error(root: AppResult<DataRoot>) -> Option<String> {
    let opened = match root {
        Ok(r) => r.ensure_all().await,
        Err(e) => Err(e),
    };
    opened.err().map(|e| e.to_string())
}

#[tauri::command]
async fn auth_status(app: AppHandle, auth: State<'_, Auth>) -> AppResult<AuthStatus> {
    let account = auth.account();
    let error = match account {
        Some(_) => folder_error(DataRoot::resolve(&app)).await,
        None => None,
    };
    Ok(AuthStatus {
        configured: auth.configured(),
        account,
        error,
    })
}

#[tauri::command]
async fn sign_in(app: AppHandle, auth: State<'_, Auth>) -> AppResult<()> {
    auth.sign_in(|url| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|_| AppError::Auth("Could not open your browser.".into()))
    })
    .await?;
    Ok(())
}

#[tauri::command]
fn cancel_sign_in(auth: State<'_, Auth>) {
    auth.cancel_sign_in();
}

#[tauri::command]
async fn sign_out(auth: State<'_, Auth>) -> AppResult<()> {
    auth.sign_out().await
}

#[tauri::command]
async fn has_openai_key(auth: State<'_, Auth>) -> AppResult<bool> {
    Ok(secrets::openai_key(&auth.require_account()?.id)?.is_some())
}

#[tauri::command]
async fn save_openai_key(auth: State<'_, Auth>, key: String) -> AppResult<()> {
    secrets::save_openai_key(&auth.require_account()?.id, &key)
}

#[tauri::command]
async fn remove_openai_key(auth: State<'_, Auth>) -> AppResult<()> {
    secrets::remove_openai_key(&auth.require_account()?.id)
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
    auth: State<'_, Auth>,
) -> AppResult<openai::GenerateResult> {
    requests
        .run(request_id.as_deref(), async {
            let key = drafting_key(&auth.require_account()?)?;
            let id_token = match key {
                Some(_) => None,
                None => Some(auth.id_token().await?),
            };
            proxy::dispatch_generate(
                key,
                |api_key, validated| async move {
                    let ledger = DataRoot::app_wide(&app)?.0.join("openai-usage.json");
                    openai::generate(&client, &ledger, &api_key, validated).await
                },
                &proxy_client,
                proxy::configured_base_url(),
                operation.as_deref(),
                device_id.as_deref(),
                id_token.as_deref(),
                input,
            )
            .await
        })
        .await
}

fn drafting_key(account: &Account) -> AppResult<Option<String>> {
    if cfg!(target_os = "macos") {
        secrets::openai_key(&account.id)
    } else {
        Ok(None)
    }
}

#[tauri::command]
async fn check_drafting_readiness(
    proxy_client: State<'_, proxy::ProxyClient>,
    device_id: Option<String>,
    auth: State<'_, Auth>,
) -> AppResult<proxy::DraftingReadiness> {
    let has_key = drafting_key(&auth.require_account()?)?.is_some();
    let id_token = match has_key {
        true => None,
        false => Some(auth.id_token().await?),
    };
    Ok(proxy::check_readiness(
        has_key,
        &proxy_client,
        proxy::configured_base_url(),
        device_id.as_deref(),
        id_token.as_deref(),
    )
    .await)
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
async fn add_sample(
    app: AppHandle,
    input: samples::AddSampleInput,
) -> AppResult<samples::SampleMeta> {
    let r = root(&app).await?;
    samples::add(&r, input).await
}

#[tauri::command]
async fn update_sample(
    app: AppHandle,
    id: String,
    input: samples::UpdateSampleInput,
) -> AppResult<samples::SampleMeta> {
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
async fn append_correction(
    app: AppHandle,
    correction: corrections::Correction,
) -> AppResult<corrections::Correction> {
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
async fn write_settings(
    app: AppHandle,
    settings: settings::Settings,
) -> AppResult<settings::Settings> {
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

#[derive(Default)]
struct ExitGuard(AtomicBool);

impl ExitGuard {
    fn needs_confirmation(&self) -> bool {
        !self.0.load(Ordering::Relaxed)
    }

    fn confirm_exit(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
fn confirm_exit(app: AppHandle, guard: State<'_, ExitGuard>) {
    guard.confirm_exit();
    app.exit(0);
}

fn request_exit_confirmation(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = window.emit("studio-exit-requested", ());
}

#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "ghostwriter-quit";

#[cfg(target_os = "macos")]
fn guarded_mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    let menu = Menu::default(app)?;
    let items = menu.items()?;
    let app_menu = items
        .first()
        .and_then(MenuItemKind::as_submenu)
        .expect("macOS default menu starts with the application submenu");
    let quit_index = app_menu.items()?.len() - 1;
    let quit = MenuItem::with_id(
        app,
        QUIT_MENU_ID,
        format!("Quit {}", app.package_info().name),
        true,
        Some("Cmd+Q"),
    )?;
    // The native terminate: item bypasses Tauri's preventable ExitRequested event.
    app_menu.remove_at(quit_index)?;
    app_menu.append(&quit)?;
    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(guarded_mac_menu).on_menu_event(|app, event| {
        if event.id() == QUIT_MENU_ID {
            app.exit(0);
        }
    });

    builder
        .manage(openai::client().expect("failed to initialize OpenAI HTTP client"))
        .manage(
            proxy::ProxyClient::new().expect("failed to initialize Ghostwriter proxy HTTP client"),
        )
        .manage(proxy::GenerationRequests::default())
        .manage(ExitGuard::default())
        .manage(Auth::new().expect("failed to initialize Google sign-in HTTP client"))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if let Some(webview) = window
                    .get_webview_window("main")
                    .filter(|_| window.state::<ExitGuard>().needs_confirmation())
                {
                    api.prevent_close();
                    request_exit_confirmation(&webview);
                }
            }
        })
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
                if let Ok(r) = DataRoot::app_wide(&handle) {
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
            auth_status,
            sign_in,
            cancel_sign_in,
            sign_out,
            has_openai_key,
            save_openai_key,
            remove_openai_key,
            register_generate_text,
            cancel_generate_text,
            generate_text,
            check_drafting_readiness,
            confirm_exit,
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
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                if let Some(webview) = app
                    .get_webview_window("main")
                    .filter(|_| app.state::<ExitGuard>().needs_confirmation())
                {
                    api.prevent_exit();
                    request_exit_confirmation(&webview);
                }
            }
        });
}

#[cfg(test)]
mod unsaved_exit_tests {
    use super::ExitGuard;

    #[test]
    fn every_exit_is_deferred_until_the_renderer_confirms() {
        let guard = ExitGuard::default();
        assert!(guard.needs_confirmation());
        assert!(guard.needs_confirmation());
        guard.confirm_exit();
        assert!(!guard.needs_confirmation());
    }
}

#[cfg(test)]
mod auth_status_tests {
    use super::*;

    #[tokio::test]
    async fn an_unusable_account_folder_is_reported_without_failing() {
        let base = std::env::temp_dir().join(uuid::Uuid::now_v7().to_string());
        assert_eq!(folder_error(Ok(DataRoot(base.clone()))).await, None);
        let file = base.join("not-a-folder");
        std::fs::write(&file, "").unwrap();
        assert!(folder_error(Ok(DataRoot(file))).await.is_some());
        std::fs::remove_dir_all(base).unwrap();
    }
}
