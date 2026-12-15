use keyring::Entry;

use crate::error::{AppError, AppResult};

const SERVICE: &str = "com.ghostwriter.app";
const OPENAI_ACCOUNT: &str = "openai-api-key";

fn openai_entry() -> AppResult<Entry> {
    if !cfg!(target_os = "macos") {
        return Err(AppError::Drafting(
            "In-app OpenAI keys require macOS Keychain. On this platform, run Ghostwriter in your browser with the local proxy.",
        ));
    }
    Ok(Entry::new(SERVICE, OPENAI_ACCOUNT)?)
}

pub fn openai_key() -> AppResult<Option<String>> {
    match openai_entry()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub fn save_openai_key(key: &str) -> AppResult<()> {
    let key = key.trim();
    if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(AppError::Drafting("Enter a valid OpenAI API key."));
    }
    Ok(openai_entry()?.set_password(key)?)
}

pub fn remove_openai_key() -> AppResult<()> {
    delete_key(openai_entry()?)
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
            save_openai_key("test-key"),
            Err(AppError::Drafting(_))
        ));
        assert!(matches!(openai_key(), Err(AppError::Drafting(_))));
    }
}
