use keyring::Entry;

use crate::error::AppResult;

const SERVICE: &str = "com.ghostwriter.app";
const OPENAI_ACCOUNT: &str = "openai-api-key";

pub fn openai_key() -> AppResult<Option<String>> {
    match Entry::new(SERVICE, OPENAI_ACCOUNT)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub fn save_openai_key(key: &str) -> AppResult<()> {
    let key = key.trim();
    if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(crate::error::AppError::Drafting(
            "Enter a valid OpenAI API key.",
        ));
    }
    Ok(Entry::new(SERVICE, OPENAI_ACCOUNT)?.set_password(key)?)
}

pub fn remove_openai_key() -> AppResult<()> {
    delete_key(OPENAI_ACCOUNT)
}

pub fn delete_legacy_key() -> AppResult<()> {
    delete_key("gemini-api-key")
}

fn delete_key(account: &str) -> AppResult<()> {
    match Entry::new(SERVICE, account)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err.into()),
    }
}
