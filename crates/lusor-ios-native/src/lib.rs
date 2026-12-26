//! Zero-Xcode native iOS 27+ device control driver over USB, Wi-Fi, and
//! Tailscale / RemotePairing tunnels: lockdown pairing, CoreDevice tunnel,
//! RSD, Cryptex1 Developer Disk Image (DDI), HID input, accessibility tree
//! snapshots, screenshots, display streaming, and Safari/WKWebView WebInspector.
//!
//! No runner app on the phone, no Xcode installation, and no Apple Developer
//! code signing are required.
//!
//! Requires a Tokio runtime (the tunnel's userspace TCP stack and stream/AX
//! readers run as spawned tasks). One [`Session`] per phone; its mutating
//! control methods take `&mut self`.
//!
//! Pairing records are device access credentials: they are passed only to the
//! [`PairingStore`] and to the device, and are never logged. Every call that
//! handles a pairing record runs with `tracing` disabled so `idevice` wire
//! debug logs cannot emit sensitive fields.

mod axstate;
mod cryptexd;
mod swipe;
mod tss;

mod audio;
mod ax;
mod ddi;
mod doctor;
mod front;
mod hid;
mod pairing;
mod pasteboard;
mod stream;
/// Apple WebInspector RSD client for Safari and WKWebView CDP inspection.
pub mod webinspector;

use std::any::Any;
use std::future::Future;
use std::net::IpAddr;
use std::num::NonZeroU32;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use idevice::pairing_file::PairingFile;
use idevice::services::core_device::{
    ImageFormat, IndigoHidClient, ScreenCaptureServiceClient, UniversalHidServiceClient,
};
use idevice::services::core_device_proxy::CoreDeviceProxy;
use idevice::services::diagnostics_relay::DiagnosticsRelayClient;
use idevice::services::lockdown::LockdownClient;
use idevice::services::rsd::RsdHandshake;
use idevice::tcp::handle::{AckProbe, AdapterHandle};
use idevice::usbmuxd::{Connection, UsbmuxdAddr, UsbmuxdConnection, UsbmuxdDevice};
use idevice::{Idevice, IdeviceService, RsdService};
use serde::Serialize;

pub use audio::{AudioSink, AudioUnit, CHANNELS, ELD_CONFIG, FRAME_SAMPLES, SAMPLE_RATE};
/// Timing and size measurements for one accessibility `/state` read (see [`Session::last_read`]).
pub use ax::Timing;
pub use ddi::DdiSources;
pub use doctor::{DoctorDevice, DoctorReport, doctor};
pub use front::{FrontApp, FrontReader};
pub use hid::{Button, DEVICE_TIMEOUT, Dropped, Hold, unmapped_chars};
/// Async byte stream required by [`NetTunnel`]: any Tokio
/// `AsyncRead + AsyncWrite + Unpin + Send + Sync + Debug`.
pub use idevice::ReadWrite;
use pairing::quiet;
pub use pairing::{DefaultPairingStore, FilePairingStore, PairingStore, UsbmuxdStore};
pub use pasteboard::NO_PASTEBOARD_SERVICE;
pub use stream::AccessUnit;
pub use webinspector::{
    TargetFrame, WEBINSPECTOR_RSD_SERVICES, WebInspectorClient, WebTarget, parse_target_frame,
    wrap_target_message,
};

const LABEL: &str = "lusor-ios-native";
/// Per-step connect timeout.
const STEP_TIMEOUT: Duration = Duration::from_secs(60);
/// Developer Disk Image install timeout.
const DDI_TIMEOUT: Duration = Duration::from_secs(480);
/// After a cryptex install, how long to wait for the device to re-enumerate.
const REBUILD_TIMEOUT: Duration = Duration::from_secs(30);
const REBUILD_RETRY: Duration = Duration::from_millis(500);
/// Minimum settle gap after input before launching apps or reading AX state.
const INPUT_GAP: Duration = Duration::from_millis(500);
const AX_INPUT_GAP: Duration = Duration::from_millis(800);
/// Per-verb bound (launch keeps its own 10 s bound).
const VERB_TIMEOUT: Duration = Duration::from_secs(30);
/// Universal HID liveness check bound before reusing open input connections.
const INPUT_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
/// In-place display stream restart bound before falling back to a reconnect.
const REFRESH_TIMEOUT: Duration = Duration::from_secs(8);
/// Bound for a [`StreamStart::Refresh`] start on a new connection (including retry).
const STREAM_START_BUDGET: Duration = Duration::from_secs(10);
/// Maximum duration of a [`StreamStart::Refresh`] [`Session::refresh_stream`]
/// call while a stream is active (in-place restart plus new-connection start).
pub const REFRESH_BUDGET: Duration = REFRESH_TIMEOUT.saturating_add(STREAM_START_BUDGET);
const LAUNCH_TIMEOUT: Duration = Duration::from_secs(10);
/// Above `ax.rs`'s 16 s `READ_BUDGET` and any caller deadline so a stalled AX
/// read returns `DEVICE_TIMEOUT` cleanly before this poisons the session.
const AX_TIMEOUT: Duration = Duration::from_secs(40);
const DEADLINE_RESERVE: Duration = Duration::from_secs(2);
const WAKE_MIN_REMAINING: Duration = Duration::from_secs(4);
const WAKE_ATTEMPT_MIN_REMAINING: Duration = Duration::from_secs(2);
const WAKE_SLEEP: Duration = Duration::from_millis(700);
/// usbmuxd is a local daemon: a list or pair-record call that takes this long is wedged.
pub(crate) const USBMUXD_TIMEOUT: Duration = Duration::from_secs(10);

type Conn = (AdapterHandle, RsdHandshake);

/// Universal HID client paired with its TCP ACK probe.
pub(crate) struct Hid {
    xpc: UniversalHidServiceClient<Box<dyn ReadWrite>>,
    acks: AckProbe,
}

pub(crate) struct Indigo {
    pub(crate) xpc: IndigoHidClient<Box<dyn ReadWrite>>,
    acks: AckProbe,
}

/// An error with a stable machine-readable code (for example `ios_unsupported`,
/// `developer_mode_off`, `assets_unavailable`, `replug_needed`, `no_device`).
#[derive(Debug, Clone, thiserror::Error)]
#[error("{code}: {message}")]
pub struct Error {
    /// Stable error category code.
    pub code: &'static str,
    /// Human-readable error details.
    pub message: String,
}

impl Error {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

/// Result alias using [`Error`].
pub type Result<T> = std::result::Result<T, Error>;

/// A transport/protocol failure with its context.
pub(crate) fn tx(ctx: &str) -> impl FnOnce(idevice::IdeviceError) -> Error + '_ {
    move |e| Error::new("transport", format!("{ctx}: {e:?}"))
}

pub(crate) async fn bounded<T>(
    what: &str,
    limit: Duration,
    f: impl Future<Output = Result<T>>,
) -> Result<T> {
    tokio::time::timeout(limit, f).await.unwrap_or_else(|_| {
        Err(Error::new(
            "timeout",
            format!("{what}: timed out after {} ms", limit.as_millis()),
        ))
    })
}

/// A USB-attached phone as `usbmuxd` lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsbPhone {
    /// Device UDID.
    pub udid: String,
    /// Ephemeral `usbmuxd` device ID.
    pub device_id: u32,
}

/// Transport reported by `usbmuxd` for a discovered iOS device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DeviceConnection {
    /// Connected over USB.
    Usb,
    /// Connected over Wi-Fi / local network via `usbmuxd`.
    Network {
        /// IP address reported by `usbmuxd`.
        address: String,
    },
    /// Unrecognized `usbmuxd` connection type.
    Unknown {
        /// Raw connection type description from `usbmuxd`.
        description: String,
    },
}

impl From<&Connection> for DeviceConnection {
    fn from(value: &Connection) -> Self {
        match value {
            Connection::Usb => Self::Usb,
            Connection::Network(ip) => Self::Network {
                address: ip.to_string(),
            },
            Connection::Unknown(desc) => Self::Unknown {
                description: desc.clone(),
            },
        }
    }
}

impl DeviceConnection {
    /// Short transport label (`"usb"`, `"network"`, or `"unknown"`).
    #[must_use]
    pub fn label(&self) -> &'static str {
        match self {
            Self::Usb => "usb",
            Self::Network { .. } => "network",
            Self::Unknown { .. } => "unknown",
        }
    }
}

/// An iOS device discovered via `usbmuxd` (USB or Wi-Fi / network).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DeviceEntry {
    /// Device UDID.
    pub udid: String,
    /// Ephemeral `usbmuxd` device ID.
    pub device_id: u32,
    /// Transport (`usb`, `network`, or `unknown`).
    pub connection: DeviceConnection,
}

impl DeviceEntry {
    /// Returns `true` when attached over USB.
    #[must_use]
    pub fn is_usb(&self) -> bool {
        matches!(self.connection, DeviceConnection::Usb)
    }

    /// Returns `true` when discovered over Wi-Fi / network `usbmuxd`.
    #[must_use]
    pub fn is_network(&self) -> bool {
        matches!(self.connection, DeviceConnection::Network { .. })
    }
}

/// List all iOS devices visible through `usbmuxd` (both USB and Wi-Fi /
/// network entries).
///
/// For remote Tailscale / RemotePairing tunnels that do not register in
/// `usbmuxd`, pass [`ConnectOptions::network`] to [`connect`].
pub async fn list_devices() -> Result<Vec<DeviceEntry>> {
    Ok(list_raw_devices()
        .await?
        .into_iter()
        .map(|d| DeviceEntry {
            udid: d.udid,
            device_id: d.device_id,
            connection: DeviceConnection::from(&d.connection_type),
        })
        .collect())
}

/// List phones attached over USB (network-attached `usbmuxd` entries are skipped).
pub async fn list_usb_phones() -> Result<Vec<UsbPhone>> {
    Ok(usb_devices()
        .await?
        .into_iter()
        .map(|d| UsbPhone {
            udid: d.udid,
            device_id: d.device_id,
        })
        .collect())
}

pub(crate) async fn usbmuxd() -> Result<UsbmuxdConnection> {
    let addr = UsbmuxdAddr::from_env_var()
        .map_err(|e| Error::new("usbmuxd", format!("USBMUXD_SOCKET_ADDRESS: {e}")))?;
    addr.connect(0)
        .await
        .map_err(|e| Error::new("usbmuxd", format!("connect to usbmuxd ({addr:?}): {e:?}")))
}

pub(crate) async fn list_raw_devices() -> Result<Vec<UsbmuxdDevice>> {
    bounded("usbmuxd list", USBMUXD_TIMEOUT, async {
        let mut m = usbmuxd().await?;
        m.get_devices().await.map_err(tx("usbmuxd list"))
    })
    .await
}

async fn usb_devices() -> Result<Vec<UsbmuxdDevice>> {
    Ok(list_raw_devices()
        .await?
        .into_iter()
        .filter(|d| matches!(d.connection_type, Connection::Usb))
        .collect())
}

/// Physical display geometry reported by lockdown.
#[derive(Debug, Clone)]
pub struct Screen {
    /// Backing scale factor (for example `3.0`).
    pub scale: f64,
    /// Screen width in physical pixels.
    pub width_px: f64,
    /// Screen height in physical pixels.
    pub height_px: f64,
}

/// Device metadata reported by the lockdown session.
#[derive(Debug, Clone)]
pub struct PhoneInfo {
    /// Device UDID.
    pub udid: String,
    /// User-assigned device name.
    pub name: String,
    /// Hardware model identifier (for example `iPhone16,2`).
    pub model: String,
    /// iOS version string (for example `27.2`).
    pub ios_version: String,
    /// Physical screen metrics.
    pub screen: Screen,
}

impl PhoneInfo {
    /// Screen size in points.
    pub fn points(&self) -> (f64, f64) {
        (
            self.screen.width_px / self.screen.scale,
            self.screen.height_px / self.screen.scale,
        )
    }
}

