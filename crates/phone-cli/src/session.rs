//! Per-device cross-turn session persistence with atomic writes and stale-lock-safe locking.
//!
//! Sessions are stored under `~/.phone-cli/sessions/<key>.json` (overrideable via
//! `PHONE_CLI_SESSIONS_DIR`). Every write uses a private temp file + atomic rename and
//! refuses symlinks.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lusor_drivers::interact::SnapshotScreen;
use lusor_format::Platform;
use serde::{Deserialize, Serialize};

use crate::output::CliError;

const STALE_LOCK_GRACE: Duration = Duration::from_millis(200);
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Persisted state for one local or cloud `phone-cli` session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedSession {
    /// Sanitized session key.
    pub key: String,
    /// Target mobile platform (`android` or `ios`).
    pub platform: Platform,
    /// Device serial, UDID, WDA URL, or cloud device ID.
    pub device: String,
    /// Whether this session targets Lusor Cloud.
    #[serde(default)]
    pub cloud: bool,
    /// Active Lusor Cloud `/v1/interact` task ID when `cloud == true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud_task_id: Option<String>,
    /// Monotonic snapshot sequence floor across turns.
    pub seq: u64,
    /// Last active snapshot when still valid across turns.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<SnapshotScreen>,
}

/// Derives a safe default session key from mode, platform, and device identifier.
#[must_use]
pub fn default_session_key(cloud: bool, platform: Platform, device: &str) -> String {
    let prefix = if cloud {
        "cloud"
    } else {
        match platform {
            Platform::Ios => "ios",
            Platform::Android => "android",
        }
    };
    let mut sanitized = String::with_capacity(device.len().min(64));
    for b in device.bytes() {
        if sanitized.len() >= 64 {
            break;
        }
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_') {
            sanitized.push(char::from(b));
        } else {
            sanitized.push('_');
        }
    }
    let trimmed = sanitized.trim_matches('_');
    if trimmed.is_empty() {
        format!("{prefix}-default")
    } else {
        format!("{prefix}-{trimmed}")
    }
}

/// Validates a session key so it cannot escape the sessions directory.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] if `key` is empty, too long, or contains unsafe characters.
pub fn validate_session_key(key: &str) -> Result<(), CliError> {
    if key.is_empty()
        || key.len() > 128
        || key == "."
        || key == ".."
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err(CliError::bad_request(
            "bad_request",
            format!(
                "invalid --session \"{key}\": use letters, digits, hyphens, underscores, or dots only"
            ),
        ));
    }
    Ok(())
}

/// Resolves the default sessions directory (`PHONE_CLI_SESSIONS_DIR` or `~/.phone-cli/sessions`).
#[must_use]
pub fn default_sessions_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("PHONE_CLI_SESSIONS_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return resolve_dir_path(Path::new(trimmed));
        }
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map_or_else(
            || std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
            PathBuf::from,
        );
    home.join(".phone-cli").join("sessions")
}

fn resolve_dir_path(raw: &Path) -> PathBuf {
    if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        std::env::current_dir().map_or_else(|_| raw.to_path_buf(), |cwd| cwd.join(raw))
    }
}

fn is_macos_system_symlink(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        let expected = match path.to_str() {
            Some("/var") => "private/var",
            Some("/tmp") => "private/tmp",
            Some("/etc") => "private/etc",
            _ => return false,
        };
        fs::read_link(path).is_ok_and(|target| {
            let s = target.to_string_lossy();
            s == expected || s == format!("/{expected}")
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        false
    }
}

fn check_not_symlink(path: &Path, label: &str) -> Result<Option<fs::Metadata>, CliError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    format!("refusing symbolic link at {label}: {}", path.display()),
                ));
            }
            Ok(Some(meta))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(CliError::runtime(
            "io_error",
            format!("failed to inspect {label}: {err}"),
        )),
    }
}

