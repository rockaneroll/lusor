//! Unified local device routing across Android (`adb`), native iOS, and iOS WDA.
//!
//! Uses [`InteractEngine`] from `lusor-drivers` for generational `{ ref, seq }` snapshot refs,
//! cross-turn continuity verification, and `StaleRefError` recovery.

use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use lusor_drivers::adb::{
    android_keycode_for_name, android_keycode_for_press_key, validate_open_url, validate_text,
    AdbClient, AdbConnection, AdbDevice, AdbError,
};
use lusor_drivers::interact::{
    FillDispatch, Frame, InteractBackend, InteractElement, InteractEngine, InteractError, Point,
    RawScreen, SnapshotScreen, Target,
};
use lusor_drivers::uiautomator::ScreenSize;
use lusor_drivers::wda::format_rect;
use lusor_format::{app_id_for, Platform, PressKey};
use lusor_ios_native::same_udid;
use serde::Serialize;
use serde_json::{json, Value};

use crate::cli::{Direction, GlobalOptions, OutputFormat, SwipeSpec, TapSpec, TypeSpec};
use crate::ios_native::{
    probe_wda_ready, resolve_ios_app_target, resolve_wda_url, IosDeviceInfo, IosNativeBackend,
    NativeIosDriver, WdaIosAdapter,
};
use crate::live::{execute_live_action_on_engine, LiveAction, LiveActionOutcome, LiveDevice};
use crate::output::{
    encode_base64, format_snapshot_compact, format_snapshot_markdown, snapshot_to_json, CliError,
    CommandOutput,
};
use crate::record::RecordDevice;
use crate::session::{
    default_session_key, default_sessions_dir, load_session_optional, save_session,
    PersistedSession, SessionLockGuard,
};

const DEFAULT_ANDROID_SCREEN: ScreenSize = ScreenSize {
    width: 1080,
    height: 2400,
};
const DEFAULT_IOS_SCREEN: ScreenSize = ScreenSize {
    width: 390,
    height: 844,
};
const DEFAULT_SCROLL_DURATION_MS: u32 = 350;

/// Unified local device record rendered by `phone devices`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedDevice {
    /// Device serial, UDID, or WDA endpoint URL.
    pub id: String,
    /// Platform (`android` or `ios`).
    pub platform: &'static str,
    /// Connection state (`device`, `offline`, `unauthorized`, ...).
    pub state: String,
    /// Transport (`wifi`, `usb`, `emulator`, `tailscale`, `tunnel`, `wda`, ...).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<String>,
    /// Model or device name if known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Driver (`adb`, `native`, or `wda`).
    pub driver: String,
    /// Recovery hint for unauthorized or offline devices.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_hint: Option<String>,
}

impl UnifiedDevice {
    /// Converts an [`AdbDevice`] into a [`UnifiedDevice`].
    #[must_use]
    pub fn from_adb(dev: AdbDevice) -> Self {
        let hint = dev.state.recovery_hint().map(ToString::to_string);
        let transport = match dev.connection {
            AdbConnection::Emulator => "emulator",
            AdbConnection::Wifi => "wifi",
            AdbConnection::Usb => "usb",
        };
        Self {
            id: dev.serial,
            platform: "android",
            state: dev.state.as_str().to_string(),
            transport: Some(transport.to_string()),
            model: dev.model.or(dev.device),
            driver: "adb".to_string(),
            recovery_hint: hint,
        }
    }

    /// Converts an [`IosDeviceInfo`] into a [`UnifiedDevice`].
    #[must_use]
    pub fn from_ios(dev: IosDeviceInfo) -> Self {
        Self {
            id: dev.id,
            platform: "ios",
            state: dev.state,
            transport: dev.transport,
            model: dev.name,
            driver: dev.driver,
            recovery_hint: None,
        }
    }
}

/// Computes `(start, end)` swipe points for a cardinal [`Direction`] on `screen`.
///
/// A `swipe up` moves a finger from lower Y toward upper Y.
#[must_use]
pub fn swipe_points_for_direction(
    direction: Direction,
    screen: ScreenSize,
    amount: f64,
) -> (Point, Point) {
    let frac = amount.clamp(0.05, 0.95);
    let w = f64::from(screen.width.max(10));
    let h = f64::from(screen.height.max(10));
    let cx = w * 0.5;
    let cy = h * 0.5;
    let dx = (w * frac * 0.5).clamp(2.0, w * 0.45);
    let dy = (h * frac * 0.5).clamp(2.0, h * 0.45);

    let (x1, y1, x2, y2) = match direction {
        Direction::Up => (cx, cy + dy, cx, cy - dy),
        Direction::Down => (cx, cy - dy, cx, cy + dy),
        Direction::Left => (cx + dx, cy, cx - dx, cy),
        Direction::Right => (cx - dx, cy, cx + dx, cy),
    };

    #[allow(clippy::cast_possible_truncation)]
    (
        Point {
            x: x1.round() as i32,
            y: y1.round() as i32,
        },
        Point {
            x: x2.round() as i32,
            y: y2.round() as i32,
        },
    )
}

/// Computes `(start, end)` finger swipe points for scrolling content in `direction`.
///
/// Scrolling `down` reveals lower content by swiping the finger upward; scrolling `right`
/// reveals content to the right by swiping the finger leftward.
#[must_use]
pub fn scroll_points_for_direction(
    direction: Direction,
    screen: ScreenSize,
    amount: f64,
) -> (Point, Point) {
    let finger_dir = match direction {
        Direction::Down => Direction::Up,
        Direction::Up => Direction::Down,
        Direction::Right => Direction::Left,
        Direction::Left => Direction::Right,
    };
    swipe_points_for_direction(finger_dir, screen, amount)
}

/// Returns `true` when `target` looks like a URL with a scheme (`https://`, `mailto:`, `tel:`, ...).
#[must_use]
pub fn is_url_target(target: &str) -> bool {
    let trimmed = target.trim();
    if let Some((scheme, rest)) = trimmed.split_once(':') {
        if rest.is_empty() || scheme.is_empty() {
            return false;
        }
        let valid_scheme = scheme.bytes().enumerate().all(|(i, b)| {
            if i == 0 {
                b.is_ascii_alphabetic()
            } else {
                b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.')
            }
        });
        return valid_scheme
            && (rest.starts_with("//") || matches!(scheme, "mailto" | "tel" | "sms" | "geo"));
    }
    false
}

