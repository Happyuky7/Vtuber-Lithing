//! Secrets in the system's credential store: the Twitch sign-in tokens, the YouTube API key and
//! the OBS WebSocket password.
//!
//! Windows keeps them in the Credential Manager, Linux in the Secret Service (GNOME Keyring,
//! KWallet, KeePassXC...) over D-Bus; each one is a generic credential of the service
//! `Vtuber-Lithing` named after the secret. Only the names in [`ALLOWED`] can be read or
//! written, so the page (and the plugins sharing it) cannot use this to reach other
//! credentials. Values are never logged and never part of an error message.
//!
//! Android, and a desktop without a reachable store (Linux with no Secret Service running),
//! answers "unavailable": the page then keeps the secret in its own private storage as before
//! (src/app/secure-secrets.ts), so nobody loses a login.

/// The credential store's service name: every secret is `<SERVICE>` / `<name>`.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
const SERVICE: &str = "Vtuber-Lithing";

/// The secrets the page may keep here.
const ALLOWED: [&str; 3] = ["twitch-auth", "youtube-api-key", "obs-websocket-password"];

/// Windows stores at most 2560 bytes per credential; the Twitch tokens are a few hundred.
const MAX_VALUE_BYTES: usize = 2048;

fn check_name(name: &str) -> Result<&'static str, String> {
    ALLOWED.iter().copied().find(|allowed| *allowed == name).ok_or_else(|| "Unknown secret name.".to_string())
}

fn check_value(value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err("An empty secret is deleted, not stored.".into());
    }
    if value.len() > MAX_VALUE_BYTES {
        return Err("The secret is too long for the credential store.".into());
    }
    Ok(())
}

/// Errors without the value: keyring's own messages could quote the stored bytes (`BadEncoding`).
#[cfg(any(windows, target_os = "linux"))]
fn describe(error: &keyring::Error) -> String {
    match error {
        keyring::Error::NoStorageAccess(inner) => format!("The credential store is not accessible: {inner}"),
        keyring::Error::PlatformFailure(inner) => format!("The credential store failed: {inner}"),
        keyring::Error::NoEntry => "No such secret.".into(),
        keyring::Error::BadEncoding(_) => "The stored secret is not valid text.".into(),
        keyring::Error::TooLong(_, _) => "The secret is too long for the credential store.".into(),
        keyring::Error::Invalid(attribute, _) => format!("Invalid credential attribute: {attribute}"),
        keyring::Error::Ambiguous(_) => "More than one stored credential matches this secret.".into(),
        _ => "The credential store failed.".into(),
    }
}

#[cfg(any(windows, target_os = "linux"))]
mod store {
    use super::{describe, SERVICE};

    fn entry(name: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, name).map_err(|error| describe(&error))
    }

    pub fn get(name: &str) -> Result<Option<String>, String> {
        match entry(name)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(describe(&error)),
        }
    }

    /// Writes, then reads back: the page deletes its own copy only after a store that really keeps it.
    pub fn set(name: &str, value: &str) -> Result<(), String> {
        let entry = entry(name)?;
        entry.set_password(value).map_err(|error| describe(&error))?;
        match entry.get_password() {
            Ok(stored) if stored == value => Ok(()),
            Ok(_) => Err("The credential store did not keep the secret.".into()),
            Err(error) => Err(describe(&error)),
        }
    }

    pub fn delete(name: &str) -> Result<(), String> {
        match entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(describe(&error)),
        }
    }

    /// Whether the store answers at all (Linux without a Secret Service fails here).
    pub fn available() -> bool {
        get("twitch-auth").is_ok()
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod store {
    const UNAVAILABLE: &str = "No system credential store on this platform.";

    pub fn get(_name: &str) -> Result<Option<String>, String> {
        Err(UNAVAILABLE.into())
    }

    pub fn set(_name: &str, _value: &str) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }

    pub fn delete(_name: &str) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }

    pub fn available() -> bool {
        false
    }
}

/// The store can block (D-Bus, a keyring unlock prompt): off the main thread.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|_| "The credential store task failed.".to_string())?
}

#[tauri::command]
pub async fn secure_store_available() -> bool {
    blocking(|| Ok(store::available())).await.unwrap_or(false)
}

/// The secret, `null` when none is stored, or an error when the store cannot be used.
#[tauri::command]
pub async fn secure_secret_get(name: String) -> Result<Option<String>, String> {
    let name = check_name(&name)?;
    blocking(move || store::get(name)).await
}

#[tauri::command]
pub async fn secure_secret_set(name: String, value: String) -> Result<(), String> {
    let name = check_name(&name)?;
    check_value(&value)?;
    blocking(move || store::set(name, &value)).await
}

#[tauri::command]
pub async fn secure_secret_delete(name: String) -> Result<(), String> {
    let name = check_name(&name)?;
    blocking(move || store::delete(name)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allowed_names() {
        assert_eq!(check_name("twitch-auth"), Ok("twitch-auth"));
        assert_eq!(check_name("youtube-api-key"), Ok("youtube-api-key"));
        assert_eq!(check_name("obs-websocket-password"), Ok("obs-websocket-password"));
        for name in ["", "Twitch-Auth", "twitch-auth ", "other", "../twitch-auth", "twitch-auth\0", "obs-websocket", "OBS-WebSocket-Password"] {
            assert!(check_name(name).is_err(), "{name:?} must be refused");
        }
    }

    #[test]
    fn value_limits() {
        assert!(check_value("x").is_ok());
        assert!(check_value(&"x".repeat(MAX_VALUE_BYTES)).is_ok());
        assert!(check_value("").is_err());
        assert!(check_value(&"x".repeat(MAX_VALUE_BYTES + 1)).is_err());
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn errors_never_quote_the_value() {
        let secret = "fake-secret-value";
        let errors = [
            keyring::Error::BadEncoding(secret.as_bytes().to_vec()),
            keyring::Error::TooLong(secret.into(), 10),
            keyring::Error::Invalid("user".into(), secret.into()),
            keyring::Error::NoEntry,
        ];
        for error in &errors {
            assert!(!describe(error).contains(secret), "{error:?}");
        }
    }
}
