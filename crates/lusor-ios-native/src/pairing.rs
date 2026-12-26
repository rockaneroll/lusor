//! Pairing record storage and lockdown pairing flow.
//!
//! Uses a stored pairing record when accepted by the device; otherwise initiates
//! lockdown pairing (prompting "Trust This Computer?" on the iPhone) and stores
//! the resulting record. Pairing records are device access credentials: they are
//! never logged or included in error messages, and every call handling one runs
//! under [`quiet`] so `idevice`'s tracing subscriber cannot emit wire plists.

use std::fs::{self, OpenOptions};
use std::future::Future;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;

#[cfg(unix)]
use std::ffi::{CStr, CString, OsStr};
#[cfg(unix)]
use std::fs::File;
#[cfg(unix)]
use std::io::Read;
#[cfg(unix)]
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

#[cfg(any(not(unix), test))]
use std::path::Component;

use idevice::pairing_file::PairingFile;
use idevice::provider::{IdeviceProvider, UsbmuxdProvider};
use idevice::usbmuxd::UsbmuxdDevice;
use idevice::{Idevice, IdeviceError};
use tracing::instrument::WithSubscriber;

use crate::{Error, LABEL, Result, STEP_TIMEOUT, USBMUXD_TIMEOUT, bounded, lockdown, tx, usbmuxd};

/// Run `f` with tracing switched off for its whole duration (each poll runs
/// under a no-op subscriber, overriding any global or scoped subscriber).
pub(crate) fn quiet<F: Future>(f: F) -> impl Future<Output = F::Output> {
    f.with_subscriber(tracing::subscriber::NoSubscriber::default())
}

/// Storage backend for lockdown pairing records (plist bytes) keyed by UDID.
///
/// Built-in implementations are [`UsbmuxdStore`] (the system `usbmuxd` store)
/// and [`FilePairingStore`] (a host-owned directory), selected via
/// [`DefaultPairingStore`].
pub trait PairingStore {
    /// Load the stored pairing record bytes for `udid`, if present.
    fn get(&self, udid: &str) -> impl Future<Output = Result<Option<Vec<u8>>>> + Send;
    /// Persist pairing record bytes for `udid`.
    fn put(&self, udid: &str, record: &[u8]) -> impl Future<Output = Result<()>> + Send;
    /// Return the `SystemBUID` presented during a new pairing. Defaults to a
    /// fresh random UUID so the record is isolated from other host stores.
    fn system_buid(&self) -> impl Future<Output = Result<String>> + Send {
        async { Ok(random_id()) }
    }
}

fn random_id() -> String {
    uuid::Uuid::new_v4().to_string().to_uppercase()
}

/// The system `usbmuxd` pairing store (shared with Finder on macOS,
/// `libimobiledevice`/`usbmuxd` on Linux, or Apple Mobile Device Service on
/// Windows). Devices already trusted by this computer connect without a Trust
/// prompt.
#[derive(Debug, Clone, Copy, Default)]
pub struct UsbmuxdStore;

impl PairingStore for UsbmuxdStore {
    async fn get(&self, udid: &str) -> Result<Option<Vec<u8>>> {
        quiet(bounded(
            "usbmuxd read pair record",
            USBMUXD_TIMEOUT,
            async {
                let mut m = usbmuxd().await?;
                match m.get_pair_record(udid).await {
                    Ok(pf) => Ok(Some(pf.serialize().map_err(|_| {
                        Error::new("pairing", "pairing record did not serialize")
                    })?)),
                    Err(_) => Ok(None),
                }
            },
        ))
        .await
    }

    async fn put(&self, udid: &str, record: &[u8]) -> Result<()> {
        quiet(bounded(
            "usbmuxd save pair record",
            USBMUXD_TIMEOUT,
            async {
                let mut m = usbmuxd().await?;
                m.save_pair_record(udid, record.to_vec())
                    .await
                    .map_err(|_| {
                        Error::new("pairing", "usbmuxd refused to save the pairing record")
                    })
            },
        ))
        .await
    }

    async fn system_buid(&self) -> Result<String> {
        Ok(usbmuxd()
            .await?
            .get_buid()
            .await
            .unwrap_or_else(|_| random_id()))
    }
}