/// Resolves a friendly app name (like `settings` or `chrome`) to a platform app ID when known.
#[must_use]
pub fn resolve_app_target(target: &str, platform: Platform) -> String {
    let trimmed = target.trim();
    if is_url_target(trimmed) {
        return trimmed.to_string();
    }
    if platform == Platform::Ios {
        return resolve_ios_app_target(trimmed);
    }
    if let Some(mapped) = app_id_for(trimmed, platform) {
        return mapped.to_string();
    }
    trimmed.to_string()
}

/// Android local backend wrapping `lusor_drivers::AdbClient`.
pub(crate) struct LocalAdbBackend {
    client: AdbClient,
}

impl LocalAdbBackend {
    fn screenshot(&self) -> Result<Vec<u8>, CliError> {
        let serial = self.client.serial().ok_or_else(|| {
            CliError::runtime("screenshot_error", "missing Android device serial")
        })?;
        adb_screencap(serial)
    }
}

impl InteractBackend for LocalAdbBackend {
    fn platform(&self) -> Platform {
        Platform::Android
    }

    fn read_screen(&mut self) -> Result<RawScreen, String> {
        let capture = self.client.capture_ui().map_err(|e| e.to_string())?;
        let elements = capture
            .nodes
            .iter()
            .map(InteractElement::from_structured_node)
            .collect();
        Ok(RawScreen {
            size: capture.screen,
            app: capture.package_name,
            elements,
            formatted: Some(capture.formatted.elements),
        })
    }

    fn tap(&mut self, point: Point) -> Result<(), String> {
        self.client.tap(point.x, point.y).map_err(|e| e.to_string())
    }

    fn type_text(&mut self, text: &str, clear: bool) -> Result<(), String> {
        validate_text(text).map_err(|e| e.to_string())?;
        if clear {
            self.client.clear_focused().map_err(|e| e.to_string())?;
        }
        self.client.text(text).map_err(|e| e.to_string())
    }

    fn set_value(&mut self, _frame: Frame, _value: &str) -> Result<(), String> {
        Err("set_value is not supported on Android".to_string())
    }

    fn swipe(&mut self, start: Point, end: Point, duration_ms: u32) -> Result<(), String> {
        self.client
            .swipe(start.x, start.y, end.x, end.y, duration_ms)
            .map_err(|e| e.to_string())
    }

    fn key(&mut self, key: Option<&str>, key_code: Option<u32>) -> Result<(), String> {
        let code = if let Some(kc) = key_code {
            kc
        } else if let Some(name) = key {
            android_keycode_for_cli_key(name)?
        } else {
            return Err("key requires a key name or keyCode".to_string());
        };
        self.client.keyevent(code).map_err(|e| e.to_string())
    }

    fn back(&mut self) -> Result<(), String> {
        self.client.keyevent(4).map_err(|e| e.to_string())
    }

    fn home(&mut self) -> Result<(), String> {
        self.client.keyevent(3).map_err(|e| e.to_string())
    }

    fn recent(&mut self) -> Result<(), String> {
        self.client.keyevent(187).map_err(|e| e.to_string())
    }

    fn open_app(&mut self, app: &str, activity: Option<&str>) -> Result<(), String> {
        if is_url_target(app) {
            return adb_open_url(self.client.serial(), app);
        }
        self.client
            .am_start(app, activity)
            .map_err(|e| e.to_string())
    }
}

/// Maps CLI press key names (`volume-up`, `power`, `enter`, ...) to Android keycodes.
fn android_keycode_for_cli_key(name: &str) -> Result<u32, String> {
    match name.to_ascii_lowercase().as_str() {
        "home" => Ok(3),
        "back" => Ok(4),
        "recent" | "app_switcher" => Ok(187),
        "volume-up" | "volume_up" => Ok(24),
        "volume-down" | "volume_down" => Ok(25),
        "power" | "lock" => Ok(26),
        "enter" => Ok(android_keycode_for_press_key(PressKey::Enter)),
        "backspace" => Ok(android_keycode_for_press_key(PressKey::Backspace)),
        "tab" => Ok(android_keycode_for_press_key(PressKey::Tab)),
        "escape" => Ok(android_keycode_for_press_key(PressKey::Escape)),
        "search" => Ok(android_keycode_for_press_key(PressKey::Search)),
        "up" | "arrow-up" | "arrow_up" => Ok(android_keycode_for_press_key(PressKey::ArrowUp)),
        "down" | "arrow-down" | "arrow_down" => {
            Ok(android_keycode_for_press_key(PressKey::ArrowDown))
        }
        "left" | "arrow-left" | "arrow_left" => {
            Ok(android_keycode_for_press_key(PressKey::ArrowLeft))
        }
        "right" | "arrow-right" | "arrow_right" => {
            Ok(android_keycode_for_press_key(PressKey::ArrowRight))
        }
        _ => {
            if let Ok(pk) = name.parse::<PressKey>() {
                Ok(android_keycode_for_press_key(pk))
            } else {
                android_keycode_for_name(name)
                    .ok_or_else(|| format!("unknown Android key \"{name}\""))
            }
        }
    }
}

/// Adapter bridging any [`IosNativeBackend`] into `lusor_drivers::InteractBackend`.
pub(crate) struct LocalIosBackend {
    device: Option<String>,
    driver_name: &'static str,
    inner: Box<dyn IosNativeBackend>,
    wda_client: Option<lusor_drivers::wda::WdaClient>,
}

impl LocalIosBackend {
    fn screenshot(&mut self) -> Result<Vec<u8>, CliError> {
        self.inner
            .screenshot(self.device.as_deref())
            .map_err(|e| CliError::runtime("screenshot_error", e))
    }
}

impl InteractBackend for LocalIosBackend {
    fn platform(&self) -> Platform {
        Platform::Ios
    }

    fn read_screen(&mut self) -> Result<RawScreen, String> {
        self.inner.snapshot(self.device.as_deref())
    }

    fn tap(&mut self, point: Point) -> Result<(), String> {
        self.inner.tap(self.device.as_deref(), point)
    }