/// Progress callback: `(step, detail)`. Steps: `trust`, `trust_wait_user`,
/// `developer_mode`, `tunnel`, `ddi`, `input`, `display`. Details never carry
/// the pairing record.
pub type Progress = Box<dyn Fn(&str, &str) + Send + Sync>;

/// Callback for each HEVC access unit of the display stream.
pub type AuSink = Box<dyn Fn(AccessUnit) + Send + Sync>;

/// An authenticated CoreDevice tunnel to the phone over Wi-Fi or Tailscale:
/// the CDTunnel byte stream after RemotePairing pair-verify and TLS-PSK, which
/// the caller performs with its own pairing record. The driver runs its
/// userspace TCP stack, RSD, and every service over it just as over USB.
pub struct NetTunnel {
    /// The tunnel's packet stream (the TLS-PSK stream after the CDTunnel handshake).
    pub stream: Box<dyn ReadWrite>,
    /// Client tunnel IP address (`TunnelInfo`).
    pub client_ip: IpAddr,
    /// Device tunnel IP address (`TunnelInfo`).
    pub server_ip: IpAddr,
    /// The phone's RSD port inside the tunnel.
    pub rsd_port: u16,
    /// Resources that must stay open as long as the tunnel (such as the
    /// pair-verify control connection); dropped when the session closes.
    pub keepalive: Box<dyn Any>,
}

/// Opens the [`NetTunnel`]. Called once, on the thread that then runs the
/// session, so the tunnel's sockets live and end with that session.
pub type NetOpener = Box<dyn FnOnce() -> Pin<Box<dyn Future<Output = Result<NetTunnel>>>> + Send>;

/// Options controlling how [`connect`] discovers, pairs, and initializes a device.
pub struct ConnectOptions<S: PairingStore> {
    /// Target device UDID; `None` selects the only visible device (more than one is an error).
    pub udid: Option<String>,
    /// Pairing record backend used for lockdown sessions and pairing.
    pub pairing_store: S,
    /// Where the Cryptex1 DDI comes from when the phone lacks it; `None` fails
    /// that case with `assets_unavailable`.
    pub ddi: Option<DdiSources>,
    /// Optional progress callback `(step, detail)`.
    pub progress: Option<Progress>,
    /// Receives the display stream's HEVC access units. HID requires the
    /// stream live either way; without a sink access units are dropped.
    pub on_access_unit: Option<AuSink>,
    /// Receives the display stream's AAC-ELD audio units (app sound);
    /// without a sink audio units are dropped.
    pub on_audio_unit: Option<AudioSink>,
    /// Reach the phone over a pre-authenticated network tunnel (Wi-Fi or
    /// Tailscale RemotePairing) instead of `usbmuxd`. When `udid` is set, it
    /// must match the phone's RSD `UniqueDeviceID`; `pairing_store` is unused.
    pub network: Option<NetOpener>,
}

impl ConnectOptions<DefaultPairingStore> {
    /// Create default options using [`DefaultPairingStore::from_env`] and
    /// default [`DdiSources`].
    #[must_use]
    pub fn system() -> Self {
        Self {
            udid: None,
            pairing_store: DefaultPairingStore::from_env(),
            ddi: Some(DdiSources::default()),
            progress: None,
            on_access_unit: None,
            on_audio_unit: None,
            network: None,
        }
    }
}

/// Detect lock screen elements in a `/state` payload (flashlight/camera orbs,
/// lock clock, padlock, or passcode prompt). Home screen and apps do not carry them.
fn looks_locked(state: &serde_json::Value) -> bool {
    let Some(tree) = state.get("a11y_tree").and_then(|t| t.as_str()) else {
        return false;
    };
    let root = tree.lines().next().unwrap_or_default();
    if !(root.starts_with("Application, label: ' '") || root == "Application") {
        return false;
    }
    let padlock = tree.lines().any(|l| {
        l.trim_start().starts_with("StaticText,")
            && l.contains("label: 'Locked'")
            && l.split("{{")
                .nth(1)
                .and_then(|r| r.split(['}', ',']).nth(1))
                .and_then(|y| y.trim().parse::<f64>().ok())
                .is_some_and(|y| y < 120.0)
    });
    let clock = tree.lines().any(|l| {
        let Some(label) = l
            .split("label: '")
            .nth(1)
            .and_then(|r| r.split('\'').next())
        else {
            return false;
        };
        let label = label.replace('\u{202f}', " ");
        let is_time = label.split(' ').next().is_some_and(|t| {
            t.split_once(':').is_some_and(|(h, m)| {
                (1..=2).contains(&h.len())
                    && m.len() == 2
                    && h.chars().chain(m.chars()).all(|c| c.is_ascii_digit())
            })
        });
        let rect: Vec<f64> = l
            .split("{{")
            .nth(1)
            .map(|r| {
                r.split(['{', '}', ','])
                    .filter_map(|t| t.trim().parse::<f64>().ok())
                    .collect()
            })
            .unwrap_or_default();
        is_time && rect.len() >= 4 && rect[1] < 300.0 && rect[3] >= 90.0
    });
    clock
        || padlock
        || tree.contains("flashlight-orb-button")
        || tree.contains("camera-orb-button")
        || tree.contains("label: 'Enter Passcode'")
}

/// Detect an active passcode keypad and return the center of its Cancel button.
fn keypad_cancel(state: &serde_json::Value) -> Option<(f64, f64)> {
    let tree = state.get("a11y_tree")?.as_str()?;
    if !(tree.contains("label: 'Enter Passcode'") || tree.contains("label: 'Passcode field'")) {
        return None;
    }
    let line = tree
        .lines()
        .find(|l| l.trim_start().starts_with("Button,") && l.contains("label: 'Cancel'"))?;
    let rect = line.split("{{").nth(1)?.split("}}").next()?;
    let mut n = rect
        .split(['}', '{', ','])
        .filter_map(|t| t.trim().parse::<f64>().ok());
    let (x, y, w, h) = (n.next()?, n.next()?, n.next()?, n.next()?);
    Some((x + w / 2.0, y + h / 2.0))
}

/// Backoff duration after a passcode keypad appears, doubling up to the cap so
/// a passcode-protected phone is never prompted in a loop.
const WAKE_BACKOFF_MIN: Duration = Duration::from_secs(30);
const WAKE_BACKOFF_MAX: Duration = Duration::from_secs(600);
const PASSCODE_MESSAGE: &str = "Unlock your iPhone to resume automation.";

/// Optional timing parameters for [`Session::swipe`]; `None` uses defaults.
/// Passing either catch parameter requests a stop-before-lift hold.
#[derive(Debug, Clone, Copy, Default)]
pub struct SwipeOpts {
    /// Travel duration in milliseconds (clamped to `50..=5000`, default `300`).
    pub duration_ms: Option<f64>,
    /// End-of-travel hold duration in milliseconds before lift (clamped to `0..=2000`).
    pub hold_ms: Option<f64>,
    /// Legacy stop-glide hint; enables a stop-before-lift hold when set.
    pub catch_after_ms: Option<f64>,
    /// Hold duration in milliseconds for stop-before-lift (clamped to `100..=300`, default `150`).
    pub catch_hold_ms: Option<f64>,
}

/// A connected iOS 27+ device session: CoreDevice tunnel open, DDI ready, HID
/// channels open, and display media stream active.
///
/// Every operation is time-bounded. A call that times out may leave its
/// underlying stream mid-message and poisons the session; subsequent calls then
/// return `poisoned`, and the caller should close and reconnect.
pub struct Session {
    /// Device metadata reported by lockdown at connect time.
    pub phone: PhoneInfo,
    conn: Option<Conn>,
    uhid: Option<Hid>,
    indigo: Option<Indigo>,
    stream: Option<stream::Stream>,
    /// Where the display stream's media goes, kept for a restart.
    sinks: stream::Sinks,
    ax: ax::AxReader,
    /// Frontmost app tracker driven by `mobilenotifications`.
    front: FrontReader,
    /// Timestamp of the most recent HID input; shared with [`KeyframeHandle`].
    last_input: Arc<Mutex<Option<Instant>>>,
    /// Current display stream key frame sender (none while restarting), shared with [`KeyframeHandle`].
    keyframes: Arc<Mutex<Option<Arc<stream::Keyframes>>>>,
    /// Set when the last read observed a lock screen that wake could not clear.
    lock_suspected: bool,
    /// Earliest instant for the next wake attempt after a passcode keypad appeared.
    wake_backoff: Option<(Instant, Duration)>,
    /// Timing measurements from the last completed `/state` read.
    last_read: Option<Timing>,
    poisoned: Option<String>,
    /// Keepalive handle from [`NetTunnel::keepalive`]; dropped last.
    _link: Option<Box<dyn Any>>,
}

fn step(o: &Option<Progress>, s: &str, d: &str) {
    if let Some(f) = o {
        f(s, d);
    }
    log::info!("{s}");
    log::debug!("{s}: {d}");
}

/// What the phone's lockdown answers before any pairing: no session, so no
/// Trust prompt. The same read [`connect`] gates on first.
#[derive(Debug, Clone)]
pub struct LockdownProbe {
    /// The UDID as usbmuxd lists it.
    pub udid: String,
    /// `ProductVersion`, e.g. `27.2`.
    pub ios_version: String,
    /// `ProductType`, e.g. `iPhone14,3`.
    pub model: String,
}

/// Read [`LockdownProbe`] from the device `udid` (`None`: the only visible device).
/// Bounded like [`connect`]'s first step.
pub async fn probe(udid: Option<&str>) -> Result<LockdownProbe> {
    let dev = pick(udid).await?;
    bounded("lockdown", STEP_TIMEOUT, read_probe(&dev)).await
}

pub(crate) async fn read_probe(dev: &UsbmuxdDevice) -> Result<LockdownProbe> {
    let mut ld = lockdown(dev).await?;
    let v = ld.get_value(None, None).await.map_err(tx("get_value"))?;
    Ok(LockdownProbe {
        udid: dev.udid.clone(),
        ios_version: plist_str(&v, "ProductVersion"),
        model: plist_str(&v, "ProductType"),
    })
}

/// Is the passcode required right now (the phone is locked)? Lockdown's
/// `PasswordProtected`, read in a session opened with the record
/// [`DefaultPairingStore`] holds: never pairs, so never a Trust prompt.
/// `Ok(None)` when no record is stored or the phone gives no boolean.
pub async fn passcode_protected(udid: &str) -> Result<Option<bool>> {
    let dev = pick(Some(udid)).await?;
    let Some(bytes) = DefaultPairingStore::from_env().get(&dev.udid).await? else {
        return Ok(None);
    };
    let pf = PairingFile::from_bytes(&bytes)
        .map_err(|_| Error::new("pairing", "the stored pairing record did not parse"))?;
    bounded(
        "lockdown",
        STEP_TIMEOUT,
        quiet(async {
            let mut ld = lockdown(&dev).await?;
            ld.start_session(&pf).await.map_err(tx("start_session"))?;
            let v = ld
                .get_value(Some("PasswordProtected"), None)
                .await
                .map_err(tx("get_value PasswordProtected"))?;
            Ok(v.as_boolean())
        }),
    )
    .await
}

/// What a paired iPhone reports in a lockdown session opened with the record
/// held by [`DefaultPairingStore`].
#[derive(Debug, Clone)]
pub struct TrustedRead {
    /// `DeviceName` (for example `My iPhone`); empty when not provided.
    pub name: String,
    /// `DeveloperModeStatus`; `None` when the device gives no boolean.
    pub developer_mode: Option<bool>,
}

/// Pair this computer with the phone `udid` unless the phone accepts the
/// record [`DefaultPairingStore`] holds, and store the new record there.
/// Pairing shows "Trust This Computer?" on the phone; `wait_user` is called
/// just before it. Fails `trust` when the phone does not answer within the
/// step bound.
pub async fn trust(udid: &str, wait_user: impl Fn(&str)) -> Result<()> {
    let dev = pick(Some(udid)).await?;
    pairing::pair(&dev, &DefaultPairingStore::from_env(), wait_user)
        .await
        .map(|_| ())
}