const PAIRING_DIR_ENV: &str = "LUSOR_LOCKDOWN_PAIRING_DIR";

/// File-backed pairing store holding one `<dir>/<UDID>.plist` file per device.
///
/// Nothing is written to the system `usbmuxd` store. On Unix, the directory is
/// restricted to mode `0700` and each record file to `0600`, with every lookup,
/// read, and write performed relative to the opened directory descriptor
/// (`openat`/`fstatat`/`renameat`) so symlinks and post-check path swaps are
/// refused. On Windows, symlinks are refused via `symlink_metadata` and writes
/// stage through a uniquely named temporary file before renaming into place.
/// `dir` must be an absolute path (not root) containing no `.` or `..`
/// components.
#[derive(Debug, Clone)]
pub struct FilePairingStore {
    dir: PathBuf,
}

impl FilePairingStore {
    /// Create a file-backed pairing store rooted at `dir`.
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    #[cfg(unix)]
    fn checked_dir(&self) -> Result<&Path> {
        let bytes = self.dir.as_os_str().as_bytes();
        let end = bytes
            .iter()
            .rposition(|&b| b != b'/')
            .map_or(0, |last| last + 1);
        let dir = &bytes[..end];
        let clean = bytes.first() == Some(&b'/')
            && !dir.is_empty()
            && !dir.contains(&0)
            && dir
                .split(|&b| b == b'/')
                .all(|part| part != b"." && part != b"..");
        if !clean {
            return Err(Error::new(
                "pairing",
                format!(
                    "{PAIRING_DIR_ENV} must be an absolute path, other than / and with no . or .. part, not {}",
                    self.dir.display()
                ),
            ));
        }
        Ok(Path::new(OsStr::from_bytes(dir)))
    }

    #[cfg(any(not(unix), test))]
    fn checked_dir_portable(&self) -> Result<&Path> {
        let mut has_normal = false;
        let mut clean = self.dir.is_absolute();
        for component in self.dir.components() {
            match component {
                Component::CurDir | Component::ParentDir => {
                    clean = false;
                    break;
                }
                Component::Normal(_) => has_normal = true,
                Component::RootDir | Component::Prefix(_) => {}
            }
        }
        if !clean || !has_normal {
            return Err(Error::new(
                "pairing",
                format!(
                    "{PAIRING_DIR_ENV} must be an absolute non-root path with no . or .. components, not {}",
                    self.dir.display()
                ),
            ));
        }
        Ok(self.dir.as_path())
    }

    #[cfg(not(unix))]
    fn checked_dir(&self) -> Result<&Path> {
        self.checked_dir_portable()
    }
}

fn record_name(udid: &str) -> Result<String> {
    let plain = !udid.is_empty()
        && udid.len() <= 128
        && udid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !plain {
        return Err(Error::new(
            "pairing",
            format!("the iPhone UDID {udid:?} is not a plain identifier"),
        ));
    }
    Ok(format!("{udid}.plist"))
}

fn file_error<'a>(what: &'a str, path: &'a Path) -> impl FnOnce(std::io::Error) -> Error + 'a {
    move |e| Error::new("pairing", format!("{what} {}: {e}", path.display()))
}

fn refuse(path: &Path, what: &str) -> Error {
    Error::new(
        "pairing",
        format!("{} is not {what} (symlinks are refused)", path.display()),
    )
}

#[cfg(unix)]
fn c_name(name: &str) -> Result<CString> {
    CString::new(name)
        .map_err(|_| Error::new("pairing", format!("{name:?} is not a plain file name")))
}

#[cfg(unix)]
fn open_dir(dir: &Path) -> Result<Option<File>> {
    let opened = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(dir);
    let file = match opened {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) => {
            return Err(refuse(dir, "a directory"));
        }
        Err(e) => return Err(file_error("open", dir)(e)),
    };
    let meta = file.metadata().map_err(file_error("read", dir))?;
    if !meta.is_dir() {
        return Err(refuse(dir, "a directory"));
    }
    if meta.permissions().mode() & 0o777 != 0o700 {
        file.set_permissions(fs::Permissions::from_mode(0o700))
            .map_err(file_error("restrict", dir))?;
    }
    Ok(Some(file))
}