    fn type_text(&mut self, text: &str, clear: bool) -> Result<(), String> {
        validate_text(text).map_err(|e| e.to_string())?;
        self.inner.type_text(self.device.as_deref(), text, clear)
    }

    fn set_value(&mut self, frame: Frame, value: &str) -> Result<(), String> {
        if let Some(client) = &self.wda_client {
            let rect = format_rect(frame[0], frame[1], frame[2], frame[3]);
            return client
                .set_value(&rect, value)
                .map(|_| ())
                .map_err(|e| e.to_string());
        }
        Err("set_value is not supported by this iOS driver".to_string())
    }

    fn swipe(&mut self, start: Point, end: Point, duration_ms: u32) -> Result<(), String> {
        self.inner
            .swipe(self.device.as_deref(), start, end, duration_ms)
    }

    fn key(&mut self, key: Option<&str>, key_code: Option<u32>) -> Result<(), String> {
        if key_code.is_some() {
            return Err("numeric keyCode is not supported on iOS".to_string());
        }
        let name = key.ok_or_else(|| "key requires a key name on iOS".to_string())?;
        self.inner.press_key(self.device.as_deref(), name)
    }

    fn back(&mut self) -> Result<(), String> {
        self.inner.press_key(self.device.as_deref(), "back")
    }

    fn home(&mut self) -> Result<(), String> {
        self.inner.press_key(self.device.as_deref(), "home")
    }

    fn recent(&mut self) -> Result<(), String> {
        self.inner.press_key(self.device.as_deref(), "recent")
    }

    fn open_app(&mut self, app: &str, activity: Option<&str>) -> Result<(), String> {
        if activity.is_some() {
            return Err("activity is not supported on iOS".to_string());
        }
        self.inner.open_app(self.device.as_deref(), app)
    }
}

enum ResolvedLocalTarget {
    Android {
        serial: String,
    },
    IosNative {
        device_id: String,
        driver: NativeIosDriver,
    },
    IosWda {
        device_id: String,
        adapter: WdaIosAdapter,
    },
}

impl ResolvedLocalTarget {
    const fn platform(&self) -> Platform {
        match self {
            Self::Android { .. } => Platform::Android,
            Self::IosNative { .. } | Self::IosWda { .. } => Platform::Ios,
        }
    }

    fn device_id(&self) -> &str {
        match self {
            Self::Android { serial } => serial,
            Self::IosNative { device_id, .. } | Self::IosWda { device_id, .. } => device_id,
        }
    }
}

/// Lists all local Android (`adb`) and iOS (`native` / `wda`) devices.
///
/// # Errors
///
/// Returns [`CliError`] if `--wda-url` is invalid.
pub fn run_local_devices(global: &GlobalOptions) -> Result<CommandOutput, CliError> {
    let mut devices: Vec<UnifiedDevice> = Vec::new();

    if global.platform != Some(Platform::Ios) && global.wda_url.is_none() {
        if let Ok(adb_list) = AdbClient::global().list_devices() {
            devices.extend(adb_list.into_iter().map(UnifiedDevice::from_adb));
        }
    }

    if global.platform != Some(Platform::Android) {
        if let Some(raw_wda) = &global.wda_url {
            let normalized = resolve_wda_url(Some(raw_wda))
                .map_err(|e| CliError::bad_request("bad_request", e))?;
            if let Ok(adapter) = WdaIosAdapter::new(&normalized) {
                if let Ok(list) = adapter.list_devices() {
                    devices.extend(list.into_iter().map(UnifiedDevice::from_ios));
                }
            }
        } else {
            if let Ok(driver) = NativeIosDriver::discover() {
                if let Ok(list) = driver.list_devices() {
                    devices.extend(list.into_iter().map(UnifiedDevice::from_ios));
                }
            }
            if let Ok(wda_url) = resolve_wda_url(None) {
                if let Ok(adapter) = WdaIosAdapter::new(&wda_url) {
                    if let Ok(list) = adapter.list_devices() {
                        for dev in list {
                            if !devices.iter().any(|existing| existing.id == dev.id) {
                                devices.push(UnifiedDevice::from_ios(dev));
                            }
                        }
                    }
                }
            }
        }
    }

    let text = format_devices_compact(&devices);
    Ok(CommandOutput::ok(
        text,
        json!({
            "mode": "local",
            "devices": devices
        }),
    ))
}

/// Formats a list of devices into compact plain-text lines.
#[must_use]
pub fn format_devices_compact(devices: &[UnifiedDevice]) -> String {
    if devices.is_empty() {
        return "no devices found".to_string();
    }
    let mut out = String::new();
    for (idx, dev) in devices.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let transport = dev.transport.as_deref().unwrap_or("-");
        let model = dev.model.as_deref().unwrap_or("-");
        let _ = write!(
            out,
            "{}  {}  {}  {}  {}  ({})",
            dev.platform, dev.id, dev.state, transport, model, dev.driver
        );
    }
    out
}

fn resolve_local_target(global: &GlobalOptions) -> Result<ResolvedLocalTarget, CliError> {
    if let Some(raw_wda) = &global.wda_url {
        let normalized =
            resolve_wda_url(Some(raw_wda)).map_err(|e| CliError::bad_request("bad_request", e))?;
        let adapter =
            WdaIosAdapter::new(&normalized).map_err(|e| CliError::bad_request("bad_request", e))?;
        return Ok(ResolvedLocalTarget::IosWda {
            device_id: global.device.clone().unwrap_or(normalized),
            adapter,
        });
    }

    match global.platform {
        Some(Platform::Android) => resolve_android_target(global.device.as_deref()),
        Some(Platform::Ios) => resolve_ios_target(global.device.as_deref()),
        None => resolve_auto_target(global.device.as_deref()),
    }
}