/// [`TrustedRead`] of the phone `udid`, for setup without Xcode. Never
/// pairs, so never triggers a Trust prompt: returns `Ok(None)` when this
/// computer is not trusted yet (no stored record, or the phone rejects it).
pub async fn trusted_read(udid: &str) -> Result<Option<TrustedRead>> {
    let dev = pick(Some(udid)).await?;
    trusted_read_device(&dev, &DefaultPairingStore::from_env()).await
}

pub(crate) async fn trusted_read_device<S: PairingStore>(
    dev: &UsbmuxdDevice,
    store: &S,
) -> Result<Option<TrustedRead>> {
    let Some(bytes) = store.get(&dev.udid).await? else {
        return Ok(None);
    };
    let Ok(pf) = PairingFile::from_bytes(&bytes) else {
        return Ok(None);
    };
    bounded(
        "lockdown",
        STEP_TIMEOUT,
        quiet(async {
            let mut ld = lockdown(dev).await?;
            match ld.start_session(&pf).await {
                Ok(_) => {}
                Err(idevice::IdeviceError::InvalidHostID) => return Ok(None),
                Err(e) => return Err(tx("start_session")(e)),
            }
            let name = ld
                .get_value(Some("DeviceName"), None)
                .await
                .ok()
                .and_then(|v| v.as_string().map(str::to_string))
                .unwrap_or_default();
            let developer_mode = ld
                .get_value(
                    Some("DeveloperModeStatus"),
                    Some("com.apple.security.mac.amfi"),
                )
                .await
                .ok()
                .and_then(|v| v.as_boolean());
            Ok(Some(TrustedRead {
                name,
                developer_mode,
            }))
        }),
    )
    .await
}

/// A Developer Mode request to the phone's AMFI lockdown service
/// (`com.apple.amfi.lockdown`), any iOS 16+ phone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeveloperModeAction {
    /// Action 0: show the Developer Mode switch in Settings › Privacy &
    /// Security. iOS hides it until a developer tool asks.
    Reveal,
    /// Action 1: turn Developer Mode on; the phone restarts. iOS refuses it on
    /// a phone with a passcode (code `passcode_set`): its owner turns it on.
    Enable,
    /// Action 2: confirm the prompt the phone shows after that restart.
    Accept,
}

/// Send `action` to the USB phone `udid` over a session opened with the
/// record [`DefaultPairingStore`] holds. Never pairs, so never a Trust
/// prompt: `untrusted` when this computer has no record for the phone.
pub async fn developer_mode(udid: &str, action: DeveloperModeAction) -> Result<()> {
    use idevice::services::amfi::AmfiClient;
    let dev = pick(Some(udid)).await?;
    let Some(bytes) = DefaultPairingStore::from_env().get(&dev.udid).await? else {
        return Err(Error::new("untrusted", "this computer is not trusted yet"));
    };
    let pf = PairingFile::from_bytes(&bytes)
        .map_err(|_| Error::new("pairing", "the stored pairing record did not parse"))?;
    bounded(
        "developer_mode",
        STEP_TIMEOUT,
        quiet(async {
            let provider = pairing::PairedProvider::new(provider(&dev), pf);
            let mut amfi = AmfiClient::connect(&provider)
                .await
                .map_err(tx("amfi connect"))?;
            let sent = match action {
                DeveloperModeAction::Reveal => amfi.reveal_developer_mode_option_in_ui().await,
                DeveloperModeAction::Enable => amfi.enable_developer_mode().await,
                DeveloperModeAction::Accept => amfi.accept_developer_mode().await,
            };
            sent.map_err(|e| {
                let text = format!("{e:?}");
                if text.to_ascii_lowercase().contains("passcode") {
                    Error::new("passcode_set", "the iPhone has a passcode set")
                } else {
                    Error::new("transport", format!("amfi {action:?}: {text}"))
                }
            })
        }),
    )
    .await
}

/// Connect the phone: pair (stored record, else the Trust prompt), check
/// iOS 27+ and Developer Mode, open the tunnel, ensure the DDI (install and
/// rebuild the transport if needed), open HID and start the display stream.
/// With [`ConnectOptions::network`], the tunnel comes from it instead and
/// the USB steps (usbmuxd, lockdown pairing) are skipped.
pub async fn connect<S: PairingStore>(mut opts: ConnectOptions<S>) -> Result<Session> {
    if let Some(open) = opts.network.take() {
        return connect_network(open, opts).await;
    }
    let p = &opts.progress;
    let dev = pick(opts.udid.as_deref()).await?;
    let udid = dev.udid.clone();

    let ios = bounded("lockdown", STEP_TIMEOUT, read_probe(&dev))
        .await?
        .ios_version;
    if ios_major(&ios) < 27 {
        return Err(Error::new(
            "ios_unsupported",
            format!("iOS {ios} is not supported (iOS 27 or later)"),
        ));
    }
    let pairing =
        pairing::pair(&dev, &opts.pairing_store, |d| step(p, "trust_wait_user", d)).await?;
    step(p, "trust", "paired");

    let phone = bounded(
        "developer_mode",
        STEP_TIMEOUT,
        quiet(session_info(&dev, &pairing)),
    )
    .await?;
    step(
        p,
        "developer_mode",
        &format!("{} {} iOS {}", phone.name, phone.model, phone.ios_version),
    );

    let conn = bounded("tunnel", STEP_TIMEOUT, quiet(tunnel(&dev, &pairing))).await?;
    step(p, "tunnel", &format!("{} services", conn.1.services.len()));
    finish(conn, phone, opts, Some((udid, pairing)), None).await
}

/// [`connect`] over [`ConnectOptions::network`]: the tunnel, then RSD, the
/// phone's identity, iOS and Developer Mode from the trusted RSD lockdown
/// (no pairing: the tunnel is authenticated), then [`finish`].
async fn connect_network<S: PairingStore>(
    open: NetOpener,
    opts: ConnectOptions<S>,
) -> Result<Session> {
    let p = &opts.progress;
    let net = bounded("tunnel", STEP_TIMEOUT, open()).await?;
    let NetTunnel {
        stream,
        client_ip,
        server_ip,
        rsd_port,
        keepalive,
    } = net;
    let adapter = idevice::tcp::adapter::Adapter::new(Box::new(stream), client_ip, server_ip);
    let mut conn = bounded("tunnel", STEP_TIMEOUT, rsd(adapter, rsd_port)).await?;
    if let Some(want) = opts.udid.as_deref() {
        match conn
            .1
            .properties
            .get("UniqueDeviceID")
            .and_then(|v| v.as_string())
        {
            Some(got) if same_udid(got, want) => {}
            Some(got) => {
                return Err(Error::new(
                    "no_device",
                    format!("the tunnel reached iPhone {got}, not {want}"),
                ));
            }
            None => log::warn!("RSD gave no UniqueDeviceID; identity rests on pair-verify"),
        }
    }
    step(
        p,
        "tunnel",
        &format!("network, {} services", conn.1.services.len()),
    );

    let phone = bounded("developer_mode", STEP_TIMEOUT, async {
        let (tcp, hs) = &mut conn;
        let mut ld = LockdownClient::connect_rsd(tcp, hs)
            .await
            .map_err(tx("lockdown over RSD"))?;
        lockdown_info(&mut ld).await
    })
    .await?;
    if ios_major(&phone.ios_version) < 27 {
        return Err(Error::new(
            "ios_unsupported",
            format!(
                "iOS {} is not supported (iOS 27 or later)",
                phone.ios_version
            ),
        ));
    }
    step(
        p,
        "developer_mode",
        &format!("{} {} iOS {}", phone.name, phone.model, phone.ios_version),
    );
    finish(conn, phone, opts, None, Some(keepalive)).await
}

pub(crate) fn ios_major(version: &str) -> u32 {
    version
        .split('.')
        .next()
        .and_then(|m| m.parse::<u32>().ok())
        .unwrap_or(0)
}

/// The transport-independent rest of a connect: ensure the DDI, open HID and
/// start the display stream. `usb` (UDID and stored record) lets a cryptex
/// install rebuild the USB transport; over the network an install ends the
/// connect with `reconnect_needed`, and the next connect finds the DDI.
async fn finish<S: PairingStore>(
    mut conn: Conn,
    phone: PhoneInfo,
    opts: ConnectOptions<S>,
    usb: Option<(String, PairingFile)>,
    link: Option<Box<dyn Any>>,
) -> Result<Session> {
    let p = &opts.progress;
    let detail = match bounded(
        "ddi",
        DDI_TIMEOUT,
        ddi::ensure(&mut conn, opts.ddi.as_ref(), true),
    )
    .await?
    {
        (d, false) => d,
        (installed, true) => {
            let Some((udid, pairing)) = usb else {
                return Err(Error::new(
                    "reconnect_needed",
                    format!("{installed}; connect again over the network to use it"),
                ));
            };
            drop(conn);
            let (c, v) = rebuild(&udid, &pairing).await?;
            conn = c;
            format!("{installed}; transport rebuilt; {v}")
        }
    };
    step(p, "ddi", &detail);

    let (uhid, indigo, surfaces) = bounded("input", STEP_TIMEOUT, open_input(&mut conn)).await?;
    step(p, "input", &format!("{surfaces} surfaces"));

    let sinks = stream::Sinks {
        video: opts.on_access_unit.map(Arc::new),
        audio: opts.on_audio_unit.map(Arc::new),
    };
    let st = bounded(
        "display",
        STEP_TIMEOUT,
        stream::start(&mut conn, sinks.clone()),
    )
    .await?;
    step(p, "display", "startMediaStream audio+video OK");

    let keyframes = Arc::new(Mutex::new(Some(st.keyframes())));
    let front = FrontReader::new(&conn.0, &conn.1);
    front.start();
    Ok(Session {
        phone,
        conn: Some(conn),
        uhid: Some(uhid),
        indigo: Some(indigo),
        stream: Some(st),
        sinks,
        ax: ax::AxReader::default(),
        front,
        last_input: Arc::new(Mutex::new(None)),
        keyframes,
        lock_suspected: false,
        wake_backoff: None,
        last_read: None,
        poisoned: None,
        _link: link,
    })
}

async fn open_uhid(conn: &mut Conn) -> Result<(Hid, usize)> {
    let (tcp, hs) = conn;
    let name = UniversalHidServiceClient::<Box<dyn ReadWrite>>::rsd_service_name();
    let port = hs
        .services
        .get(name.as_ref())
        .ok_or(idevice::IdeviceError::ServiceNotFound)
        .map_err(tx("universalhid connect"))?
        .port;
    let stream = tcp
        .connect(port)
        .await
        .map_err(idevice::IdeviceError::from)
        .map_err(tx("universalhid connect"))?;
    let acks = stream.ack_probe();
    let xpc = UniversalHidServiceClient::from_stream(Box::new(stream))
        .await
        .map_err(tx("universalhid connect"))?;
    let mut u = Hid { xpc, acks };
    let s = u
        .xpc
        .list_connected_services()
        .await
        .map_err(tx("list_connected_services"))?;
    Ok((u, s.len()))
}

async fn open_indigo(conn: &mut Conn) -> Result<Indigo> {
    let (tcp, hs) = conn;
    let name = IndigoHidClient::<Box<dyn ReadWrite>>::rsd_service_name();
    let port = hs
        .services
        .get(name.as_ref())
        .ok_or(idevice::IdeviceError::ServiceNotFound)
        .map_err(tx("indigo connect"))?
        .port;
    let stream = tcp
        .connect(port)
        .await
        .map_err(idevice::IdeviceError::from)
        .map_err(tx("indigo connect"))?;
    let acks = stream.ack_probe();
    let xpc = IndigoHidClient::from_stream(Box::new(stream))
        .await
        .map_err(tx("indigo connect"))?;
    Ok(Indigo { xpc, acks })
}