#[cfg(unix)]
fn os_result(ret: libc::c_int) -> std::io::Result<libc::c_int> {
    if ret < 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(ret)
    }
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn open_at(
    dir: &File,
    name: &CStr,
    flags: libc::c_int,
    mode: libc::c_uint,
) -> std::io::Result<File> {
    // SAFETY: `dir` is an open directory fd and `name` is a valid NUL-terminated CStr.
    let fd = os_result(unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            mode,
        )
    })?;
    // SAFETY: `fd` is a newly opened, owned file descriptor returned by `openat`.
    Ok(File::from(unsafe { OwnedFd::from_raw_fd(fd) }))
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn file_type_at(dir: &File, name: &CStr) -> std::io::Result<libc::mode_t> {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: `dir` is an open directory fd, `name` is a valid NUL-terminated CStr,
    // and `stat` is a valid pointer to writable `libc::stat` storage.
    os_result(unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            name.as_ptr(),
            stat.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    })?;
    // SAFETY: `fstatat` succeeded and initialized `stat`.
    Ok(unsafe { stat.assume_init() }.st_mode & libc::S_IFMT)
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn rename_at(dir: &File, from: &CStr, to: &CStr) -> std::io::Result<()> {
    // SAFETY: `dir` is an open directory fd and `from`/`to` are valid NUL-terminated CStrs.
    os_result(unsafe {
        libc::renameat(dir.as_raw_fd(), from.as_ptr(), dir.as_raw_fd(), to.as_ptr())
    })?;
    Ok(())
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn unlink_at(dir: &File, name: &CStr) {
    // SAFETY: `dir` is an open directory fd and `name` is a valid NUL-terminated CStr.
    unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) };
}

#[cfg(unix)]
impl PairingStore for FilePairingStore {
    async fn get(&self, udid: &str) -> Result<Option<Vec<u8>>> {
        let name = record_name(udid)?;
        let dir = self.checked_dir()?;
        let Some(dir_file) = open_dir(dir)? else {
            return Ok(None);
        };
        let path = dir.join(&name);
        let opened = open_at(
            &dir_file,
            &c_name(&name)?,
            libc::O_RDONLY | libc::O_NONBLOCK,
            0,
        );
        let mut file = match opened {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) if e.raw_os_error() == Some(libc::ELOOP) => {
                return Err(refuse(&path, "a regular file"));
            }
            Err(e) => return Err(file_error("read", &path)(e)),
        };
        if !file
            .metadata()
            .map_err(file_error("read", &path))?
            .is_file()
        {
            return Err(refuse(&path, "a regular file"));
        }
        let mut record = Vec::new();
        file.read_to_end(&mut record)
            .map_err(file_error("read", &path))?;
        Ok(Some(record))
    }

    async fn put(&self, udid: &str, record: &[u8]) -> Result<()> {
        let name = record_name(udid)?;
        let dir = self.checked_dir()?;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(file_error("create", dir))?;
        let Some(dir_file) = open_dir(dir)? else {
            return Err(file_error("open", dir)(ErrorKind::NotFound.into()));
        };
        let path = dir.join(&name);
        let c_record = c_name(&name)?;
        match file_type_at(&dir_file, &c_record) {
            Ok(kind) if kind == libc::S_IFREG => {}
            Ok(_) => return Err(refuse(&path, "a regular file")),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(file_error("read", &path)(e)),
        }
        let temp_name = format!(".{udid}.{}.tmp", uuid::Uuid::new_v4().simple());
        let temp = dir.join(&temp_name);
        let c_temp = c_name(&temp_name)?;
        let mut file = open_at(
            &dir_file,
            &c_temp,
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
            0o600,
        )
        .map_err(file_error("create", &temp))?;
        let saved = file
            .set_permissions(fs::Permissions::from_mode(0o600))
            .and_then(|()| file.write_all(record))
            .and_then(|()| file.sync_all())
            .and_then(|()| rename_at(&dir_file, &c_temp, &c_record));
        if let Err(e) = saved {
            unlink_at(&dir_file, &c_temp);
            return Err(file_error("write", &path)(e));
        }
        Ok(())
    }
}