fn check_no_symlink_components(path: &Path, label: &str) -> Result<(), CliError> {
    let mut cur = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::Prefix(_) | std::path::Component::RootDir => {
                cur.push(component.as_os_str());
            }
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                cur.push("..");
            }
            std::path::Component::Normal(part) => {
                cur.push(part);
                match fs::symlink_metadata(&cur) {
                    Ok(meta) => {
                        if meta.file_type().is_symlink() && !is_macos_system_symlink(&cur) {
                            return Err(CliError::bad_request(
                                "unsafe_path",
                                format!("refusing symbolic link at {label}: {}", cur.display()),
                            ));
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
                    Err(err) => {
                        return Err(CliError::runtime(
                            "io_error",
                            format!("failed to inspect {label}: {err}"),
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

fn set_private_dir_mode(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    }
}

fn ensure_private_dir(dir: &Path) -> Result<(), CliError> {
    let resolved = resolve_dir_path(dir);
    check_no_symlink_components(&resolved, "sessions directory")?;
    let mut ancestors = Vec::new();
    let mut cur = resolved.clone();
    while !cur.exists() {
        ancestors.push(cur.clone());
        if !cur.pop() {
            break;
        }
    }
    if let Some(meta) = check_not_symlink(&cur, "session ancestor")? {
        if !meta.is_dir() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!(
                    "session directory ancestor is not a directory: {}",
                    cur.display()
                ),
            ));
        }
    }
    for to_create in ancestors.into_iter().rev() {
        check_not_symlink(&to_create, "session directory")?;
        if let Err(err) = fs::create_dir(&to_create) {
            if err.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(CliError::runtime(
                    "io_error",
                    format!("failed to create {}: {err}", to_create.display()),
                ));
            }
        }
        set_private_dir_mode(&to_create).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to set 0700 on {}: {err}", to_create.display()),
            )
        })?;
    }
    if let Some(meta) = check_not_symlink(&resolved, "sessions directory")? {
        if !meta.is_dir() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!("sessions path is not a directory: {}", resolved.display()),
            ));
        }
        set_private_dir_mode(&resolved).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to set 0700 on {}: {err}", resolved.display()),
            )
        })?;
    }
    Ok(())
}

/// Exclusive per-session file lock guard. Automatically removed on drop.
#[derive(Debug)]
pub struct SessionLockGuard {
    path: PathBuf,
    payload: String,
}

