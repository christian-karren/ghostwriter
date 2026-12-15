use keyring::Entry;

use crate::error::AppResult;

const SERVICE: &str = "com.ghostwriter.app";
const ACCOUNT: &str = "gemini-api-key";

fn entry() -> AppResult<Entry> {
    Ok(Entry::new(SERVICE, ACCOUNT)?)
}

pub fn delete_key() -> AppResult<()> {
    let e = entry()?;
    match e.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err.into()),
    }
}