/// The HID clients (universal HID and Indigo) over the tunnel, and how many
/// HID surfaces the phone lists.
async fn open_input(conn: &mut Conn) -> Result<(Hid, Indigo, usize)> {
    let (u, surfaces) = open_uhid(conn).await?;
    let i = open_indigo(conn).await?;
    Ok((u, i, surfaces))
}

async fn probe_uhid(u: &mut Hid) -> Result<()> {
    bounded("input check", INPUT_CHECK_TIMEOUT, async {
        u.xpc
            .list_connected_services()
            .await
            .map(drop)
            .map_err(tx("input check"))
    })
    .await
}

async fn pick(udid: Option<&str>) -> Result<UsbmuxdDevice> {
    let all = list_raw_devices().await?;
    let mut deduped: Vec<UsbmuxdDevice> = Vec::new();
    for dev in all {
        if let Some(existing) = deduped.iter_mut().find(|d| same_udid(&d.udid, &dev.udid)) {
            if matches!(dev.connection_type, Connection::Usb)
                && !matches!(existing.connection_type, Connection::Usb)
            {
                *existing = dev;
            }
        } else {
            deduped.push(dev);
        }
    }
    match udid {
        Some(u) => deduped
            .into_iter()
            .find(|d| same_udid(&d.udid, u))
            .ok_or_else(|| {
                Error::new(
                    "no_device",
                    format!("no iPhone with UDID {u} found via usbmuxd"),
                )
            }),
        None => match deduped.len() {
            0 => Err(Error::new(
                "no_device",
                "no iPhone found via usbmuxd (USB or Wi-Fi); for a Tailscale/RemotePairing tunnel pass ConnectOptions::network",
            )),
            1 => Ok(deduped.remove(0)),
            n => Err(Error::new(
                "no_device",
                format!("{n} iPhones visible via usbmuxd; pass a UDID"),
            )),
        },
    }
}

/// One phone's UDID however it is written (`00008110-001A…` or `00008110001a…`).
pub fn same_udid(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.chars()
            .filter(|c| *c != '-')
            .map(|c| c.to_ascii_uppercase())
            .collect::<String>()
    };
    norm(a) == norm(b)
}

pub(crate) fn provider(dev: &UsbmuxdDevice) -> idevice::provider::UsbmuxdProvider {
    let addr = UsbmuxdAddr::from_env_var().unwrap_or_default();
    dev.to_provider(addr, LABEL)
}

pub(crate) async fn lockdown(dev: &UsbmuxdDevice) -> Result<LockdownClient> {
    use idevice::provider::IdeviceProvider;
    let i: Idevice = provider(dev)
        .connect(LockdownClient::LOCKDOWND_PORT)
        .await
        .map_err(tx("connect lockdown 62078"))?;
    Ok(LockdownClient::new(i))
}

pub(crate) fn plist_str(v: &plist::Value, key: &str) -> String {
    v.as_dictionary()
        .and_then(|d| d.get(key))
        .map(|x| match x {
            plist::Value::String(s) => s.clone(),
            plist::Value::Boolean(b) => b.to_string(),
            plist::Value::Integer(i) => i.to_string(),
            other => format!("{other:?}"),
        })
        .unwrap_or_default()
}

/// Lockdown session: identity, Developer Mode, and screen size.
async fn session_info(dev: &UsbmuxdDevice, pf: &PairingFile) -> Result<PhoneInfo> {
    let mut ld = lockdown(dev).await?;
    ld.start_session(pf).await.map_err(tx("start_session"))?;
    lockdown_info(&mut ld).await
}

/// Identity, Developer Mode and screen size from a lockdown that answers
/// session values: a USB session, or the trusted lockdown over RSD.
async fn lockdown_info(ld: &mut LockdownClient) -> Result<PhoneInfo> {
    let v = ld.get_value(None, None).await.map_err(tx("get_value"))?;
    let itunes = ld
        .get_value(None, Some("com.apple.mobile.iTunes"))
        .await
        .ok();
    let num = |k: &str| {
        itunes
            .as_ref()
            .and_then(|d| d.as_dictionary())
            .and_then(|d| d.get(k))
            .and_then(|x| {
                x.as_real()
                    .or_else(|| x.as_unsigned_integer().map(|u| u as f64))
            })
    };
    let dev_mode = ld
        .get_value(
            Some("DeveloperModeStatus"),
            Some("com.apple.security.mac.amfi"),
        )
        .await
        .ok()
        .and_then(|v| v.as_boolean());
    if dev_mode == Some(false) {
        return Err(Error::new(
            "developer_mode_off",
            "Developer Mode is off on this iPhone",
        ));
    }
    let (Some(scale), Some(w), Some(h)) = (
        num("ScreenScaleFactor"),
        num("ScreenWidth"),
        num("ScreenHeight"),
    ) else {
        return Err(Error::new(
            "internal",
            "The iPhone did not report its screen size",
        ));
    };
    Ok(PhoneInfo {
        udid: plist_str(&v, "UniqueDeviceID"),
        name: plist_str(&v, "DeviceName"),
        model: plist_str(&v, "ProductType"),
        ios_version: plist_str(&v, "ProductVersion"),
        screen: Screen {
            scale,
            width_px: w,
            height_px: h,
        },
    })
}

/// CoreDeviceProxy tunnel, userspace TCP, and RSD handshake.
pub(crate) async fn tunnel(dev: &UsbmuxdDevice, pf: &PairingFile) -> Result<Conn> {
    let provider = pairing::PairedProvider::new(provider(dev), pf.clone());
    let proxy = CoreDeviceProxy::connect(&provider)
        .await
        .map_err(tx("CoreDeviceProxy::connect"))?;
    let port = proxy.tunnel_info().server_rsd_port;
    let adapter = proxy
        .create_software_tunnel()
        .map_err(tx("create_software_tunnel"))?;
    rsd(adapter, port).await
}

/// The userspace TCP stack over a tunnel, and the RSD handshake on `port`.
async fn rsd(mut adapter: idevice::tcp::adapter::Adapter, port: u16) -> Result<Conn> {
    adapter.set_send_window(256 * 1024);
    adapter.set_mss(1400);
    let mut tcp = adapter.to_async_handle();
    let s = tcp
        .connect(port)
        .await
        .map_err(|e| Error::new("transport", format!("tcp connect [server]:{port}: {e}")))?;
    let stream: Box<dyn ReadWrite> = Box::new(s);
    let hs = RsdHandshake::new(stream)
        .await
        .map_err(tx("RsdHandshake"))?;
    Ok((tcp, hs))
}

/// After a cryptex install: wait for the phone to come back (it may
/// re-enumerate with a new usbmuxd id), re-open the tunnel with the stored
/// record and verify the DDI services. `replug_needed` on a timeout.
async fn rebuild(udid: &str, pf: &PairingFile) -> Result<(Conn, String)> {
    let t0 = Instant::now();
    let mut last = "the iPhone did not come back".to_string();
    while t0.elapsed() < REBUILD_TIMEOUT {
        tokio::time::sleep(REBUILD_RETRY).await;
        let Ok(devs) = usb_devices().await else {
            continue;
        };
        let Some(dev) = devs.into_iter().find(|d| d.udid == udid) else {
            continue;
        };
        let attempt = async {
            let mut c = quiet(async {
                let mut ld = lockdown(&dev).await?;
                ld.start_session(pf).await.map_err(tx("start_session"))?;
                tunnel(&dev, pf).await
            })
            .await?;
            let (v, _) = ddi::ensure(&mut c, None, false).await?;
            Ok::<_, Error>((c, v))
        };
        match tokio::time::timeout(STEP_TIMEOUT, attempt).await {
            Ok(Ok(r)) => return Ok(r),
            Ok(Err(e)) => last = e.to_string(),
            Err(_) => last = "rebuild attempt timed out".into(),
        }
    }
    Err(Error::new(
        "replug_needed",
        format!(
            "the DDI is installed but the iPhone did not come back with its services ({last}); unplug it, plug it back in and connect again"
        ),
    ))
}

fn check_bundle_id(bundle_id: &str) -> Result<()> {
    let ok = !bundle_id.is_empty()
        && bundle_id.len() <= 255
        && bundle_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    if ok {
        Ok(())
    } else {
        Err(Error::new(
            "bad_request",
            format!("bad bundle id {bundle_id:?}"),
        ))
    }
}

/// Reject malformed bundle IDs and the system and driver bundles that cannot be killed.
pub fn check_kill_bundle_id(bundle_id: &str) -> Result<()> {
    const KILLABLE_APPLE: [&str; 18] = [
        "com.apple.Bridge",
        "com.apple.DocumentsApp",
        "com.apple.Fitness",
        "com.apple.Health",
        "com.apple.Maps",
        "com.apple.MobileAddressBook",
        "com.apple.MobileSMS",
        "com.apple.Passbook",
        "com.apple.Passwords",
        "com.apple.Preferences",
        "com.apple.PreviewShell",
        "com.apple.mobilecal",
        "com.apple.mobilesafari",
        "com.apple.mobileslideshow",
        "com.apple.news",
        "com.apple.reminders",
        "com.apple.shortcuts",
        "com.apple.webapp",
    ];
    check_bundle_id(bundle_id)?;
    if bundle_id.starts_with("ai.lusor.driver")
        || (bundle_id.starts_with("com.apple.") && !KILLABLE_APPLE.contains(&bundle_id))
    {
        return Err(Error::new(
            "denied_by_policy",
            format!("kill of protected bundle '{bundle_id}'"),
        ));
    }
    Ok(())
}

/// Stop an app on an already paired USB phone without opening a display session.
/// The developer services must already be available. `None` means the app was not running.
pub async fn kill_usb_app(udid: Option<&str>, bundle_id: &str) -> Result<Option<u32>> {
    check_kill_bundle_id(bundle_id)?;
    let dev = pick(udid).await?;
    let bytes = DefaultPairingStore::from_env()
        .get(&dev.udid)
        .await?
        .ok_or_else(|| Error::new("pairing", "no stored pairing record for the iPhone"))?;
    let pairing = PairingFile::from_bytes(&bytes)
        .map_err(|_| Error::new("pairing", "the stored pairing record did not parse"))?;
    let mut conn = bounded("tunnel", STEP_TIMEOUT, quiet(tunnel(&dev, &pairing))).await?;
    bounded(
        "kill",
        LAUNCH_TIMEOUT,
        kill_running_app(&mut conn, bundle_id),
    )
    .await
}

async fn process_control(
    tcp: &mut AdapterHandle,
    hs: &mut RsdHandshake,
    method: &str,
    args: Vec<idevice::dvt::message::AuxValue>,
) -> Result<Option<plist::Value>> {
    use idevice::dvt::remote_server::RemoteServerClient;

    let mut dtx = RemoteServerClient::<Box<dyn ReadWrite>>::connect_rsd(tcp, hs)
        .await
        .map_err(tx("instruments connect"))?;
    let mut ch = dtx
        .make_channel("com.apple.instruments.server.services.processcontrol")
        .await
        .map_err(tx("processcontrol channel"))?;
    ch.call_method(Some(method), Some(args), true)
        .await
        .map_err(tx(method))?;
    let reply = loop {
        tokio::select! {
            m = ch.read_message() => break m.map_err(tx(method))?,
            _ = tokio::time::sleep(Duration::from_millis(50)) => {}
        }
    };
    Ok(reply.data)
}

/// Use instruments `processcontrol` rather than CoreDevice AppService (see
/// [`launch`]). `killPid:` expects an archived `NSNumber`.
async fn kill_running_app((tcp, hs): &mut Conn, bundle_id: &str) -> Result<Option<u32>> {
    use idevice::dvt::message::AuxValue;

    let Some(pid) = running_pid(tcp, hs, bundle_id).await? else {
        return Ok(None);
    };
    process_control(
        tcp,
        hs,
        "killPid:",
        vec![AuxValue::archived_value(plist::Value::Integer(
            pid.get().into(),
        ))],
    )
    .await?;
    Ok(Some(pid.get()))
}