#[cfg(any(not(unix), test))]
fn check_dir_non_unix(dir: &Path) -> Result<bool> {
    match fs::symlink_metadata(dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(refuse(dir, "a directory"));
            }
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(file_error("read", dir)(e)),
    }
}

#[cfg(any(not(unix), test))]
fn check_regular_file_non_unix(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(refuse(path, "a regular file"));
            }
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(file_error("read", path)(e)),
    }
}

#[cfg(any(not(unix), test))]
pub(crate) fn get_non_unix(store: &FilePairingStore, udid: &str) -> Result<Option<Vec<u8>>> {
    let name = record_name(udid)?;
    let dir = store.checked_dir_portable()?;
    if !check_dir_non_unix(dir)? {
        return Ok(None);
    }
    let path = dir.join(&name);
    if !check_regular_file_non_unix(&path)? {
        return Ok(None);
    }
    let record = fs::read(&path).map_err(file_error("read", &path))?;
    Ok(Some(record))
}

#[cfg(any(not(unix), test))]
pub(crate) fn put_non_unix(store: &FilePairingStore, udid: &str, record: &[u8]) -> Result<()> {
    let name = record_name(udid)?;
    let dir = store.checked_dir_portable()?;
    fs::create_dir_all(dir).map_err(file_error("create", dir))?;
    if !check_dir_non_unix(dir)? {
        return Err(file_error("open", dir)(ErrorKind::NotFound.into()));
    }
    let path = dir.join(&name);
    let existed = check_regular_file_non_unix(&path)?;
    let temp_name = format!(".{udid}.{}.tmp", uuid::Uuid::new_v4().simple());
    let temp = dir.join(&temp_name);
    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(record)?;
        file.sync_all()?;
        drop(file);
        if existed {
            let meta = fs::symlink_metadata(&path)?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(std::io::Error::new(
                    ErrorKind::InvalidInput,
                    "destination is not a regular file",
                ));
            }
            fs::remove_file(&path)?;
        }
        fs::rename(&temp, &path)?;
        Ok(())
    })();
    if let Err(e) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(file_error("write", &path)(e));
    }
    Ok(())
}

#[cfg(not(unix))]
impl PairingStore for FilePairingStore {
    async fn get(&self, udid: &str) -> Result<Option<Vec<u8>>> {
        get_non_unix(self, udid)
    }

    async fn put(&self, udid: &str, record: &[u8]) -> Result<()> {
        put_non_unix(self, udid, record)
    }
}

/// Default pairing store: [`FilePairingStore`] at `LUSOR_LOCKDOWN_PAIRING_DIR`
/// when that environment variable is set and non-blank, otherwise
/// [`UsbmuxdStore`].
#[derive(Debug, Clone)]
pub enum DefaultPairingStore {
    /// Use the system `usbmuxd` pairing store.
    Usbmuxd,
    /// Use a private directory of `<UDID>.plist` files.
    File(FilePairingStore),
}

impl DefaultPairingStore {
    /// Resolve the pairing store from `LUSOR_LOCKDOWN_PAIRING_DIR`.
    #[must_use]
    pub fn from_env() -> Self {
        match std::env::var_os(PAIRING_DIR_ENV) {
            Some(dir) if !dir.to_string_lossy().trim().is_empty() => {
                Self::File(FilePairingStore::new(dir))
            }
            _ => Self::Usbmuxd,
        }
    }
}

impl PairingStore for DefaultPairingStore {
    async fn get(&self, udid: &str) -> Result<Option<Vec<u8>>> {
        match self {
            Self::Usbmuxd => UsbmuxdStore.get(udid).await,
            Self::File(store) => store.get(udid).await,
        }
    }

    async fn put(&self, udid: &str, record: &[u8]) -> Result<()> {
        match self {
            Self::Usbmuxd => UsbmuxdStore.put(udid, record).await,
            Self::File(store) => store.put(udid, record).await,
        }
    }