fn resolve_android_target(explicit: Option<&str>) -> Result<ResolvedLocalTarget, CliError> {
    let devices = AdbClient::global()
        .list_devices()
        .map_err(|err| match err {
            AdbError::NotFound => CliError::runtime(
                "adb_not_found",
                "adb not found on PATH; install Android Platform Tools",
            ),
            other => CliError::runtime("device_unavailable", other.to_string()),
        })?;

    if let Some(serial) = explicit {
        let Some(found) = devices.iter().find(|d| d.serial == serial) else {
            return Err(CliError::bad_request(
                "device_not_found",
                format!("Android device \"{serial}\" is not attached; run `phone devices`"),
            ));
        };
        if !found.state.is_authorized() {
            return Err(CliError::runtime(
                "device_unavailable",
                format!(
                    "Android device \"{serial}\" is {}; {}",
                    found.state.as_str(),
                    found
                        .state
                        .recovery_hint()
                        .unwrap_or("unlock and authorize debugging on the phone")
                ),
            ));
        }
        return Ok(ResolvedLocalTarget::Android {
            serial: serial.to_string(),
        });
    }

    let ready: Vec<&AdbDevice> = devices.iter().filter(|d| d.state.is_authorized()).collect();
    match ready.len() {
        0 => Err(CliError::runtime(
            "device_unavailable",
            "no authorized Android device connected over Wi-Fi, USB, or Android Emulator",
        )),
        1 => Ok(ResolvedLocalTarget::Android {
            serial: ready[0].serial.clone(),
        }),
        n => {
            let ids: Vec<&str> = ready.iter().map(|d| d.serial.as_str()).collect();
            Err(CliError::bad_request(
                "device_required",
                format!(
                    "{n} Android devices connected ({}); pass --device <id>",
                    ids.join(", ")
                ),
            ))
        }
    }
}

fn resolve_ios_target(explicit: Option<&str>) -> Result<ResolvedLocalTarget, CliError> {
    if let Ok(driver) = NativeIosDriver::discover() {
        let devices = driver.list_devices().unwrap_or_default();
        if let Some(id) = explicit {
            let resolved_id = devices
                .iter()
                .find(|d| same_udid(&d.id, id))
                .map_or_else(|| id.to_string(), |d| d.id.clone());
            return Ok(ResolvedLocalTarget::IosNative {
                device_id: resolved_id,
                driver,
            });
        }
        match devices.len() {
            0 => {}
            1 => {
                return Ok(ResolvedLocalTarget::IosNative {
                    device_id: devices[0].id.clone(),
                    driver,
                });
            }
            n => {
                let ids: Vec<&str> = devices.iter().map(|d| d.id.as_str()).collect();
                return Err(CliError::bad_request(
                    "device_required",
                    format!(
                        "{n} iOS devices connected ({}); pass --device <udid>",
                        ids.join(", ")
                    ),
                ));
            }
        }
    }

    if let Ok(wda_url) = resolve_wda_url(None) {
        if let Some(status) = probe_wda_ready(&wda_url) {
            let adapter =
                WdaIosAdapter::new(&wda_url).map_err(|e| CliError::runtime("ios_driver", e))?;
            let id = explicit
                .map(ToString::to_string)
                .or(status.udid)
                .unwrap_or(wda_url);
            return Ok(ResolvedLocalTarget::IosWda {
                device_id: id,
                adapter,
            });
        }
    }

    Err(CliError::runtime(
        "device_unavailable",
        "no iOS device found; connect an iOS 27+ iPhone over USB, Wi-Fi, or Tailscale, or pass --wda-url <url>",
    ))
}

enum AutoCandidate {
    Android(String),
    IosNative(String),
    IosWda { id: String, url: String },
}

impl AutoCandidate {
    const fn platform(&self) -> Platform {
        match self {
            Self::Android(_) => Platform::Android,
            Self::IosNative(_) | Self::IosWda { .. } => Platform::Ios,
        }
    }

    fn device_id(&self) -> &str {
        match self {
            Self::Android(s) | Self::IosNative(s) | Self::IosWda { id: s, .. } => s,
        }
    }
}

fn resolve_auto_target(explicit: Option<&str>) -> Result<ResolvedLocalTarget, CliError> {
    let mut candidates: Vec<AutoCandidate> = Vec::new();

    if let Ok(adb_list) = AdbClient::global().list_devices() {
        for dev in adb_list {
            if dev.state.is_authorized()
                && (explicit.is_none() || explicit == Some(dev.serial.as_str()))
            {
                candidates.push(AutoCandidate::Android(dev.serial));
            }
        }
    }

    let mut native_driver = NativeIosDriver::discover().ok();
    if let Some(driver) = &native_driver {
        if let Ok(ios_list) = driver.list_devices() {
            for dev in ios_list {
                let matches = explicit.is_none_or(|want| same_udid(&dev.id, want));
                if matches {
                    candidates.push(AutoCandidate::IosNative(dev.id));
                }
            }
        }
    }

    if candidates.is_empty() || explicit.is_some() {
        if let Ok(wda_url) = resolve_wda_url(None) {
            if let Some(status) = probe_wda_ready(&wda_url) {
                let id = status.udid.clone().unwrap_or_else(|| wda_url.clone());
                let matches = explicit.is_none()
                    || explicit.is_some_and(|want| same_udid(&id, want) || want == wda_url);
                if matches && !candidates.iter().any(|c| same_udid(c.device_id(), &id)) {
                    candidates.push(AutoCandidate::IosWda { id, url: wda_url });
                }
            }
        }
    }

    match candidates.len() {
        0 => {
            if let Some(id) = explicit {
                Err(CliError::bad_request(
                    "device_not_found",
                    format!(
                        "device \"{id}\" not found; run `phone devices` to list connected phones"
                    ),
                ))
            } else {
                Err(CliError::runtime(
                    "device_unavailable",
                    "no connected iPhone or Android device found; run `phone doctor` or pass --cloud",
                ))
            }
        }
        1 => match candidates.remove(0) {
            AutoCandidate::Android(serial) => Ok(ResolvedLocalTarget::Android { serial }),
            AutoCandidate::IosNative(device_id) => {
                let driver = match native_driver.take() {
                    Some(d) => d,
                    None => NativeIosDriver::discover()
                        .map_err(|e| CliError::runtime("ios_driver", e))?,
                };
                Ok(ResolvedLocalTarget::IosNative { device_id, driver })
            }
            AutoCandidate::IosWda { id, url } => {
                let adapter =
                    WdaIosAdapter::new(&url).map_err(|e| CliError::runtime("ios_driver", e))?;
                Ok(ResolvedLocalTarget::IosWda {
                    device_id: id,
                    adapter,
                })
            }
        },
        n => {
            let ids: Vec<String> = candidates
                .iter()
                .map(|c| {
                    let plat = match c.platform() {
                        Platform::Ios => "ios",
                        Platform::Android => "android",
                    };
                    format!("{} ({plat})", c.device_id())
                })
                .collect();
            Err(CliError::bad_request(
                "device_required",
                format!(
                    "{n} devices connected ({}); pass --device <id> or --platform <ios|android>",
                    ids.join(", ")
                ),
            ))
        }
    }
}