async fn running_pid(
    tcp: &mut AdapterHandle,
    hs: &mut RsdHandshake,
    bundle_id: &str,
) -> Result<Option<NonZeroU32>> {
    use idevice::dvt::message::AuxValue;

    let reply = process_control(
        tcp,
        hs,
        "processIdentifierForBundleIdentifier:",
        vec![AuxValue::archived_value(plist::Value::String(
            bundle_id.to_string(),
        ))],
    )
    .await?;
    parse_running_pid(reply.as_ref())
}

/// Launch via instruments `processcontrol` rather than CoreDevice AppService:
/// an unanswered AppService request can wedge `dtappserviced` until reboot.
async fn launch((tcp, hs): &mut Conn, bundle_id: &str) -> Result<u32> {
    use idevice::dvt::message::AuxValue;

    let reply = process_control(
        tcp,
        hs,
        "launchSuspendedProcessWithDevicePath:bundleIdentifier:environment:arguments:options:",
        vec![
            AuxValue::archived_value(""),
            AuxValue::archived_value(bundle_id),
            AuxValue::archived_value(plist::Dictionary::new()),
            AuxValue::archived_value(plist::Value::Array(Vec::new())),
            AuxValue::archived_value(plist::Dictionary::from_iter([
                (
                    "StartSuspendedKey".to_string(),
                    plist::Value::Boolean(false),
                ),
                ("KillExisting".to_string(), plist::Value::Boolean(false)),
            ])),
        ],
    )
    .await?;
    parse_launched_pid(bundle_id, reply.as_ref())
}

fn parse_launched_pid(bundle_id: &str, reply: Option<&plist::Value>) -> Result<u32> {
    match reply
        .and_then(plist::Value::as_unsigned_integer)
        .and_then(|pid| u32::try_from(pid).ok())
    {
        Some(pid) if pid > 0 => Ok(pid),
        _ => Err(Error::new(
            "launch_failed",
            match reply.and_then(plist::Value::as_dictionary) {
                Some(e) if e.contains_key("NSCode") => {
                    format!("the phone refused to launch {bundle_id}; is it installed?")
                }
                _ => format!("{bundle_id} did not launch: {reply:?}"),
            },
        )),
    }
}

fn parse_running_pid(reply: Option<&plist::Value>) -> Result<Option<NonZeroU32>> {
    match reply
        .and_then(plist::Value::as_signed_integer)
        .and_then(|pid| i32::try_from(pid).ok())
    {
        Some(0) => Ok(None),
        Some(pid) if pid > 0 => Ok(NonZeroU32::new(pid.cast_unsigned())),
        _ => Err(Error::new(
            "protocol",
            format!("processIdentifierForBundleIdentifier answered {reply:?}"),
        )),
    }
}

/// Probe existing HID connections when resuming a stream; keep them if
/// universal HID answers, and replace both only if the probe fails.
/// Returns `Ok(true)` when connections were reopened.
async fn resume_input<H, I>(
    uhid: &mut Option<H>,
    indigo: &mut Option<I>,
    probe: impl AsyncFnOnce(&mut H) -> Result<()>,
    open: impl AsyncFnOnce() -> Result<(H, I)>,
) -> Result<bool> {
    if let Some(u) = uhid.as_mut()
        && probe(u).await.is_ok()
    {
        return Ok(false);
    }
    // INVARIANT: drop old HID connections before dialing new ones so TCP FIN
    // on the old connection cannot land after dtuhidd accepts the new one.
    *uhid = None;
    *indigo = None;
    let (u, i) = open().await?;
    *uhid = Some(u);
    *indigo = Some(i);
    Ok(true)
}

/// Run `f` on the resource in `slot`, bounded by `limit`. On a timeout the
/// resource is dropped (it may be mid-message) and the session is poisoned.
async fn guarded<R, T>(
    slot: &mut Option<R>,
    poisoned: &mut Option<String>,
    what: &str,
    limit: Duration,
    f: impl AsyncFnOnce(&mut R) -> Result<T>,
) -> Result<T> {
    if let Some(p) = poisoned {
        return Err(Error::new("poisoned", p.clone()));
    }
    let mut r = slot
        .take()
        .ok_or_else(|| Error::new("closed", format!("{what}: session closed")))?;
    match tokio::time::timeout(limit, f(&mut r)).await {
        Ok(out) => {
            *slot = Some(r);
            out
        }
        Err(_) => {
            let m = format!(
                "{what} timed out after {} ms; close the session and connect again",
                limit.as_millis()
            );
            *poisoned = Some(m.clone());
            Err(Error::new("timeout", m))
        }
    }
}

/// Timeout policy for starting the display stream on a new connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamStart {
    /// Bounded to [`STREAM_START_BUDGET`] with one retry if the first attempt
    /// fails in the first half of the budget (used by [`Session::refresh_stream`]).
    Refresh,
    /// Bounded to the standard verb timeout, single attempt.
    Restart,
}

/// Outcome of [`Session::restart_stream`].
#[derive(Clone, Copy, Debug)]
pub struct StreamRestart {
    /// Whether the HID input connections were reopened before starting the stream.
    pub input_reopened: bool,
    /// Elapsed time to start the display stream (including any retry).
    pub start: Duration,
}

/// Start a display stream under [`guarded`] according to `how`.
async fn start_display<R, T>(
    slot: &mut Option<R>,
    poisoned: &mut Option<String>,
    how: StreamStart,
    mut start: impl AsyncFnMut(&mut R) -> Result<T>,
) -> Result<T> {
    let what = "display restart";
    let budget = match how {
        StreamStart::Refresh => STREAM_START_BUDGET,
        StreamStart::Restart => VERB_TIMEOUT,
    };
    guarded(slot, poisoned, what, budget, async |r| {
        let began = tokio::time::Instant::now();
        match start(r).await {
            Err(e) if how == StreamStart::Refresh && began.elapsed() < budget / 2 => {
                log::warn!(
                    "{what} failed after {} ms ({e}); trying once more",
                    began.elapsed().as_millis()
                );
                start(r).await
            }
            out => out,
        }
    })
    .await
}

fn soft_deadline(deadline: Option<Instant>) -> Option<Instant> {
    deadline.map(|at| at.checked_sub(DEADLINE_RESERVE).unwrap_or(at))
}

fn has_remaining(deadline: Option<Instant>, min: Duration) -> bool {
    deadline.is_none_or(|at| at.saturating_duration_since(Instant::now()) >= min)
}

/// Wait out `gap` after the last input, returning how long was waited (`0`
/// when no recent input occurred).
async fn settle_after(last_input: &Mutex<Option<Instant>>, gap: Duration) -> Duration {
    let last = *last_input.lock().unwrap_or_else(|p| p.into_inner());
    let Some(t) = last else {
        return Duration::ZERO;
    };
    let since = t.elapsed();
    if since >= gap {
        return Duration::ZERO;
    }
    let wait = gap - since;
    tokio::time::sleep(wait).await;
    wait
}

/// Out-of-band handle for requesting a display stream key frame beside the
/// serial [`Session`] queue, waiting out the post-input settle gap first.
///
/// The default handle belongs to no session and returns `true` after the gap.
#[derive(Clone, Default)]
pub struct KeyframeHandle {
    last_input: Arc<Mutex<Option<Instant>>>,
    keyframes: Arc<Mutex<Option<Arc<stream::Keyframes>>>>,
}

impl KeyframeHandle {
    /// Wait out the post-input gap, invoke `before` right before sending, and
    /// request one key frame (RTCP FIR). Returns `false` only if a live stream
    /// fails to send the request within 2 s.
    pub async fn request(&self, before: impl FnOnce()) -> bool {
        settle_after(&self.last_input, INPUT_GAP).await;
        before();
        let current = self
            .keyframes
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        match current {
            Some(keyframes) if keyframes.started() => keyframes.request().await,
            _ => true,
        }
    }
}

/// Out-of-band reader for whether the device is passcode-locked over a
/// session's tunnel without blocking the serial [`Session`] queue.
#[derive(Clone)]
pub struct LockReader {
    tcp: AdapterHandle,
    hs: RsdHandshake,
}

impl LockReader {
    /// Lockdown's `PasswordProtected` (no lockdown session, so never a
    /// prompt), bounded to 5 s.
    pub async fn passcode_locked(&self) -> Result<bool> {
        let (mut tcp, mut hs) = (self.tcp.clone(), self.hs.clone());
        bounded("lock state", Duration::from_secs(5), async move {
            let mut ld = LockdownClient::connect_rsd(&mut tcp, &mut hs)
                .await
                .map_err(tx("lockdown connect"))?;
            let v = ld
                .get_value(Some("PasswordProtected"), None)
                .await
                .map_err(tx("get_value PasswordProtected"))?;
            v.as_boolean().ok_or_else(|| {
                Error::new(
                    "protocol",
                    format!("PasswordProtected is not a boolean: {v:?}"),
                )
            })
        })
        .await
    }
}

/// Opens a lockdown-style RSD service (`*.shim.remote`) over a session's
/// tunnel independently of the serial [`Session`] queue.
#[derive(Clone)]
pub struct ServiceOpener {
    tcp: AdapterHandle,
    port: u16,
}

impl ServiceOpener {
    /// Connect and check in (`RSDCheckin`); the stream then speaks the
    /// service's length-prefixed plists.
    pub async fn open(&self) -> Result<Box<dyn ReadWrite>> {
        let mut tcp = self.tcp.clone();
        let stream = tcp
            .connect(self.port)
            .await
            .map_err(idevice::IdeviceError::from)
            .map_err(tx("service connect"))?;
        let mut device = idevice::Idevice::new(Box::new(stream), LABEL);
        device.rsd_checkin().await.map_err(tx("RSDCheckin"))?;
        device
            .get_socket()
            .ok_or_else(|| Error::new("protocol", "no socket after check-in"))
    }
}

#[derive(Clone, Copy)]
enum InputKind {
    Uhid,
    Indigo,
}

impl Session {
    /// Convert logical points (top-left origin) into 0..=65535 HID coordinates.
    fn to_hid(&self, x: f64, y: f64) -> (u16, u16) {
        let (w, h) = self.phone.points();
        let c = |v: f64| v.round().clamp(0.0, 65535.0) as u16;
        (c(x / w * 65535.0), c(y / h * 65535.0))
    }

    async fn settle(&self, gap: Duration) -> Duration {
        settle_after(&self.last_input, gap).await
    }

    fn note_input(&self) {
        *self.last_input.lock().unwrap_or_else(|p| p.into_inner()) = Some(Instant::now());
    }

    async fn hid<T>(
        &mut self,
        what: &str,
        f: impl AsyncFnOnce(&mut Hid) -> Result<T>,
    ) -> Result<T> {
        self.input_ready().await?;
        let uhid_closed = match &self.uhid {
            Some(u) => u.acks.counts().await.is_none(),
            None => true,
        };
        if uhid_closed {
            self.reopen_uhid().await?;
        }
        self.note_input();
        let out = guarded(&mut self.uhid, &mut self.poisoned, what, VERB_TIMEOUT, f).await;
        self.note_input();
        self.after_input(InputKind::Uhid, out).await
    }

    async fn indigo<T>(
        &mut self,
        what: &str,
        limit: Duration,
        f: impl AsyncFnOnce(&mut Indigo) -> Result<T>,
    ) -> Result<T> {
        self.input_ready().await?;
        let indigo_closed = match &self.indigo {
            Some(i) => i.acks.counts().await.is_none(),
            None => true,
        };
        if indigo_closed {
            self.reopen_indigo().await?;
        }
        self.note_input();
        let out = guarded(&mut self.indigo, &mut self.poisoned, what, limit, f).await;
        self.note_input();
        self.after_input(InputKind::Indigo, out).await
    }

