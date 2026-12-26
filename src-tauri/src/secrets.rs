use keyring::Entry;

use crate::error::{AppError, AppResult};

const SERVICE: &str = "com.ghostwriter.app";
const OPENAI_ACCOUNT: &str = "openai-api-key";
const GOOGLE_ACCOUNT: &str = "google-session";

/// Only macOS persists the session; elsewhere it lasts until the app quits.
pub fn google_session() -> AppResult<Option<String>> {
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }
    read_key(Entry::new(SERVICE, GOOGLE_ACCOUNT)?)
}

pub fn save_google_session(session: &str) -> AppResult<()> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    Ok(Entry::new(SERVICE, GOOGLE_ACCOUNT)?.set_password(session)?)
}

pub fn remove_google_session() -> AppResult<()> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    delete_key(Entry::new(SERVICE, GOOGLE_ACCOUNT)?)
}

fn openai_entry(owner: &str) -> AppResult<Entry> {
    if !cfg!(target_os = "macos") {
        return Err(AppError::Drafting(
            "In-app OpenAI keys require macOS Keychain. On this platform, run Ghostwriter in your browser with the local proxy.",
        ));
    }
    Ok(Entry::new(SERVICE, &format!("{OPENAI_ACCOUNT}:{owner}"))?)
}

pub fn openai_key(owner: &str) -> AppResult<Option<String>> {
    read_key(openai_entry(owner)?)
}

fn read_key(entry: Entry) -> AppResult<Option<String>> {
    match entry.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub fn save_openai_key(owner: &str, key: &str) -> AppResult<()> {
    let key = key.trim();
    if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(AppError::Drafting("Enter a valid OpenAI API key."));
    }
    Ok(openai_entry(owner)?.set_password(key)?)
}

pub fn remove_openai_key(owner: &str) -> AppResult<()> {
    delete_key(openai_entry(owner)?)
}

pub fn delete_legacy_key() -> AppResult<()> {
    delete_key(Entry::new(SERVICE, "gemini-api-key")?)
}

fn delete_key(entry: Entry) -> AppResult<()> {
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err.into()),
    }
}

#[cfg(all(test, not(target_os = "macos")))]
mod tests {
    use super::*;

    #[test]
    fn does_not_report_saving_a_key_to_the_non_macos_mock() {
        assert!(matches!(
            save_openai_key("1", "test-key"),
            Err(AppError::Drafting(_))
        ));
        assert!(matches!(openai_key("1"), Err(AppError::Drafting(_))));
    }
}