pub(crate) fn with_local_engine<F>(global: &GlobalOptions, f: F) -> Result<CommandOutput, CliError>
where
    F: FnOnce(
        &mut InteractEngine<BoxedLocalBackend>,
        &mut PersistedSession,
    ) -> Result<CommandOutput, CliError>,
{
    let target = resolve_local_target(global)?;
    let platform = target.platform();
    let device_id = target.device_id().to_string();
    let session_key = global
        .session
        .clone()
        .unwrap_or_else(|| default_session_key(false, platform, &device_id));
    let sessions_dir = default_sessions_dir();
    let _lock = SessionLockGuard::acquire(&sessions_dir, &session_key)?;

    let mut session = match load_session_optional(&sessions_dir, &session_key)? {
        Some(existing)
            if !existing.cloud && existing.device == device_id && existing.platform == platform =>
        {
            existing
        }
        _ => PersistedSession {
            key: session_key.clone(),
            platform,
            device: device_id.clone(),
            cloud: false,
            cloud_task_id: None,
            seq: 0,
            snapshot: None,
        },
    };

    let backend = match target {
        ResolvedLocalTarget::Android { serial } => BoxedLocalBackend::Android(LocalAdbBackend {
            client: AdbClient::new(serial),
        }),
        ResolvedLocalTarget::IosNative { device_id, driver } => {
            BoxedLocalBackend::Ios(LocalIosBackend {
                device: Some(device_id),
                driver_name: "native",
                inner: Box::new(driver),
                wda_client: None,
            })
        }
        ResolvedLocalTarget::IosWda { device_id, adapter } => {
            let wda_client = lusor_drivers::wda::WdaClient::new(adapter.url()).ok();
            BoxedLocalBackend::Ios(LocalIosBackend {
                device: Some(device_id),
                driver_name: "wda",
                inner: Box::new(adapter),
                wda_client,
            })
        }
    };

    let mut engine = InteractEngine::new(backend);
    engine.restore_persisted(session.seq, session.snapshot.clone());

    let result = f(&mut engine, &mut session);

    session.seq = engine.seq();
    session.snapshot = engine.take_active_snapshot();
    save_session(&sessions_dir, &session)?;

    result
}

pub(crate) enum BoxedLocalBackend {
    Android(LocalAdbBackend),
    Ios(LocalIosBackend),
}

impl BoxedLocalBackend {
    pub(crate) const fn driver_name(&self) -> &'static str {
        match self {
            Self::Android(_) => "adb",
            Self::Ios(ios) => ios.driver_name,
        }
    }

    pub(crate) fn screenshot(&mut self) -> Result<Vec<u8>, CliError> {
        match self {
            Self::Android(b) => b.screenshot(),
            Self::Ios(b) => b.screenshot(),
        }
    }
}

/// Long-lived local device owner backing `phone live` on a dedicated actor thread.
pub(crate) struct LocalLiveDevice {
    device_id: String,
    driver_name: &'static str,
    engine: InteractEngine<BoxedLocalBackend>,
    last_screen_size: Option<ScreenSize>,
}

pub(crate) fn open_local_live_device(global: &GlobalOptions) -> Result<LocalLiveDevice, CliError> {
    let target = resolve_local_target(global)?;
    let device_id = target.device_id().to_string();
    let mut initial_size: Option<ScreenSize> = None;

    let backend = match target {
        ResolvedLocalTarget::Android { serial } => {
            let client = AdbClient::new(serial);
            initial_size = client.wm_size().ok();
            BoxedLocalBackend::Android(LocalAdbBackend { client })
        }
        ResolvedLocalTarget::IosNative { device_id, driver } => {
            BoxedLocalBackend::Ios(LocalIosBackend {
                device: Some(device_id),
                driver_name: "native",
                inner: Box::new(driver),
                wda_client: None,
            })
        }
        ResolvedLocalTarget::IosWda { device_id, adapter } => {
            let wda_client = lusor_drivers::wda::WdaClient::new(adapter.url()).ok();
            BoxedLocalBackend::Ios(LocalIosBackend {
                device: Some(device_id),
                driver_name: "wda",
                inner: Box::new(adapter),
                wda_client,
            })
        }
    };

    let driver_name = backend.driver_name();
    let engine = InteractEngine::new(backend);
    Ok(LocalLiveDevice {
        device_id,
        driver_name,
        engine,
        last_screen_size: initial_size,
    })
}

impl LiveDevice for LocalLiveDevice {
    fn platform(&self) -> Platform {
        self.engine.platform()
    }

    fn device_id(&self) -> &str {
        &self.device_id
    }

    fn driver_name(&self) -> &str {
        self.driver_name
    }

    fn screen_size(&self) -> Option<ScreenSize> {
        self.last_screen_size
    }

    fn capture_frame(&mut self) -> Result<Vec<u8>, CliError> {
        self.engine.backend_mut().screenshot()
    }

    fn snapshot(&mut self) -> Result<SnapshotScreen, CliError> {
        let screen = self.engine.state().map_err(map_interact_error)?;
        if let Some(size) = screen.size {
            if size.width > 0 && size.height > 0 {
                self.last_screen_size = Some(size);
            }
        }
        Ok(screen)
    }

    fn perform_action(&mut self, action: &LiveAction) -> Result<LiveActionOutcome, CliError> {
        execute_live_action_on_engine(&mut self.engine, action)
    }
}

impl RecordDevice for LocalLiveDevice {
    fn platform(&self) -> Platform {
        LiveDevice::platform(self)
    }

    fn device_id(&self) -> &str {
        LiveDevice::device_id(self)
    }

    fn driver_name(&self) -> &str {
        LiveDevice::driver_name(self)
    }

    fn snapshot(&mut self) -> Result<SnapshotScreen, CliError> {
        LiveDevice::snapshot(self)
    }

    fn capture_frame(&mut self) -> Result<Vec<u8>, CliError> {
        LiveDevice::capture_frame(self)
    }
}