    /// HID acts only while the display stream is live, so a parked stream
    /// restarts before sending input.
    async fn input_ready(&mut self) -> Result<()> {
        if self.stream.is_none() {
            self.restart_stream().await?;
        }
        Ok(())
    }

    /// Reopen a closed HID channel after an `input_closed` failure so the
    /// caller can retry safely (the failed input is not auto-retried because
    /// partial delivery may have occurred).
    async fn after_input<T>(&mut self, kind: InputKind, out: Result<T>) -> Result<T> {
        let Err(e) = out else { return out };
        if e.code != hid::INPUT_CLOSED {
            return Err(e);
        }
        let reopened = match kind {
            InputKind::Uhid => self.reopen_uhid().await,
            InputKind::Indigo => match self.reopen_indigo().await {
                Ok(()) => {
                    let uhid_alive = match self.uhid.as_mut() {
                        Some(u) => probe_uhid(u).await.is_ok(),
                        None => false,
                    };
                    if uhid_alive {
                        Ok(())
                    } else {
                        self.reopen_uhid().await
                    }
                }
                Err(r) => Err(r),
            },
        };
        let next = match reopened {
            Ok(()) => "the input connections are open again; send the input again".to_string(),
            Err(r) => format!("opening them again failed: {r}"),
        };
        Err(Error::new(e.code, format!("{}; {next}", e.message)))
    }

    async fn reopen_uhid(&mut self) -> Result<()> {
        // INVARIANT: drop old UHID before dialing a new one so TCP FIN lands first.
        self.uhid = None;
        let (u, surfaces) = guarded(
            &mut self.conn,
            &mut self.poisoned,
            "input reconnect",
            VERB_TIMEOUT,
            async |conn| open_uhid(conn).await,
        )
        .await?;
        self.uhid = Some(u);
        log::info!("reopened universal HID ({surfaces} surfaces)");
        Ok(())
    }

    async fn reopen_indigo(&mut self) -> Result<()> {
        // INVARIANT: drop old Indigo before dialing a new one so TCP FIN lands first.
        self.indigo = None;
        let i = guarded(
            &mut self.conn,
            &mut self.poisoned,
            "input reconnect",
            VERB_TIMEOUT,
            async |conn| open_indigo(conn).await,
        )
        .await?;
        self.indigo = Some(i);
        log::info!("reopened Indigo HID");
        Ok(())
    }

    /// Tap at a point (points, top-left origin).
    pub async fn tap(&mut self, x: f64, y: f64) -> Result<()> {
        let (hx, hy) = self.to_hid(x, y);
        self.hid("tap", async |u| hid::tap(u, hx, hy).await).await
    }

    /// Long press at a point for `ms` (clamped to 300..3000).
    pub async fn long_press(&mut self, x: f64, y: f64, ms: u32) -> Result<()> {
        let (hx, hy) = self.to_hid(x, y);
        self.hid("long press", async |u| hid::long_press(u, hx, hy, ms).await)
            .await
    }

    /// Swipe or drag between two points (top-left origin, in logical points):
    /// 80 ms initial rest, paced travel over `duration_ms`, optional end hold,
    /// and release. Returns [`Hold`] delivery diagnostics for held drags.
    pub async fn swipe(
        &mut self,
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        opts: SwipeOpts,
    ) -> Result<Option<Hold>> {
        let spec = swipe::Spec::new(
            opts.duration_ms,
            opts.hold_ms,
            opts.catch_after_ms,
            opts.catch_hold_ms,
        );
        let a = self.to_hid(x1, y1);
        let b = self.to_hid(x2, y2);
        self.hid("swipe", async |u| hid::drag(u, a, b, &spec).await)
            .await
    }

    /// Press a hardware button (`Home`, `Lock`, `VolumeUp`, `VolumeDown`).
    pub async fn press_button(&mut self, b: Button) -> Result<()> {
        self.indigo("button", VERB_TIMEOUT, async |i| {
            hid::press_button(i, b).await
        })
        .await
    }

    /// Type into the focused field (US layout). A string with an unmapped
    /// character is refused whole (`unsupported_on_native`), nothing typed.
    /// Bounded to 30 s plus 50 ms per character (a key costs ~24 ms). Typing
    /// stops between keys before the shorter of `deadline` and that bound and
    /// fails [`DEVICE_TIMEOUT`], without poisoning the session.
    pub async fn type_text(
        &mut self,
        text: &str,
        clear: bool,
        deadline: Option<std::time::Instant>,
    ) -> Result<String> {
        let limit = VERB_TIMEOUT + Duration::from_millis(50) * text.chars().count() as u32;
        self.indigo("type", limit, async |i| {
            let hard_deadline = std::time::Instant::now().checked_add(limit);
            let effective_deadline = match (deadline, hard_deadline) {
                (Some(d), Some(h)) => Some(d.min(h)),
                (d, h) => d.or(h),
            };
            hid::type_text(i, text, clear, effective_deadline).await
        })
        .await
    }

    /// Keyboard keys: return/enter, delete/backspace, tab, escape.
    pub async fn press_key(&mut self, name: &str) -> Result<String> {
        self.indigo("key", VERB_TIMEOUT, async |i| hid::press_key(i, name).await)
            .await
    }

    /// Launch an app by bundle ID, or bring the running app to the front.
    pub async fn launch_app(&mut self, bundle_id: &str) -> Result<i64> {
        check_bundle_id(bundle_id)?;
        self.settle(INPUT_GAP).await;
        let pid = guarded(
            &mut self.conn,
            &mut self.poisoned,
            "launch",
            LAUNCH_TIMEOUT,
            async |conn| launch(conn, bundle_id).await,
        )
        .await?;
        self.front.launched(bundle_id, pid);
        Ok(pid as i64)
    }

    /// Launch or foreground an app by bundle ID (alias for [`Session::launch_app`]).
    pub async fn open_app(&mut self, bundle_id: &str) -> Result<i64> {
        self.launch_app(bundle_id).await
    }

    /// Stop a running app by bundle ID. `None` means no app was running and no signal was sent.
    pub async fn kill_app(&mut self, bundle_id: &str) -> Result<Option<u32>> {
        check_kill_bundle_id(bundle_id)?;
        self.settle(INPUT_GAP).await;
        let pid = guarded(
            &mut self.conn,
            &mut self.poisoned,
            "kill",
            LAUNCH_TIMEOUT,
            async |conn| kill_running_app(conn, bundle_id).await,
        )
        .await?;
        if let Some(pid) = pid {
            self.front.killed(pid);
        }
        Ok(pid)
    }

    /// Read the general pasteboard text without bringing any app to the front.
    pub async fn pasteboard_text(&mut self) -> Result<String> {
        guarded(
            &mut self.conn,
            &mut self.poisoned,
            "pasteboard",
            LAUNCH_TIMEOUT,
            async |(tcp, hs)| pasteboard::read_text(tcp, hs).await,
        )
        .await
    }

    /// Replace the general pasteboard with `text`.
    pub async fn set_pasteboard_text(&mut self, text: &str) -> Result<()> {
        guarded(
            &mut self.conn,
            &mut self.poisoned,
            "pasteboard",
            LAUNCH_TIMEOUT,
            async |(tcp, hs)| pasteboard::write_text(tcp, hs, text).await,
        )
        .await
    }

    /// Restart the phone (the diagnostics relay's `Restart`). It goes down
    /// right after answering, taking this session's tunnel with it.
    pub async fn restart_phone(&mut self) -> Result<()> {
        guarded(
            &mut self.conn,
            &mut self.poisoned,
            "restart",
            VERB_TIMEOUT,
            async |(tcp, hs)| {
                let mut relay = DiagnosticsRelayClient::connect_rsd(tcp, hs)
                    .await
                    .map_err(tx("diagnostics relay connect"))?;
                relay.restart().await.map_err(tx("restart"))
            },
        )
        .await
    }

    /// Capture a PNG screenshot via `ScreenCaptureService`.
    pub async fn screenshot_png(&mut self) -> Result<Vec<u8>> {
        guarded(
            &mut self.conn,
            &mut self.poisoned,
            "screenshot",
            VERB_TIMEOUT,
            async |(tcp, hs)| {
                let mut c = ScreenCaptureServiceClient::connect_rsd(tcp, hs)
                    .await
                    .map_err(tx("screencapture connect"))?;
                c.take_screenshot(None, ImageFormat::Png)
                    .await
                    .map_err(tx("take_screenshot"))
            },
        )
        .await
    }

    /// Capture a PNG screenshot (alias for [`Session::screenshot_png`]).
    pub async fn screenshot(&mut self) -> Result<Vec<u8>> {
        self.screenshot_png().await
    }

    /// Capture an accessibility tree and screen bounds snapshot
    /// (`{ a11y_tree, phone_state, device_context, metrics }`; alias for
    /// [`Session::ax_state`]).
    pub async fn snapshot(
        &mut self,
        full: bool,
        deadline: Option<Instant>,
    ) -> Result<serde_json::Value> {
        self.ax_state(full, deadline).await
    }

    /// Connect to Apple's WebInspector RSD service for Safari / WKWebView
    /// inspection (CDP-style target listing and JSON-RPC forwarding).
    pub async fn cdp(&self) -> Result<WebInspectorClient> {
        let opener = self.webinspector_opener().ok_or_else(|| {
            Error::new(
                "unsupported",
                "no WebInspector RSD service is advertised on this iPhone",
            )
        })?;
        WebInspectorClient::connect(opener).await
    }

    /// The Lusor `/state` payload (`a11y_tree`, `phone_state`, `metrics`);
    /// `both` adds `a11y_tree_full`. Waits out the post-input gap first. It
    /// takes the round of a request [`Session::ask_ax`] sent when no input
    /// went out after it; otherwise it asks the phone itself. With a
    /// `deadline`, stops before it and fails [`DEVICE_TIMEOUT`] without
    /// poisoning the session.
    pub async fn ax_state(
        &mut self,
        both: bool,
        deadline: Option<Instant>,
    ) -> Result<serde_json::Value> {
        Ok(self
            .ax_read(both, &mut |_| false, soft_deadline(deadline))
            .await?
            .0)
    }

    async fn ax_read(
        &mut self,
        both: bool,
        superseded: &mut impl FnMut(Instant) -> bool,
        soft_deadline: Option<Instant>,
    ) -> Result<(serde_json::Value, Option<Instant>)> {
        self.last_read = None;
        if soft_deadline.is_some_and(|at| Instant::now() >= at) {
            return Err(Error::new(
                DEVICE_TIMEOUT,
                "AX read deadline reached before starting",
            ));
        }
        let last_input = *self.last_input.lock().unwrap_or_else(|p| p.into_inner());
        let since_verb_ms = last_input.map(|t| t.elapsed().as_millis() as u64);
        let settle_wait = last_input
            .map(|t| AX_INPUT_GAP.saturating_sub(t.elapsed()))
            .unwrap_or(Duration::ZERO);
        if !settle_wait.is_zero()
            && soft_deadline
                .is_some_and(|at| at.saturating_duration_since(Instant::now()) <= settle_wait)
        {
            return Err(Error::new(
                DEVICE_TIMEOUT,
                "AX read deadline reached before post-input settle",
            ));
        }
        let ask = self
            .ax
            .take_ask()
            .filter(|ask| last_input.is_none_or(|input| ask.at >= input));
        let settle = self.settle(AX_INPUT_GAP).await;
        if soft_deadline.is_some_and(|at| Instant::now() >= at) {
            return Err(Error::new(
                DEVICE_TIMEOUT,
                "AX read deadline reached during post-input settle",
            ));
        }
        let ax = &mut self.ax;
        let r = guarded(
            &mut self.conn,
            &mut self.poisoned,
            "ax",
            AX_TIMEOUT,
            async |(tcp, hs)| {
                ax.state(tcp, hs, both, ask, superseded, soft_deadline)
                    .await
            },
        )
        .await;
        if self.poisoned.is_some() {
            self.ax.reset();
        }
        let (value, mut timing, used_ask) = r?;
        timing.settle_ms = settle.as_millis() as u64;
        timing.since_verb_ms = since_verb_ms;
        self.last_read = Some(timing);
        Ok((value, used_ask))
    }