    async fn system_buid(&self) -> Result<String> {
        match self {
            Self::Usbmuxd => UsbmuxdStore.system_buid().await,
            Self::File(store) => store.system_buid().await,
        }
    }
}

/// A usbmuxd provider that presents a specific pairing record so the CoreDevice
/// tunnel uses the record this session paired with regardless of backing store.
#[derive(Debug)]
pub(crate) struct PairedProvider {
    inner: UsbmuxdProvider,
    pairing: PairingFile,
}

impl PairedProvider {
    pub(crate) fn new(inner: UsbmuxdProvider, pairing: PairingFile) -> Self {
        Self { inner, pairing }
    }
}

impl IdeviceProvider for PairedProvider {
    fn connect(
        &self,
        port: u16,
    ) -> Pin<Box<dyn Future<Output = std::result::Result<Idevice, IdeviceError>> + Send>> {
        self.inner.connect(port)
    }
    fn label(&self) -> &str {
        LABEL
    }
    fn get_pairing_file(
        &self,
    ) -> Pin<Box<dyn Future<Output = std::result::Result<PairingFile, IdeviceError>> + Send>> {
        let pf = self.pairing.clone();
        Box::pin(async move { Ok(pf) })
    }
}

/// Use the stored pairing record if the phone accepts it; otherwise pair and
/// store the new record. `wait_user` is invoked right before the Trust prompt.
pub(crate) async fn pair<S: PairingStore>(
    dev: &UsbmuxdDevice,
    store: &S,
    wait_user: impl Fn(&str),
) -> Result<PairingFile> {
    quiet(async {
        if let Some(bytes) = store.get(&dev.udid).await? {
            if let Ok(pf) = PairingFile::from_bytes(&bytes) {
                let ok = bounded("trust", STEP_TIMEOUT, async {
                    let mut ld = lockdown(dev).await?;
                    Ok(ld.start_session(&pf).await.is_ok())
                })
                .await?;
                if ok {
                    return Ok(pf);
                }
            }
            log::info!("stored pairing record rejected by the phone; pairing again");
        }
        wait_user("unlock the iPhone, tap Trust and enter the passcode");
        let pf = bounded("trust", STEP_TIMEOUT, new_pairing(dev, store)).await?;
        let bytes = pf
            .clone()
            .serialize()
            .map_err(|_| Error::new("pairing", "pairing record did not serialize"))?;
        store.put(&dev.udid, &bytes).await?;
        Ok(pf)
    })
    .await
}

/// Lockdown `pair`. Validates the device public key before calling `idevice`'s
/// `pair` (which panics on malformed keys) and executes in an abort-on-drop
/// task so timeouts or cancellations clean up promptly.
async fn new_pairing<S: PairingStore>(dev: &UsbmuxdDevice, store: &S) -> Result<PairingFile> {
    use rsa::pkcs1::DecodeRsaPublicKey;
    let buid = store.system_buid().await?;
    let mut ld = lockdown(dev).await?;
    let key = ld
        .get_value(Some("DevicePublicKey"), None)
        .await
        .map_err(tx("DevicePublicKey"))?;
    let valid = key
        .as_data()
        .and_then(|k| std::str::from_utf8(k).ok())
        .is_some_and(|pem| rsa::RsaPublicKey::from_pkcs1_pem(pem).is_ok());
    if !valid {
        return Err(Error::new(
            "pairing",
            "the iPhone sent a malformed public key; not pairing",
        ));
    }
    let host_id = random_id();
    let task = AbortOnDrop(tokio::spawn(quiet(async move {
        ld.pair(host_id, buid, Some(LABEL))
            .await
            .map_err(tx("pair"))
    })));
    task.join().await.unwrap_or_else(|e| {
        Err(Error::new(
            "pairing",
            if e.is_panic() {
                "pairing failed inside idevice (panic)"
            } else {
                "pairing task cancelled"
            },
        ))
    })
}

/// Aborts the task when dropped, before or while it is awaited.
struct AbortOnDrop<T>(tokio::task::JoinHandle<T>);

impl<T> AbortOnDrop<T> {
    async fn join(mut self) -> std::result::Result<T, tokio::task::JoinError> {
        (&mut self.0).await
    }
}

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}