impl InteractBackend for BoxedLocalBackend {
    fn platform(&self) -> Platform {
        match self {
            Self::Android(b) => b.platform(),
            Self::Ios(b) => b.platform(),
        }
    }

    fn read_screen(&mut self) -> Result<RawScreen, String> {
        match self {
            Self::Android(b) => b.read_screen(),
            Self::Ios(b) => b.read_screen(),
        }
    }

    fn tap(&mut self, point: Point) -> Result<(), String> {
        match self {
            Self::Android(b) => b.tap(point),
            Self::Ios(b) => b.tap(point),
        }
    }

    fn type_text(&mut self, text: &str, clear: bool) -> Result<(), String> {
        match self {
            Self::Android(b) => b.type_text(text, clear),
            Self::Ios(b) => b.type_text(text, clear),
        }
    }

    fn set_value(&mut self, frame: Frame, value: &str) -> Result<(), String> {
        match self {
            Self::Android(b) => b.set_value(frame, value),
            Self::Ios(b) => b.set_value(frame, value),
        }
    }

    fn swipe(&mut self, start: Point, end: Point, duration_ms: u32) -> Result<(), String> {
        match self {
            Self::Android(b) => b.swipe(start, end, duration_ms),
            Self::Ios(b) => b.swipe(start, end, duration_ms),
        }
    }

    fn key(&mut self, key: Option<&str>, key_code: Option<u32>) -> Result<(), String> {
        match self {
            Self::Android(b) => b.key(key, key_code),
            Self::Ios(b) => b.key(key, key_code),
        }
    }

    fn back(&mut self) -> Result<(), String> {
        match self {
            Self::Android(b) => b.back(),
            Self::Ios(b) => b.back(),
        }
    }

    fn home(&mut self) -> Result<(), String> {
        match self {
            Self::Android(b) => b.home(),
            Self::Ios(b) => b.home(),
        }
    }

    fn recent(&mut self) -> Result<(), String> {
        match self {
            Self::Android(b) => b.recent(),
            Self::Ios(b) => b.recent(),
        }
    }

    fn open_app(&mut self, app: &str, activity: Option<&str>) -> Result<(), String> {
        match self {
            Self::Android(b) => b.open_app(app, activity),
            Self::Ios(b) => b.open_app(app, activity),
        }
    }
}

/// Maps an [`InteractError`] into a structured [`CliError`], preserving `stale_ref` fresh screens.
#[must_use]
pub fn map_interact_error(err: InteractError) -> CliError {
    match err {
        InteractError::StaleRef(stale) => CliError::from_stale_ref(*stale),
        InteractError::InvalidRef(msg) => CliError::bad_request("invalid_ref", msg),
        InteractError::InvalidTarget(msg) => CliError::bad_request("bad_request", msg),
        InteractError::NotFound(msg) => CliError::runtime("not_found", msg),
        InteractError::AmbiguousMatch { selector, count } => CliError::bad_request(
            "ambiguous_match",
            format!("{selector} matched {count} elements; pass --index <n> or use a snapshot ref"),
        ),
        InteractError::InvalidFrame(msg) => CliError::runtime("invalid_frame", msg),
        InteractError::Unsupported(msg) => CliError::bad_request("unsupported", msg),
        InteractError::Driver(msg) => CliError::runtime("driver_error", msg),
    }
}

/// Runs `snapshot` on an [`InteractEngine`], returning compact text and JSON payloads.
///
/// # Errors
///
/// Returns [`CliError`] on driver read failure.
pub fn execute_engine_snapshot<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    interactive: bool,
) -> Result<CommandOutput, CliError> {
    execute_engine_snapshot_with_format(engine, interactive, OutputFormat::Compact, false)
}

/// Runs `snapshot` or `read` on an [`InteractEngine`] using an explicit [`OutputFormat`].
///
/// # Errors
///
/// Returns [`CliError`] on driver read failure.
pub fn execute_engine_snapshot_with_format<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    interactive: bool,
    format: OutputFormat,
    include_markdown_field: bool,
) -> Result<CommandOutput, CliError> {
    let screen: SnapshotScreen = engine.state().map_err(map_interact_error)?;
    let text = match format {
        OutputFormat::Markdown => format_snapshot_markdown(&screen, interactive),
        OutputFormat::Compact | OutputFormat::Json => format_snapshot_compact(&screen, interactive),
    };
    let mut json_val = snapshot_to_json(&screen, interactive);
    if let Value::Object(map) = &mut json_val {
        map.insert("interactive".to_string(), json!(interactive));
        map.insert("format".to_string(), json!(format.as_str()));
        if include_markdown_field || format == OutputFormat::Markdown {
            map.insert(
                "markdown".to_string(),
                json!(format_snapshot_markdown(&screen, interactive)),
            );
        }
    }
    Ok(CommandOutput::ok(text, json_val))
}

/// Runs `tap` on an [`InteractEngine`], surfacing `stale_ref` + fresh snapshot when stale.
///
/// # Errors
///
/// Returns [`CliError`] on stale ref, missing target, ambiguous match, or driver error.
pub fn execute_engine_tap<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    spec: &TapSpec,
) -> Result<CommandOutput, CliError> {
    let resolved = engine.tap(&spec.target).map_err(map_interact_error)?;
    let label = match &spec.target {
        Target::Ref { r#ref, .. } => resolved.r#ref.clone().unwrap_or_else(|| r#ref.clone()),
        Target::Coords(p) => format!("({}, {})", p.x, p.y),
        Target::Selector(sel) => format!("{} \"{}\"", sel.kind.as_str(), sel.value),
    };
    let text = format!("ok: tapped {label}");
    Ok(CommandOutput::ok(
        text,
        json!({
            "action": "tap",
            "x": resolved.point.x,
            "y": resolved.point.y,
            "ref": resolved.r#ref,
            "label": resolved.semantic_label,
        }),
    ))
}

/// Runs `type` (direct or targeted `fill`) on an [`InteractEngine`], optionally submitting with Enter.
///
/// # Errors
///
/// Returns [`CliError`] on stale ref, invalid text, or driver failure.
pub fn execute_engine_type<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    spec: &TypeSpec,
) -> Result<CommandOutput, CliError> {
    let mut target_ref: Option<String> = None;
    let mut target_label: Option<String> = None;

    if let Some(target) = &spec.target {
        let dispatch = engine
            .fill(target, &spec.text, spec.clear)
            .map_err(map_interact_error)?;
        let resolved = match dispatch {
            FillDispatch::SetValue { resolved, .. } | FillDispatch::TapAndType { resolved } => {
                resolved
            }
        };
        target_ref = resolved.r#ref;
        target_label = resolved.semantic_label;
    } else {
        engine
            .type_text(&spec.text, spec.clear)
            .map_err(map_interact_error)?;
    }

    if spec.submit {
        engine
            .key(Some("Enter"), None)
            .map_err(map_interact_error)?;
    }

    let text = if let Some(r) = &target_ref {
        format!("ok: typed into {r}")
    } else if let Some(lbl) = &target_label {
        format!("ok: typed into \"{lbl}\"")
    } else {
        "ok: typed text".to_string()
    };

    Ok(CommandOutput::ok(
        text,
        json!({
            "action": "type",
            "ref": target_ref,
            "label": target_label,
            "clear": spec.clear,
            "submit": spec.submit,
        }),
    ))
}