    /// Timing measurements from the last completed `/state` read (`None` if no
    /// read has completed on this session yet).
    pub fn last_read(&self) -> Option<Timing> {
        self.last_read
    }

    /// Send the next [`Session::ax_state`] request ahead of time without
    /// waiting for its round. Requires an already-open AX connection and waits
    /// until [`AX_INPUT_GAP`] has elapsed after the previous input (iOS 27
    /// drops requests sent earlier).
    pub fn ask_ax(&mut self) -> bool {
        self.poisoned.is_none() && self.ax_ask_due() && self.ax.ask()
    }

    /// Whether [`AX_INPUT_GAP`] has elapsed since the last input.
    pub fn ax_ask_due(&self) -> bool {
        self.last_input
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .is_none_or(|t| t.elapsed() >= AX_INPUT_GAP)
    }

    /// Timestamp of the outstanding [`Session::ask_ax`] request, if any.
    pub fn ax_asked(&self) -> Option<Instant> {
        self.ax.asked()
    }

    /// Discard any pending ahead-of-time AX request so the next read issues a
    /// fresh request.
    pub fn forget_ax_ask(&mut self) {
        self.ax.take_ask();
    }

    /// Like [`Session::ax_state`], but wakes and dismisses a lock screen or
    /// sleeping display before retrying the read. Sets `lock_wake` when it
    /// acted or encountered a passcode keypad (`dismissed`, `passcode_required`
    /// with `lock_message`, or `still_locked`).
    ///
    /// While waiting on an ahead-of-time request, `superseded` is polled with
    /// that request's timestamp; returning `true` abandons it and sends a fresh
    /// request.
    pub async fn state_awake(
        &mut self,
        both: bool,
        deadline: Option<Instant>,
        mut superseded: impl FnMut(Instant) -> bool,
    ) -> Result<serde_json::Value> {
        let soft = soft_deadline(deadline);
        let first = match self.ax_read(both, &mut superseded, soft).await {
            Ok((_, Some(asked))) if superseded(asked) => self
                .ax_read(both, &mut |_| false, soft)
                .await
                .map(|(v, _)| v),
            read => read.map(|(value, _)| value),
        };
        let locked = match &first {
            Ok(j) => looks_locked(j),
            Err(e) => {
                self.poisoned.is_none()
                    && ((e.code == "transport" && !e.message.contains("adapter closed"))
                        || e.code == DEVICE_TIMEOUT)
            }
        };
        if !locked {
            self.lock_suspected = false;
            self.wake_backoff = None;
            return first;
        }
        let first = match first {
            Err(e) if !has_remaining(soft, WAKE_MIN_REMAINING) => {
                return Err(if e.code == DEVICE_TIMEOUT {
                    e
                } else {
                    Error::new(DEVICE_TIMEOUT, e.message)
                });
            }
            other => other,
        };
        let outcome = match first.as_ref().ok().and_then(keypad_cancel) {
            Some((cx, cy)) if self.backoff_over() => {
                if has_remaining(soft, WAKE_ATTEMPT_MIN_REMAINING) {
                    let _ = self.tap(cx, cy).await;
                    self.start_backoff();
                }
                "passcode_required"
            }
            Some(_) => "passcode_required",
            None => {
                if has_remaining(soft, WAKE_MIN_REMAINING) {
                    self.wake_and_dismiss(soft).await?
                } else {
                    "still_locked"
                }
            }
        };
        let mut j = match outcome {
            "dismissed" => self.ax_read(both, &mut |_| false, soft).await?.0,
            "passcode_required" if first.is_err() => {
                self.ax_read(both, &mut |_| false, soft).await?.0
            }
            _ => match first {
                Ok(j) => j,
                Err(e) if e.code == DEVICE_TIMEOUT => return Err(e),
                Err(e) if !has_remaining(soft, WAKE_ATTEMPT_MIN_REMAINING) => {
                    return Err(Error::new(DEVICE_TIMEOUT, e.message));
                }
                Err(e) => return Err(e),
            },
        };
        j["lock_wake"] = serde_json::json!(outcome);
        if outcome == "passcode_required" {
            j["lock_message"] = serde_json::json!(PASSCODE_MESSAGE);
        }
        Ok(j)
    }

    /// Retry a wake attempt before input if the previous read suspected a lock screen.
    pub async fn wake_if_suspected(&mut self, deadline: Option<Instant>) {
        if self.lock_suspected {
            let _ = self.wake_and_dismiss(soft_deadline(deadline)).await;
        }
    }