impl SessionLockGuard {
    /// Acquires an exclusive lock file for `key` under `sessions_dir`.
    ///
    /// Reclaims stale lock files left by dead processes on Linux after a brief grace period.
    ///
    /// # Errors
    ///
    /// Returns [`CliError`] with code `"busy"`, `"unsafe_path"`, or `"io_error"`.
    pub fn acquire(sessions_dir: &Path, key: &str) -> Result<Self, CliError> {
        validate_session_key(key)?;
        let resolved_dir = resolve_dir_path(sessions_dir);
        ensure_private_dir(&resolved_dir)?;

        let lock_path = resolved_dir.join(format!("{key}.lock"));
        let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let payload = format!("{}:{seq}:{nanos:x}\n", std::process::id());

        for attempt in 0..2 {
            if let Some(meta) = check_not_symlink(&lock_path, "session lock")? {
                if !meta.is_file() {
                    return Err(CliError::bad_request(
                        "unsafe_path",
                        format!(
                            "session lock is not a regular file: {}",
                            lock_path.display()
                        ),
                    ));
                }
            }

            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            match opts.open(&lock_path) {
                Ok(mut file) => {
                    if let Err(err) = file
                        .write_all(payload.as_bytes())
                        .and_then(|()| file.flush())
                    {
                        drop(file);
                        let _ = fs::remove_file(&lock_path);
                        return Err(CliError::runtime(
                            "io_error",
                            format!("failed to write session lock: {err}"),
                        ));
                    }
                    return Ok(Self {
                        path: lock_path,
                        payload,
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    if attempt == 0 && try_reclaim_stale_lock(&lock_path) {
                        continue;
                    }
                    return Err(CliError::bad_request(
                        "busy",
                        format!(
                            "session \"{key}\" already has a command running; wait for it to finish"
                        ),
                    ));
                }
                Err(err) => {
                    return Err(CliError::runtime(
                        "io_error",
                        format!("failed to acquire session lock: {err}"),
                    ));
                }
            }
        }

        Err(CliError::bad_request(
            "busy",
            format!("session \"{key}\" already has a command running"),
        ))
    }
}

impl Drop for SessionLockGuard {
    fn drop(&mut self) {
        if fs::symlink_metadata(&self.path).is_ok_and(|m| m.is_file())
            && fs::read_to_string(&self.path).is_ok_and(|raw| raw == self.payload)
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(target_os = "linux")]
fn try_reclaim_stale_lock(lock_path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(lock_path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    let Ok(modified) = meta.modified() else {
        return false;
    };
    let Ok(age) = SystemTime::now().duration_since(modified) else {
        return false;
    };
    if age < STALE_LOCK_GRACE {
        return false;
    }
    let Ok(raw) = fs::read_to_string(lock_path) else {
        return false;
    };
    let Some(pid_str) = raw.trim().split(':').next() else {
        return false;
    };
    let Ok(holder_pid) = pid_str.parse::<u32>() else {
        return false;
    };
    if holder_pid == 0 || holder_pid == std::process::id() {
        return false;
    }
    let proc_root = Path::new("/proc");
    if !proc_root.is_dir() || proc_root.join(holder_pid.to_string()).exists() {
        return false;
    }
    fs::remove_file(lock_path).is_ok()
}

#[cfg(not(target_os = "linux"))]
fn try_reclaim_stale_lock(_lock_path: &Path) -> bool {
    let _ = STALE_LOCK_GRACE;
    false
}

/// Loads an existing session from `<sessions_dir>/<key>.json`, returning `Ok(None)` if absent.
///
/// # Errors
///
/// Returns [`CliError`] on invalid key, symlink violation, I/O error, or corrupt JSON.
pub fn load_session_optional(
    sessions_dir: &Path,
    key: &str,
) -> Result<Option<PersistedSession>, CliError> {
    validate_session_key(key)?;
    let resolved_dir = resolve_dir_path(sessions_dir);
    check_no_symlink_components(&resolved_dir, "sessions directory")?;
    let path = resolved_dir.join(format!("{key}.json"));
    let Some(meta) = check_not_symlink(&path, "session file")? else {
        return Ok(None);
    };
    if !meta.is_file() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("session path is not a regular file: {}", path.display()),
        ));
    }
    let raw = fs::read_to_string(&path).map_err(|err| {
        CliError::runtime("io_error", format!("failed to read session file: {err}"))
    })?;
    let session: PersistedSession = serde_json::from_str(&raw).map_err(|err| {
        CliError::bad_request(
            "invalid_session",
            format!("corrupt session file \"{key}\": {err}"),
        )
    })?;
    Ok(Some(session))
}

/// Atomically writes a [`PersistedSession`] to `<sessions_dir>/<key>.json` with `0700`/`0600` modes.
///
/// # Errors
///
/// Returns [`CliError`] on invalid key, symlink violation, or filesystem failure.
pub fn save_session(sessions_dir: &Path, session: &PersistedSession) -> Result<(), CliError> {
    validate_session_key(&session.key)?;
    let resolved_dir = resolve_dir_path(sessions_dir);
    ensure_private_dir(&resolved_dir)?;

    let path = resolved_dir.join(format!("{}.json", session.key));
    if let Some(meta) = check_not_symlink(&path, "session file")? {
        if !meta.is_file() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!("session path is not a regular file: {}", path.display()),
            ));
        }
    }

    let encoded = serde_json::to_string_pretty(session).map_err(|err| {
        CliError::runtime(
            "serialize_error",
            format!("failed to encode session: {err}"),
        )
    })?;

    let tmp_seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = resolved_dir.join(format!(
        ".{}.tmp.{}.{}",
        session.key,
        std::process::id(),
        tmp_seq
    ));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp_path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to open temp session file: {err}"),
        )
    })?;
    if let Err(err) = file
        .write_all(encoded.as_bytes())
        .and_then(|()| file.write_all(b"\n"))
        .and_then(|()| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
        return Err(CliError::runtime(
            "io_error",
            format!("failed to write temp session file: {err}"),
        ));
    }
    drop(file);

    if let Err(err) = fs::rename(&tmp_path, &path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(CliError::runtime(
            "io_error",
            format!("failed to replace session file: {err}"),
        ));
    }
    Ok(())
}