/// Runs `swipe` on an [`InteractEngine`].
///
/// # Errors
///
/// Returns [`CliError`] on driver failure.
pub fn execute_engine_swipe<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    spec: &SwipeSpec,
) -> Result<CommandOutput, CliError> {
    let screen = active_or_default_screen(engine);
    let (start, end, duration_ms, desc) = match spec {
        SwipeSpec::Coords {
            start,
            end,
            duration_ms,
        } => (
            *start,
            *end,
            *duration_ms,
            format!(
                "({},{})->({},{}) in {duration_ms}ms",
                start.x, start.y, end.x, end.y
            ),
        ),
        SwipeSpec::Directed {
            direction,
            duration_ms,
        } => {
            let (s, e) = swipe_points_for_direction(*direction, screen, 0.65);
            (s, e, *duration_ms, direction.as_str().to_string())
        }
    };
    engine
        .swipe(start, end, duration_ms)
        .map_err(map_interact_error)?;
    Ok(CommandOutput::ok(
        format!("ok: swiped {desc}"),
        json!({
            "action": "swipe",
            "start": { "x": start.x, "y": start.y },
            "end": { "x": end.x, "y": end.y },
            "durationMs": duration_ms,
        }),
    ))
}

/// Runs `scroll` on an [`InteractEngine`].
///
/// # Errors
///
/// Returns [`CliError`] on driver failure.
pub fn execute_engine_scroll<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    direction: Direction,
    amount: f64,
) -> Result<CommandOutput, CliError> {
    let screen = active_or_default_screen(engine);
    let (start, end) = scroll_points_for_direction(direction, screen, amount);
    engine
        .swipe(start, end, DEFAULT_SCROLL_DURATION_MS)
        .map_err(map_interact_error)?;
    Ok(CommandOutput::ok(
        format!("ok: scrolled {}", direction.as_str()),
        json!({
            "action": "scroll",
            "direction": direction.as_str(),
            "amount": amount,
            "start": { "x": start.x, "y": start.y },
            "end": { "x": end.x, "y": end.y },
        }),
    ))
}

/// Runs `press` on an [`InteractEngine`].
///
/// # Errors
///
/// Returns [`CliError`] on unsupported key or driver failure.
pub fn execute_engine_press<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    key: &str,
) -> Result<CommandOutput, CliError> {
    match key {
        "home" => engine.home().map_err(map_interact_error)?,
        "back" => engine.back().map_err(map_interact_error)?,
        "recent" => engine.recent().map_err(map_interact_error)?,
        other => engine.key(Some(other), None).map_err(map_interact_error)?,
    }
    Ok(CommandOutput::ok(
        format!("ok: pressed {key}"),
        json!({
            "action": "press",
            "key": key,
        }),
    ))
}

/// Runs `open` on an [`InteractEngine`], resolving friendly app names for the active platform.
///
/// # Errors
///
/// Returns [`CliError`] on driver failure.
pub fn execute_engine_open<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    target: &str,
) -> Result<CommandOutput, CliError> {
    let resolved = resolve_app_target(target, engine.platform());
    engine
        .open_app(&resolved, None)
        .map_err(map_interact_error)?;
    Ok(CommandOutput::ok(
        format!("ok: opened {resolved}"),
        json!({
            "action": "open",
            "target": resolved,
        }),
    ))
}

pub(crate) fn active_or_default_screen<B: InteractBackend>(
    engine: &InteractEngine<B>,
) -> ScreenSize {
    if let Some(size) = engine.active_snapshot().and_then(|s| s.size) {
        if size.width > 0 && size.height > 0 {
            return size;
        }
    }
    match engine.platform() {
        Platform::Android => DEFAULT_ANDROID_SCREEN,
        Platform::Ios => DEFAULT_IOS_SCREEN,
    }
}

/// Executes local `phone snapshot`, honoring `--format`.
///
/// # Errors
///
/// Returns [`CliError`] if device routing or UI tree capture fails.
pub fn run_local_snapshot(
    global: &GlobalOptions,
    interactive: bool,
) -> Result<CommandOutput, CliError> {
    let fmt = global.output_format();
    with_local_engine(global, |engine, _| {
        execute_engine_snapshot_with_format(engine, interactive, fmt, false)
    })
}

/// Executes local `phone read` (Markdown by default unless overridden by `--format`/`--json`).
///
/// # Errors
///
/// Returns [`CliError`] if device routing or UI tree capture fails.
pub fn run_local_read(
    global: &GlobalOptions,
    interactive: bool,
) -> Result<CommandOutput, CliError> {
    let fmt = global.read_output_format();
    with_local_engine(global, |engine, _| {
        execute_engine_snapshot_with_format(engine, interactive, fmt, true)
    })
}

/// Executes local `phone tap`.
///
/// # Errors
///
/// Returns [`CliError`] on stale ref, missing element, or driver failure.
pub fn run_local_tap(global: &GlobalOptions, spec: &TapSpec) -> Result<CommandOutput, CliError> {
    with_local_engine(global, |engine, _| execute_engine_tap(engine, spec))
}