    /// Wake the display and leave the lock screen, safely: one Home press
    /// (wakes the display; leaves a lock screen only on a phone without a
    /// passcode), a read, and if the lock screen is still up one swipe up from
    /// the bottom edge (the Face ID dismiss), a read. If the passcode keypad
    /// shows (`Enter Passcode`), press its Cancel once, type nothing, and hold
    /// off: the next attempt waits [`WAKE_BACKOFF_MIN`], doubling to
    /// [`WAKE_BACKOFF_MAX`], so a passcode phone is never prompted in a loop.
    /// Returns `dismissed`, `passcode_required` or `still_locked`.
    async fn wake_and_dismiss(&mut self, soft_deadline: Option<Instant>) -> Result<&'static str> {
        if let Some((until, _)) = self.wake_backoff
            && Instant::now() < until
        {
            self.lock_suspected = true;
            return Ok("passcode_required");
        }
        let (w, h) = self.phone.points();
        let mut attempted = false;
        for attempt in 0..2 {
            if !has_remaining(soft_deadline, WAKE_ATTEMPT_MIN_REMAINING) {
                break;
            }
            attempted = true;
            let action = if attempt == 0 {
                self.press_button(Button::Home).await
            } else {
                self.swipe_up(w, h).await
            };
            if let Err(e) = action
                && (self.poisoned.is_some() || e.message.contains("adapter closed"))
            {
                return Err(e);
            }
            if !has_remaining(soft_deadline, WAKE_SLEEP) {
                break;
            }
            tokio::time::sleep(WAKE_SLEEP).await;
            let j = match self.ax_read(false, &mut |_| false, soft_deadline).await {
                Ok((j, _)) => j,
                Err(e) => {
                    if self.poisoned.is_some() || e.message.contains("adapter closed") {
                        return Err(e);
                    }
                    if !has_remaining(soft_deadline, WAKE_ATTEMPT_MIN_REMAINING) {
                        break;
                    }
                    continue;
                }
            };
            if let Some((cx, cy)) = keypad_cancel(&j) {
                if has_remaining(soft_deadline, Duration::from_millis(500)) {
                    let _ = self.tap(cx, cy).await;
                }
                self.start_backoff();
                return Ok("passcode_required");
            }
            if !looks_locked(&j) {
                self.lock_suspected = false;
                self.wake_backoff = None;
                return Ok("dismissed");
            }
        }
        if attempted {
            self.lock_suspected = true;
        }
        Ok("still_locked")
    }

    fn backoff_over(&self) -> bool {
        self.wake_backoff
            .is_none_or(|(until, _)| Instant::now() >= until)
    }

    /// A keypad was shown: wait [`WAKE_BACKOFF_MIN`] before the next attempt,
    /// doubling per keypad up to [`WAKE_BACKOFF_MAX`].
    fn start_backoff(&mut self) {
        let wait = match self.wake_backoff {
            Some((_, d)) => (d * 2).min(WAKE_BACKOFF_MAX),
            None => WAKE_BACKOFF_MIN,
        };
        self.wake_backoff = Some((Instant::now() + wait, wait));
        self.lock_suspected = true;
    }

    /// From the bottom edge to mid-screen: the Face ID lock screen's dismiss.
    async fn swipe_up(&mut self, w: f64, h: f64) -> Result<()> {
        self.swipe(
            w / 2.0,
            h - 6.0,
            w / 2.0,
            h * 0.5,
            SwipeOpts {
                duration_ms: Some(300.0),
                ..Default::default()
            },
        )
        .await
        .map(drop)
    }

    /// Return a [`KeyframeHandle`] sharing this session's input clock and
    /// display stream.
    pub fn keyframe_handle(&self) -> KeyframeHandle {
        KeyframeHandle {
            last_input: self.last_input.clone(),
            keyframes: self.keyframes.clone(),
        }
    }

    /// Stop the display stream while idle until [`Session::restart_stream`] or
    /// the next HID input starts it again.
    pub async fn park_stream(&mut self) {
        *self.keyframes.lock().unwrap_or_else(|p| p.into_inner()) = None;
        if let Some(old) = self.stream.take() {
            let _ = old.stop().await;
        }
    }

    /// Replace the display stream with a fresh one starting on a key frame,
    /// feeding the same sinks. When resuming from a parked or broken stream,
    /// probes existing HID connections and reopens them if needed.
    pub async fn restart_stream(&mut self) -> Result<StreamRestart> {
        *self.keyframes.lock().unwrap_or_else(|p| p.into_inner()) = None;
        let from_none = self.stream.is_none();
        let stopped_cleanly = match self.stream.take() {
            Some(old) => old.stop().await,
            None => false,
        };
        let input = if from_none || !stopped_cleanly {
            self.resume_input().await
        } else {
            Ok(false)
        };
        let start = self.start_stream(StreamStart::Restart).await?;
        Ok(StreamRestart {
            input_reopened: input?,
            start,
        })
    }

    /// Start the display stream on a new connection; how long that took.
    async fn start_stream(&mut self, how: StreamStart) -> Result<Duration> {
        let began = Instant::now();
        let sinks = &self.sinks;
        let st = start_display(&mut self.conn, &mut self.poisoned, how, async |conn| {
            stream::start(conn, sinks.clone()).await
        })
        .await?;
        *self.keyframes.lock().unwrap_or_else(|p| p.into_inner()) = Some(st.keyframes());
        self.stream = Some(st);
        Ok(began.elapsed())
    }

    /// Probe existing HID connections and reopen them only if unresponsive.
    async fn resume_input(&mut self) -> Result<bool> {
        let (conn, poisoned) = (&mut self.conn, &mut self.poisoned);
        resume_input(&mut self.uhid, &mut self.indigo, probe_uhid, async || {
            let (u, i, _) = guarded(
                conn,
                poisoned,
                "input reconnect",
                VERB_TIMEOUT,
                async |conn| open_input(conn).await,
            )
            .await?;
            Ok((u, i))
        })
        .await
    }

    /// Restart the media stream in place on its existing `displayservice`
    /// connection, falling back to a full reconnect if that fails. Returns
    /// `Ok(None)` when restarted in place, or `Ok(Some(elapsed))` when a new
    /// connection was established.
    pub async fn refresh_stream(&mut self, how: StreamStart) -> Result<Option<Duration>> {
        if let Some(p) = &self.poisoned {
            return Err(Error::new("poisoned", p.clone()));
        }
        if let Some(st) = self.stream.as_mut() {
            *self.keyframes.lock().unwrap_or_else(|p| p.into_inner()) = None;
            match tokio::time::timeout(REFRESH_TIMEOUT, st.restart_in_place()).await {
                Ok(Ok(())) => {
                    *self.keyframes.lock().unwrap_or_else(|p| p.into_inner()) =
                        Some(st.keyframes());
                    return Ok(None);
                }
                Ok(Err(e)) => {
                    log::warn!("display stream restart in place failed ({e}); reconnecting")
                }
                Err(_) => log::warn!(
                    "display stream restart in place timed out after {} ms; reconnecting",
                    REFRESH_TIMEOUT.as_millis()
                ),
            }
            self.stream = None;
            return self.start_stream(how).await.map(Some);
        }
        self.restart_stream()
            .await
            .map(|restart| Some(restart.start))
    }

    /// Return a [`FrontReader`] backed by this session's app-state notification watch.
    pub fn front_reader(&self) -> FrontReader {
        self.front.clone()
    }

    /// Return a [`ServiceOpener`] for the lockdown-style RSD service `name`,
    /// or `None` if the device does not advertise it.
    pub fn service_opener(&self, name: &str) -> Option<ServiceOpener> {
        let (tcp, hs) = self.conn.as_ref()?;
        let port = hs.services.get(name)?.port;
        Some(ServiceOpener {
            tcp: tcp.clone(),
            port,
        })
    }

    /// Open Apple's WebInspector RSD service over this session's tunnel,
    /// trying [`WEBINSPECTOR_RSD_SERVICES`] in preference order.
    pub fn webinspector_opener(&self) -> Option<ServiceOpener> {
        WEBINSPECTOR_RSD_SERVICES
            .iter()
            .find_map(|name| self.service_opener(name))
    }

    /// Sorted RSD service names advertised by this session's tunnel.
    pub fn rsd_service_names(&self) -> Vec<String> {
        let Some((_, hs)) = self.conn.as_ref() else {
            return Vec::new();
        };
        let mut names: Vec<String> = hs.services.keys().cloned().collect();
        names.sort();
        names
    }

    /// Return a [`LockReader`] over this session's tunnel.
    pub fn lock_reader(&self) -> Option<LockReader> {
        self.conn.as_ref().map(|(tcp, hs)| LockReader {
            tcp: tcp.clone(),
            hs: hs.clone(),
        })
    }

    /// Whether the session is unpoisoned and its tunnel adapter is still up.
    /// No phone I/O.
    pub fn tunnel_alive(&self) -> bool {
        self.poisoned.is_none() && self.conn.as_ref().is_some_and(|(tcp, _)| !tcp.is_closed())
    }

    /// Whether the tunnel still reaches the phone: lockdown answers
    /// `PasswordProtected` ([`LockReader::passcode_locked`]: no lockdown
    /// session, so no prompt and no wake; a locked phone answers too), with
    /// one more try after a failed one. Fails `closed` when it does not.
    pub async fn check_tunnel(&self) -> Result<()> {
        let mut failed = Error::new("closed", "tunnel adapter closed");
        for _ in 0..2 {
            let Some(reader) = self.lock_reader().filter(|_| self.tunnel_alive()) else {
                break;
            };
            match reader.passcode_locked().await {
                Ok(_) => return Ok(()),
                Err(e) if e.code == "protocol" => return Ok(()),
                Err(e) => failed = Error::new("closed", format!("tunnel check: {e}")),
            }
        }
        Err(failed)
    }

    /// Stop the stream and drop every connection.
    pub async fn close(mut self) {
        *self.keyframes.lock().unwrap_or_else(|p| p.into_inner()) = None;
        self.ax.reset();
        self.front.close();
        if let Some(s) = self.stream.take() {
            let _ = s.stop().await;
        }
        self.uhid = None;
        self.indigo = None;
        self.conn = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hid_normalizes_typographic_punctuation_and_rejects_emoji() {
        assert_eq!(
            unmapped_chars("Hello \u{201C}world\u{201D} \u{2014} it\u{2019}s\u{00A0}OK!"),
            None
        );
        let err = unmapped_chars("hi \u{1F600} there").expect("emoji should be unmapped");
        assert!(err.contains("U+1F600"));
        assert!(err.contains("nothing typed"));
    }

    #[test]
    fn button_from_str_accepts_known_names() {
        assert_eq!("home".parse::<Button>().unwrap(), Button::Home);
        assert_eq!("POWER".parse::<Button>().unwrap(), Button::Lock);
        assert_eq!("volume-up".parse::<Button>().unwrap(), Button::VolumeUp);
        assert_eq!("volume_down".parse::<Button>().unwrap(), Button::VolumeDown);
        assert!("menu".parse::<Button>().is_err());
    }

    #[test]
    fn webinspector_parses_target_frames_and_wraps_commands() {
        let created = br#"{"method":"Target.targetCreated","params":{"targetInfo":{"targetId":"page-1","type":"page","isProvisional":false,"isPaused":false}}}"#;
        match parse_target_frame(created).unwrap() {
            TargetFrame::TargetCreated {
                target_id,
                target_type,
                is_provisional,
                is_paused,
            } => {
                assert_eq!(target_id, "page-1");
                assert_eq!(target_type, "page");
                assert!(!is_provisional);
                assert!(!is_paused);
            }
            other => panic!("unexpected frame: {other:?}"),
        }

        let dispatched = br#"{"method":"Target.dispatchMessageFromTarget","params":{"targetId":"page-1","message":"{\"id\":1,\"result\":{\"ok\":true}}"}}"#;
        match parse_target_frame(dispatched).unwrap() {
            TargetFrame::DispatchedMessage { target_id, message } => {
                assert_eq!(target_id, "page-1");
                assert_eq!(message["id"], 1);
                assert_eq!(message["result"]["ok"], true);
            }
            other => panic!("unexpected frame: {other:?}"),
        }

        let committed = br#"{"method":"Target.didCommitProvisionalTarget","params":{"oldTargetId":"p1","newTargetId":"p2"}}"#;
        match parse_target_frame(committed).unwrap() {
            TargetFrame::ProvisionalCommitted {
                old_target_id,
                new_target_id,
            } => {
                assert_eq!(old_target_id, "p1");
                assert_eq!(new_target_id, "p2");
            }
            other => panic!("unexpected frame: {other:?}"),
        }

        let destroyed = br#"{"method":"Target.targetDestroyed","params":{"targetId":"p2"}}"#;
        match parse_target_frame(destroyed).unwrap() {
            TargetFrame::TargetDestroyed { target_id } => assert_eq!(target_id, "p2"),
            other => panic!("unexpected frame: {other:?}"),
        }

        let direct = br#"{"id":7,"result":{}}"#;
        assert!(matches!(
            parse_target_frame(direct).unwrap(),
            TargetFrame::Direct(_)
        ));
        assert!(parse_target_frame(b"not-json").is_err());

        let wrapped = wrap_target_message(101, "page-1", r#"{"id":1,"method":"DOM.getDocument"}"#);
        let parsed: serde_json::Value = serde_json::from_slice(&wrapped).unwrap();
        assert_eq!(parsed["id"], 101);
        assert_eq!(parsed["method"], "Target.sendMessageToTarget");
        assert_eq!(parsed["params"]["targetId"], "page-1");

        let wt = WebTarget {
            app_id: "PID:42".into(),
            app_bundle_id: "com.apple.mobilesafari".into(),
            app_name: "Safari".into(),
            page_id: 3,
            title: "Example".into(),
            url: "https://example.com".into(),
            target_type: "WIRTypeWebPage".into(),
        };
        assert_eq!(wt.target_id(), "PID:42:3");
        assert!(wt.is_inspectable());
        assert!(wt.uses_target_routing());
    }

    #[test]
    fn swipe_plan_clamps_values_and_translates_catch_to_hold() {
        let spec = swipe::Spec::new(Some(10.0), None, Some(100.0), Some(500.0));
        assert_eq!(spec.duration_ms, swipe::MIN_DURATION_MS);
        assert_eq!(spec.hold_ms, swipe::CATCH_HOLD_MAX_MS);

        let evs = swipe::swipe_events((1000, 2000), (1000, 10000), &spec);
        assert!(evs.first().unwrap().down);
        assert_eq!(evs.first().unwrap().at_ms, 0.0);
        assert_eq!(evs[1].at_ms, swipe::REST_MS);
        assert!(!evs.last().unwrap().down);
        assert_eq!(
            (evs.last().unwrap().x, evs.last().unwrap().y),
            (1000, 10000)
        );
        assert!(evs.windows(2).all(|w| w[1].at_ms >= w[0].at_ms));
    }

    #[test]
    fn udid_normalization_and_kill_policy() {
        assert!(same_udid("00008110-001a2b3c", "00008110001A2B3C"));
        assert!(!same_udid("00008110-001a2b3c", "00008110-001a2b3d"));
        assert!(check_kill_bundle_id("com.apple.mobilesafari").is_ok());
        assert!(check_kill_bundle_id("com.apple.springboard").is_err());
        assert!(check_kill_bundle_id("ai.lusor.driver.xctrunner").is_err());
    }

    #[tokio::test]
    async fn file_pairing_store_roundtrip_and_refusals() {
        let tmp = tempfile::tempdir().unwrap();
        let store_dir = tmp.path().join("pairings");
        let store = FilePairingStore::new(&store_dir);

        assert_eq!(store.get("00008110-001A2B3C").await.unwrap(), None);
        store
            .put("00008110-001A2B3C", b"first-record")
            .await
            .unwrap();
        assert_eq!(
            store.get("00008110-001A2B3C").await.unwrap().as_deref(),
            Some(b"first-record".as_slice())
        );

        // Overwrite existing record atomically.
        store
            .put("00008110-001A2B3C", b"updated-record")
            .await
            .unwrap();
        assert_eq!(
            store.get("00008110-001A2B3C").await.unwrap().as_deref(),
            Some(b"updated-record".as_slice())
        );

        // Reject relative paths, traversal, and malformed UDIDs.
        let rel = FilePairingStore::new("relative/dir");
        assert!(rel.get("00008110-001A2B3C").await.is_err());
        assert!(store.get("../escape").await.is_err());
        assert!(store.put("bad/udid", b"x").await.is_err());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            // Refuse symlinked record file on both get and put.
            let target = tmp.path().join("outside.plist");
            std::fs::write(&target, b"secret").unwrap();
            let link_record = store_dir.join("SYMLINK-UDID.plist");
            symlink(&target, &link_record).unwrap();
            assert!(store.get("SYMLINK-UDID").await.is_err());
            assert!(store.put("SYMLINK-UDID", b"overwrite").await.is_err());

            // Refuse symlinked store directory.
            let link_dir = tmp.path().join("link-dir");
            symlink(&store_dir, &link_dir).unwrap();
            let link_store = FilePairingStore::new(&link_dir);
            assert!(link_store.get("00008110-001A2B3C").await.is_err());
            assert!(link_store.put("00008110-001A2B3C", b"x").await.is_err());
        }
    }

    #[test]
    fn non_unix_file_pairing_store_roundtrip_and_refusals() {
        let tmp = tempfile::tempdir().unwrap();
        let store_dir = tmp.path().join("pairings-win");
        let store = FilePairingStore::new(&store_dir);

        assert_eq!(
            pairing::get_non_unix(&store, "00008110-001A2B3C").unwrap(),
            None
        );
        pairing::put_non_unix(&store, "00008110-001A2B3C", b"win-v1").unwrap();
        assert_eq!(
            pairing::get_non_unix(&store, "00008110-001A2B3C")
                .unwrap()
                .as_deref(),
            Some(b"win-v1".as_slice())
        );
        pairing::put_non_unix(&store, "00008110-001A2B3C", b"win-v2").unwrap();
        assert_eq!(
            pairing::get_non_unix(&store, "00008110-001A2B3C")
                .unwrap()
                .as_deref(),
            Some(b"win-v2".as_slice())
        );
        let rel = FilePairingStore::new("relative/path");
        assert!(pairing::get_non_unix(&rel, "00008110-001A2B3C").is_err());
        assert!(pairing::put_non_unix(&store, "../bad", b"x").is_err());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let target = tmp.path().join("outside-win.plist");
            std::fs::write(&target, b"secret").unwrap();
            let link_record = store_dir.join("SYMLINK-WIN.plist");
            symlink(&target, &link_record).unwrap();
            assert!(pairing::get_non_unix(&store, "SYMLINK-WIN").is_err());
            assert!(pairing::put_non_unix(&store, "SYMLINK-WIN", b"x").is_err());
        }
    }
}