/// Executes local `phone type`.
///
/// # Errors
///
/// Returns [`CliError`] on stale ref, missing target, or driver failure.
pub fn run_local_type(global: &GlobalOptions, spec: &TypeSpec) -> Result<CommandOutput, CliError> {
    with_local_engine(global, |engine, _| execute_engine_type(engine, spec))
}

/// Executes local `phone swipe`.
///
/// # Errors
///
/// Returns [`CliError`] on driver failure.
pub fn run_local_swipe(
    global: &GlobalOptions,
    spec: &SwipeSpec,
) -> Result<CommandOutput, CliError> {
    with_local_engine(global, |engine, _| execute_engine_swipe(engine, spec))
}

/// Executes local `phone scroll`.
///
/// # Errors
///
/// Returns [`CliError`] on driver failure.
pub fn run_local_scroll(
    global: &GlobalOptions,
    direction: Direction,
    amount: f64,
) -> Result<CommandOutput, CliError> {
    with_local_engine(global, |engine, _| {
        execute_engine_scroll(engine, direction, amount)
    })
}

/// Executes local `phone press`.
///
/// # Errors
///
/// Returns [`CliError`] on unsupported key or driver failure.
pub fn run_local_press(global: &GlobalOptions, key: &str) -> Result<CommandOutput, CliError> {
    with_local_engine(global, |engine, _| execute_engine_press(engine, key))
}

/// Executes local `phone open`.
///
/// # Errors
///
/// Returns [`CliError`] on driver failure.
pub fn run_local_open(global: &GlobalOptions, target: &str) -> Result<CommandOutput, CliError> {
    with_local_engine(global, |engine, _| execute_engine_open(engine, target))
}

/// Executes local `phone screenshot`.
///
/// # Errors
///
/// Returns [`CliError`] on device capture or file write failure.
pub fn run_local_screenshot(
    global: &GlobalOptions,
    path: Option<&str>,
    base64_flag: bool,
) -> Result<CommandOutput, CliError> {
    let target = resolve_local_target(global)?;
    let png_bytes = match target {
        ResolvedLocalTarget::Android { serial } => adb_screencap(&serial)?,
        ResolvedLocalTarget::IosNative {
            device_id,
            mut driver,
        } => driver
            .screenshot(Some(&device_id))
            .map_err(|e| CliError::runtime("screenshot_error", e))?,
        ResolvedLocalTarget::IosWda {
            device_id,
            mut adapter,
        } => adapter
            .screenshot(Some(&device_id))
            .map_err(|e| CliError::runtime("screenshot_error", e))?,
    };

    finalize_screenshot_output(&png_bytes, path, base64_flag)
}

/// Formats and optionally writes PNG screenshot bytes to disk.
///
/// # Errors
///
/// Returns [`CliError`] if writing to `path` fails.
pub fn finalize_screenshot_output(
    png_bytes: &[u8],
    path: Option<&str>,
    base64_flag: bool,
) -> Result<CommandOutput, CliError> {
    let b64 = base64_flag.then(|| encode_base64(png_bytes));
    let written_path = if let Some(dest) = path {
        write_png_file(Path::new(dest), png_bytes)?;
        Some(dest.to_string())
    } else if !base64_flag {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let auto_name = format!("phone-screenshot-{ts}.png");
        write_png_file(Path::new(&auto_name), png_bytes)?;
        Some(auto_name)
    } else {
        None
    };

    let text = match (&written_path, &b64) {
        (Some(p), None) => format!("ok: saved screenshot to {p} ({} bytes)", png_bytes.len()),
        (Some(p), Some(encoded)) => {
            format!(
                "ok: saved screenshot to {p} ({} bytes)\n{encoded}",
                png_bytes.len()
            )
        }
        (None, Some(encoded)) => encoded.clone(),
        (None, None) => format!("ok: captured screenshot ({} bytes)", png_bytes.len()),
    };

    let mut payload = serde_json::Map::new();
    payload.insert("bytes".to_string(), json!(png_bytes.len()));
    payload.insert("mimeType".to_string(), json!("image/png"));
    if let Some(p) = written_path {
        payload.insert("path".to_string(), json!(p));
    }
    if let Some(encoded) = b64 {
        payload.insert("base64".to_string(), json!(encoded));
    }
    Ok(CommandOutput::ok(text, Value::Object(payload)))
}

fn write_png_file(path: &Path, bytes: &[u8]) -> Result<(), CliError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| {
                CliError::runtime(
                    "io_error",
                    format!("failed to create directory {}: {err}", parent.display()),
                )
            })?;
        }
    }
    fs::write(path, bytes).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to write screenshot {}: {err}", path.display()),
        )
    })
}

fn adb_screencap(serial: &str) -> Result<Vec<u8>, CliError> {
    let out = Command::new("adb")
        .args(["-s", serial, "exec-out", "screencap", "-p"])
        .output()
        .map_err(|err| {
            CliError::runtime("adb_error", format!("failed to run adb screencap: {err}"))
        })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(CliError::runtime(
            "screenshot_error",
            format!("adb screencap failed: {}", stderr.trim()),
        ));
    }
    if !out.stdout.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Err(CliError::runtime(
            "screenshot_error",
            "adb screencap returned non-PNG output",
        ));
    }
    Ok(out.stdout)
}

pub(crate) fn single_quote_sh(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

pub(crate) fn adb_open_url_args(serial: Option<&str>, url: &str) -> Result<Vec<String>, String> {
    if url.contains('\0') || url.chars().any(char::is_control) {
        return Err("URL contains invalid control characters".to_string());
    }
    validate_open_url(url).map_err(|err| err.to_string())?;
    let mut args = Vec::with_capacity(if serial.is_some() { 9 } else { 7 });
    if let Some(s) = serial {
        args.push("-s".to_string());
        args.push(s.to_string());
    }
    args.extend([
        "shell".to_string(),
        "am".to_string(),
        "start".to_string(),
        "-a".to_string(),
        "android.intent.action.VIEW".to_string(),
        "-d".to_string(),
        single_quote_sh(url),
    ]);
    Ok(args)
}

fn adb_open_url(serial: Option<&str>, url: &str) -> Result<(), String> {
    let args = adb_open_url_args(serial, url)?;
    let out = Command::new("adb")
        .args(&args)
        .output()
        .map_err(|err| format!("failed to run adb am start: {err}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("adb open URL failed: {}", stderr.trim()));
    }
    Ok(())
}
