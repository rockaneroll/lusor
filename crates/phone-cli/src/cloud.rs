//! Optional `--cloud` backend routing commands to Lusor Cloud Phones.
//!
//! Uses `ureq` against Lusor Cloud's `/v1/devices` and `/v1/interact` endpoints with
//! `LUSOR_API_KEY` (or `~/.lusor/config.json`). Makes zero network calls unless `--cloud`
//! or `phone doctor cloud` is explicitly invoked.

use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use lusor_drivers::interact::{InteractElement, SnapshotScreen, Target};
use lusor_drivers::uiautomator::ScreenSize;
use lusor_format::Platform;
use serde::Deserialize;
use serde_json::{json, Value};
use url::Url;

use crate::backend::{
    finalize_screenshot_output, format_devices_compact, is_url_target, scroll_points_for_direction,
    swipe_points_for_direction, UnifiedDevice,
};
use crate::cli::{CdpAction, Direction, GlobalOptions, OutputFormat, SwipeSpec, TapSpec, TypeSpec};
use crate::output::{
    decode_base64, format_snapshot_compact, format_snapshot_markdown, snapshot_to_json, CliError,
    CommandOutput,
};
use crate::session::{
    default_session_key, default_sessions_dir, load_session_optional, save_session,
    PersistedSession, SessionLockGuard,
};

/// Default Lusor Cloud API base URL.
pub const DEFAULT_CLOUD_API_URL: &str = "https://api.lusor.ai";

/// Default Lusor Cloud device WebSocket origin used for `--cloud browser ws`.
pub const DEFAULT_CLOUD_DEVICE_URL: &str = "https://device.lusor.ai";

/// Signup and API key URL shown when `--cloud` or `doctor cloud` has no key configured.
pub const CLOUD_SIGNUP_URL: &str =
    "https://app.lusor.ai?utm_source=phone-cli&utm_medium=cli&utm_campaign=launch";

const CLOUD_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const CLOUD_POLL_TIMEOUT: Duration = Duration::from_secs(90);
const CLOUD_POLL_INTERVAL: Duration = Duration::from_millis(500);

/// Resolved Lusor Cloud API configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloudConfig {
    /// Base origin (e.g. `https://api.lusor.ai`).
    pub api_url: String,
    /// Bearer API key from `LUSOR_API_KEY` or `~/.lusor/config.json`.
    pub api_key: String,
}

/// Resolves the Lusor Cloud API base URL from `LUSOR_API_URL` (default `https://api.lusor.ai`),
/// refusing plaintext HTTP on non-loopback hosts.
///
/// # Errors
///
/// Returns [`CliError`] if `LUSOR_API_URL` is invalid or uses non-loopback HTTP.
pub fn resolve_cloud_api_url() -> Result<String, CliError> {
    let raw = std::env::var("LUSOR_API_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_CLOUD_API_URL.to_string());
    validate_cloud_api_url(&raw)
}

/// Validates a cloud API base URL, allowing `https://` everywhere and `http://` only on loopback.
///
/// # Errors
///
/// Returns [`CliError`] if the URL is malformed or sends credentials over plaintext HTTP.
pub fn validate_cloud_api_url(raw: &str) -> Result<String, CliError> {
    let parsed = Url::parse(raw).map_err(|err| {
        CliError::bad_request(
            "bad_request",
            format!("invalid LUSOR_API_URL \"{raw}\": {err}"),
        )
    })?;
    let host = parsed.host_str().unwrap_or("");
    let is_loopback = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
    match parsed.scheme() {
        "https" => Ok(raw.trim_end_matches('/').to_string()),
        "http" if is_loopback => Ok(raw.trim_end_matches('/').to_string()),
        "http" => Err(CliError::bad_request(
            "insecure_url",
            format!("refusing non-loopback HTTP LUSOR_API_URL ({raw}); use https://"),
        )),
        scheme => Err(CliError::bad_request(
            "bad_request",
            format!("unsupported LUSOR_API_URL scheme \"{scheme}\"; expected https"),
        )),
    }
}

/// Reads a Lusor API key from `LUSOR_API_KEY` or `~/.lusor/config.json`.
#[must_use]
pub fn load_cloud_api_key() -> Option<String> {
    if let Ok(raw) = std::env::var("LUSOR_API_KEY") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    let path = PathBuf::from(home).join(".lusor").join("config.json");
    let raw = fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    parsed
        .get("apiKey")
        .or_else(|| parsed.get("api_key"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

/// Resolves full [`CloudConfig`], returning an actionable `unauthorized` error with signup URL if missing.
///
/// # Errors
///
/// Returns [`CliError`] when `LUSOR_API_KEY` is missing or `LUSOR_API_URL` is invalid.
pub fn resolve_cloud_config() -> Result<CloudConfig, CliError> {
    let api_url = resolve_cloud_api_url()?;
    let Some(api_key) = load_cloud_api_key() else {
        return Err(CliError::runtime(
            "unauthorized",
            format!(
                "LUSOR_API_KEY is not set (or add apiKey to ~/.lusor/config.json). Get an API key at {CLOUD_SIGNUP_URL}"
            ),
        )
        .with_hint(format!("export LUSOR_API_KEY=<key>  # {CLOUD_SIGNUP_URL}")));
    };
    Ok(CloudConfig { api_url, api_key })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudDeviceRecord {
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    connected: bool,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    tier: Option<String>,
    #[serde(default)]
    paused: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct CloudDevicesEnvelope {
    data: Vec<CloudDeviceRecord>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudInteractStartResponse {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudInteractStatus {
    #[serde(default)]
    success: bool,
    status: String,
    #[serde(default)]
    output: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    recording_url: Option<String>,
}

fn cloud_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .timeout_global(Some(CLOUD_HTTP_TIMEOUT))
        .build()
        .new_agent()
}

/// Fetches cloud devices from `GET /v1/devices`.
///
/// # Errors
///
/// Returns [`CliError`] on auth, transport, or response parsing failures.
pub fn fetch_cloud_devices(cfg: &CloudConfig) -> Result<Vec<UnifiedDevice>, CliError> {
    let url = format!("{}/v1/devices", cfg.api_url);
    let mut resp = cloud_agent()
        .get(&url)
        .header("Authorization", &format!("Bearer {}", cfg.api_key))
        .header("Accept", "application/json")
        .call()
        .map_err(|err| {
            CliError::runtime("cloud_error", format!("GET /v1/devices failed: {err}"))
        })?;
    let status = resp.status().as_u16();
    let body = resp.body_mut().read_to_string().unwrap_or_default();
    if status == 401 || status == 403 {
        return Err(CliError::runtime(
            "unauthorized",
            format!("Lusor Cloud rejected LUSOR_API_KEY (HTTP {status}); check your key at {CLOUD_SIGNUP_URL}"),
        ));
    }
    if !(200..300).contains(&status) {
        return Err(CliError::runtime(
            "cloud_error",
            format!(
                "GET /v1/devices returned HTTP {status}: {}",
                extract_cloud_err(&body)
            ),
        ));
    }
    let parsed: CloudDevicesEnvelope = serde_json::from_str(&body).map_err(|err| {
        CliError::runtime("cloud_error", format!("invalid /v1/devices JSON: {err}"))
    })?;
    let devices = parsed
        .data
        .into_iter()
        .map(|d| {
            let platform: &'static str = match d.platform.as_deref() {
                Some("ios" | "iphone") => "ios",
                _ => "android",
            };
            let state = if d.paused == Some(true) {
                "paused".to_string()
            } else if d.connected {
                "connected".to_string()
            } else {
                "offline".to_string()
            };
            UnifiedDevice {
                id: d.id,
                platform,
                state,
                transport: d.tier.or_else(|| Some("cloud".to_string())),
                model: d.name,
                driver: "cloud".to_string(),
                recovery_hint: None,
            }
        })
        .collect();
    Ok(devices)
}

/// Runs `phone --cloud devices`.
///
/// # Errors
///
/// Returns [`CliError`] if auth or `/v1/devices` fails.
pub fn run_cloud_devices(global: &GlobalOptions) -> Result<CommandOutput, CliError> {
    let cfg = resolve_cloud_config()?;
    let mut devices = fetch_cloud_devices(&cfg)?;
    if let Some(plat) = global.platform {
        let want = match plat {
            Platform::Ios => "ios",
            Platform::Android => "android",
        };
        devices.retain(|d| d.platform == want);
    }
    let text = format_devices_compact(&devices);
    Ok(CommandOutput::ok(
        text,
        json!({
            "mode": "cloud",
            "devices": devices
        }),
    ))
}

/// Builds a `/v1/interact` `direct` action payload for a `tap` command.
#[must_use]
pub fn build_cloud_tap_action(spec: &TapSpec) -> Value {
    match &spec.target {
        Target::Ref { r#ref, seq } => {
            let mut obj = serde_json::Map::new();
            obj.insert("type".to_string(), json!("tap"));
            obj.insert("ref".to_string(), json!(r#ref));
            if let Some(s) = seq {
                obj.insert("seq".to_string(), json!(s));
            }
            Value::Object(obj)
        }
        Target::Coords(p) => json!({ "type": "tap", "x": p.x, "y": p.y }),
        Target::Selector(sel) => {
            let mut obj = serde_json::Map::new();
            obj.insert("type".to_string(), json!("tap"));
            obj.insert(sel.kind.as_str().to_string(), json!(sel.value));
            if let Some(i) = sel.index {
                obj.insert("index".to_string(), json!(i));
            }
            Value::Object(obj)
        }
    }
}

/// Builds one or more `/v1/interact` `direct` actions for a `type` command.
#[must_use]
pub fn build_cloud_type_actions(spec: &TypeSpec) -> Value {
    let primary = match &spec.target {
        Some(Target::Ref { r#ref, seq }) => {
            let mut obj = serde_json::Map::new();
            obj.insert("type".to_string(), json!("fill"));
            obj.insert("ref".to_string(), json!(r#ref));
            if let Some(s) = seq {
                obj.insert("seq".to_string(), json!(s));
            }
            obj.insert("text".to_string(), json!(spec.text));
            obj.insert("clear".to_string(), json!(spec.clear));
            Value::Object(obj)
        }
        Some(Target::Selector(sel)) => {
            let mut sel_obj = serde_json::Map::new();
            sel_obj.insert(sel.kind.as_str().to_string(), json!(sel.value));
            if let Some(i) = sel.index {
                sel_obj.insert("index".to_string(), json!(i));
            }
            json!({
                "type": "fill",
                "selector": Value::Object(sel_obj),
                "text": spec.text,
                "clear": spec.clear,
            })
        }
        Some(Target::Coords(_)) | None => json!({
            "type": "type",
            "text": spec.text,
            "clear": spec.clear,
        }),
    };

    if spec.submit {
        json!([primary, { "type": "key", "key": "Enter" }])
    } else {
        primary
    }
}

/// Builds a `/v1/interact` `direct` action for a `press` command.
///
/// # Errors
///
/// Returns [`CliError`] for keys not exposed by Cloud `direct` turns.
pub fn build_cloud_press_action(key: &str) -> Result<Value, CliError> {
    match key {
        "home" => Ok(json!({ "type": "home" })),
        "back" => Ok(json!({ "type": "back" })),
        "recent" => Ok(json!({ "type": "recent" })),
        "enter" => Ok(json!({ "type": "key", "key": "Enter" })),
        "backspace" => Ok(json!({ "type": "key", "key": "Backspace" })),
        "tab" => Ok(json!({ "type": "key", "key": "Tab" })),
        "escape" => Ok(json!({ "type": "key", "key": "Escape" })),
        "up" => Ok(json!({ "type": "key", "key": "ArrowUp" })),
        "down" => Ok(json!({ "type": "key", "key": "ArrowDown" })),
        "left" => Ok(json!({ "type": "key", "key": "ArrowLeft" })),
        "right" => Ok(json!({ "type": "key", "key": "ArrowRight" })),
        "search" => Ok(json!({ "type": "key", "key": "Search" })),
        "volume-up" => Ok(json!({ "type": "key", "keyCode": 24 })),
        "volume-down" => Ok(json!({ "type": "key", "keyCode": 25 })),
        "power" => Ok(json!({ "type": "key", "keyCode": 26 })),
        other => Err(CliError::bad_request(
            "unsupported_key",
            format!("unsupported cloud key \"{other}\""),
        )),
    }
}

/// Builds a `/v1/interact` `direct` action for an `open` command.
#[must_use]
pub fn build_cloud_open_action(target: &str) -> Value {
    if is_url_target(target) {
        json!({ "type": "openUrl", "url": target })
    } else {
        json!({ "type": "openApp", "app": target })
    }
}

/// Builds the full `POST /v1/interact` or `POST /v1/interact/{id}` request body.
#[must_use]
pub fn build_cloud_interact_body(
    device: Option<&str>,
    is_continuation: bool,
    direct: Value,
) -> Value {
    let mut obj = serde_json::Map::new();
    if !is_continuation {
        if let Some(dev) = device {
            obj.insert("device".to_string(), json!(dev));
        }
    }
    obj.insert("direct".to_string(), direct);
    Value::Object(obj)
}

/// Parses a `SnapshotScreen` out of a Cloud `/v1/interact` `output` JSON string.
#[must_use]
pub fn parse_cloud_snapshot_output(output: &str) -> Option<SnapshotScreen> {
    let parsed: Value = serde_json::from_str(output).ok()?;
    let root = parsed
        .get("screen")
        .filter(|v| v.get("elements").is_some() && v.get("seq").is_some())
        .or_else(|| {
            parsed
                .get("result")
                .and_then(|r| r.get("screen"))
                .filter(|v| v.get("elements").is_some() && v.get("seq").is_some())
        })
        .unwrap_or(&parsed);

    let seq = root.get("seq").and_then(Value::as_u64)?;
    let elems_val = root.get("elements").and_then(Value::as_array)?;
    let mut elements = Vec::with_capacity(elems_val.len());
    for item in elems_val {
        if let Ok(el) = serde_json::from_value::<InteractElement>(item.clone()) {
            elements.push(el);
        }
    }
    let size = root
        .get("size")
        .or_else(|| root.get("screen"))
        .and_then(|s| {
            let w = s.get("width")?.as_u64()?;
            let h = s.get("height")?.as_u64()?;
            Some(ScreenSize::new(
                u32::try_from(w).ok()?,
                u32::try_from(h).ok()?,
            ))
        });
    let app = root
        .get("app")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    Some(SnapshotScreen {
        seq,
        size,
        app,
        elements,
        formatted: None,
    })
}

fn dispatch_cloud_direct(
    global: &GlobalOptions,
    direct: Value,
) -> Result<(CloudInteractStatus, PersistedSession), CliError> {
    let cfg = resolve_cloud_config()?;
    let device_key = global.device.as_deref().unwrap_or("default");
    let platform = global.platform.unwrap_or(Platform::Android);
    let session_key = global
        .session
        .clone()
        .unwrap_or_else(|| default_session_key(true, platform, device_key));
    let sessions_dir = default_sessions_dir();
    let _lock = SessionLockGuard::acquire(&sessions_dir, &session_key)?;

    let mut session = match load_session_optional(&sessions_dir, &session_key)? {
        Some(existing) if existing.cloud && existing.device == device_key => existing,
        _ => PersistedSession {
            key: session_key.clone(),
            platform,
            device: device_key.to_string(),
            cloud: true,
            cloud_task_id: None,
            seq: 0,
            snapshot: None,
        },
    };

    let status = send_and_poll_interact(&cfg, global.device.as_deref(), &mut session, direct)?;

    if let Some(out) = &status.output {
        if let Some(screen) = parse_cloud_snapshot_output(out) {
            session.seq = session.seq.max(screen.seq);
            session.snapshot = Some(screen);
        }
    }
    save_session(&sessions_dir, &session)?;

    if status.status == "failed" || status.status == "cancelled" || !status.success {
        let err_msg = status
            .error
            .clone()
            .unwrap_or_else(|| format!("cloud interact turn {}", status.status));
        if let Some(out) = &status.output {
            if let Ok(parsed) = serde_json::from_str::<Value>(out) {
                let code = parsed
                    .get("code")
                    .or_else(|| parsed.get("error"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if code == "stale_ref" || err_msg.contains("stale_ref") {
                    let fresh = parse_cloud_snapshot_output(out);
                    return Err(CliError {
                        exit_code: crate::output::EXIT_RUNTIME,
                        code: "stale_ref".to_string(),
                        message: err_msg,
                        screen: fresh.map(Box::new),
                        hint: Some("reselect a ref from the fresh snapshot and retry".to_string()),
                    });
                }
            }
        }
        return Err(CliError::runtime("cloud_interact_failed", err_msg));
    }

    Ok((status, session))
}

fn send_and_poll_interact(
    cfg: &CloudConfig,
    device: Option<&str>,
    session: &mut PersistedSession,
    direct: Value,
) -> Result<CloudInteractStatus, CliError> {
    let agent = cloud_agent();
    let auth = format!("Bearer {}", cfg.api_key);
    let is_continuation = session.cloud_task_id.is_some();
    let endpoint = match &session.cloud_task_id {
        Some(task_id) => format!("{}/v1/interact/{task_id}", cfg.api_url),
        None => format!("{}/v1/interact", cfg.api_url),
    };
    let body = build_cloud_interact_body(device, is_continuation, direct.clone());

    let mut resp = agent
        .post(&endpoint)
        .header("Authorization", &auth)
        .header("Accept", "application/json")
        .send_json(&body)
        .map_err(|err| {
            CliError::runtime("cloud_error", format!("POST {endpoint} failed: {err}"))
        })?;
    let http_status = resp.status().as_u16();
    let resp_text = resp.body_mut().read_to_string().unwrap_or_default();

    if is_continuation && (http_status == 404 || http_status == 410) {
        session.cloud_task_id = None;
        return send_and_poll_interact(cfg, device, session, direct);
    }
    if http_status == 401 || http_status == 403 {
        return Err(CliError::runtime(
            "unauthorized",
            format!("Lusor Cloud rejected LUSOR_API_KEY (HTTP {http_status}); check your key at {CLOUD_SIGNUP_URL}"),
        ));
    }
    if !(200..300).contains(&http_status) {
        return Err(CliError::runtime(
            "cloud_error",
            format!(
                "POST /v1/interact returned HTTP {http_status}: {}",
                extract_cloud_err(&resp_text)
            ),
        ));
    }

    let started: CloudInteractStartResponse = serde_json::from_str(&resp_text).map_err(|err| {
        CliError::runtime(
            "cloud_error",
            format!("invalid POST /v1/interact response: {err}"),
        )
    })?;
    session.cloud_task_id = Some(started.id.clone());

    let poll_url = format!("{}/v1/interact/{}", cfg.api_url, started.id);
    let deadline = Instant::now() + CLOUD_POLL_TIMEOUT;
    loop {
        let mut poll_resp = agent
            .get(&poll_url)
            .header("Authorization", &auth)
            .header("Accept", "application/json")
            .call()
            .map_err(|err| {
                CliError::runtime("cloud_error", format!("GET /v1/interact failed: {err}"))
            })?;
        let p_status = poll_resp.status().as_u16();
        let p_body = poll_resp.body_mut().read_to_string().unwrap_or_default();
        if !(200..300).contains(&p_status) {
            return Err(CliError::runtime(
                "cloud_error",
                format!(
                    "GET /v1/interact returned HTTP {p_status}: {}",
                    extract_cloud_err(&p_body)
                ),
            ));
        }
        let parsed: CloudInteractStatus = serde_json::from_str(&p_body).map_err(|err| {
            CliError::runtime("cloud_error", format!("invalid /v1/interact status: {err}"))
        })?;
        if parsed.status != "processing" {
            return Ok(parsed);
        }
        if Instant::now() >= deadline {
            return Err(CliError::runtime(
                "timeout",
                format!("cloud interact task {} timed out", started.id),
            ));
        }
        thread::sleep(CLOUD_POLL_INTERVAL);
    }
}

/// Runs `phone --cloud snapshot` honoring `--format`.
///
/// # Errors
///
/// Returns [`CliError`] on auth or Cloud API failure.
pub fn run_cloud_snapshot(
    global: &GlobalOptions,
    interactive: bool,
) -> Result<CommandOutput, CliError> {
    run_cloud_snapshot_with_format(global, interactive, global.output_format(), false)
}

/// Runs `phone --cloud read` (Markdown by default unless overridden by `--format`/`--json`).
///
/// # Errors
///
/// Returns [`CliError`] on auth or Cloud API failure.
pub fn run_cloud_read(
    global: &GlobalOptions,
    interactive: bool,
) -> Result<CommandOutput, CliError> {
    run_cloud_snapshot_with_format(global, interactive, global.read_output_format(), true)
}

fn run_cloud_snapshot_with_format(
    global: &GlobalOptions,
    interactive: bool,
    format: OutputFormat,
    include_markdown_field: bool,
) -> Result<CommandOutput, CliError> {
    let (status, session) = dispatch_cloud_direct(global, json!({ "type": "state" }))?;
    if let Some(screen) = session.snapshot {
        let text = match format {
            OutputFormat::Markdown => format_snapshot_markdown(&screen, interactive),
            OutputFormat::Compact | OutputFormat::Json => {
                format_snapshot_compact(&screen, interactive)
            }
        };
        let mut payload = snapshot_to_json(&screen, interactive);
        if let Value::Object(map) = &mut payload {
            map.insert("mode".to_string(), json!("cloud"));
            map.insert("interactive".to_string(), json!(interactive));
            map.insert("format".to_string(), json!(format.as_str()));
            if include_markdown_field || format == OutputFormat::Markdown {
                map.insert(
                    "markdown".to_string(),
                    json!(format_snapshot_markdown(&screen, interactive)),
                );
            }
            if let Some(id) = session.cloud_task_id {
                map.insert("taskId".to_string(), json!(id));
            }
        }
        return Ok(CommandOutput::ok(text, payload));
    }
    let raw_out = status.output.unwrap_or_default();
    Ok(CommandOutput::ok(
        raw_out.clone(),
        json!({ "mode": "cloud", "output": raw_out, "taskId": session.cloud_task_id }),
    ))
}

/// Runs `phone --cloud tap`.
///
/// # Errors
///
/// Returns [`CliError`] on stale ref, auth, or Cloud API failure.
pub fn run_cloud_tap(global: &GlobalOptions, spec: &TapSpec) -> Result<CommandOutput, CliError> {
    let action = build_cloud_tap_action(spec);
    let (status, session) = dispatch_cloud_direct(global, action)?;
    let label = match &spec.target {
        Target::Ref { r#ref, .. } => r#ref.clone(),
        Target::Coords(p) => format!("({}, {})", p.x, p.y),
        Target::Selector(sel) => format!("{} \"{}\"", sel.kind.as_str(), sel.value),
    };
    Ok(CommandOutput::ok(
        format!("ok: tapped {label} (cloud)"),
        json!({
            "mode": "cloud",
            "action": "tap",
            "taskId": session.cloud_task_id,
            "recordingUrl": status.recording_url,
        }),
    ))
}

/// Runs `phone --cloud type`.
///
/// # Errors
///
/// Returns [`CliError`] on stale ref, auth, or Cloud API failure.
pub fn run_cloud_type(global: &GlobalOptions, spec: &TypeSpec) -> Result<CommandOutput, CliError> {
    let actions = build_cloud_type_actions(spec);
    let (status, session) = dispatch_cloud_direct(global, actions)?;
    Ok(CommandOutput::ok(
        "ok: typed text (cloud)",
        json!({
            "mode": "cloud",
            "action": "type",
            "clear": spec.clear,
            "submit": spec.submit,
            "taskId": session.cloud_task_id,
            "recordingUrl": status.recording_url,
        }),
    ))
}

/// Runs `phone --cloud swipe`.
///
/// # Errors
///
/// Returns [`CliError`] on auth or Cloud API failure.
pub fn run_cloud_swipe(
    global: &GlobalOptions,
    spec: &SwipeSpec,
) -> Result<CommandOutput, CliError> {
    let screen = ScreenSize::new(1080, 2400);
    let (start, end, duration_ms) = match spec {
        SwipeSpec::Coords {
            start,
            end,
            duration_ms,
        } => (*start, *end, *duration_ms),
        SwipeSpec::Directed {
            direction,
            duration_ms,
        } => {
            let (s, e) = swipe_points_for_direction(*direction, screen, 0.65);
            (s, e, *duration_ms)
        }
    };
    let action = json!({
        "type": "swipe",
        "startX": start.x,
        "startY": start.y,
        "endX": end.x,
        "endY": end.y,
        "durationMs": duration_ms,
    });
    let (_, session) = dispatch_cloud_direct(global, action)?;
    Ok(CommandOutput::ok(
        format!(
            "ok: swiped ({},{})->({},{}) (cloud)",
            start.x, start.y, end.x, end.y
        ),
        json!({
            "mode": "cloud",
            "action": "swipe",
            "start": { "x": start.x, "y": start.y },
            "end": { "x": end.x, "y": end.y },
            "durationMs": duration_ms,
            "taskId": session.cloud_task_id,
        }),
    ))
}

/// Runs `phone --cloud scroll`.
///
/// # Errors
///
/// Returns [`CliError`] on auth or Cloud API failure.
pub fn run_cloud_scroll(
    global: &GlobalOptions,
    direction: Direction,
    amount: f64,
) -> Result<CommandOutput, CliError> {
    let screen = ScreenSize::new(1080, 2400);
    let (start, end) = scroll_points_for_direction(direction, screen, amount);
    let action = json!({
        "type": "swipe",
        "startX": start.x,
        "startY": start.y,
        "endX": end.x,
        "endY": end.y,
        "durationMs": 350,
    });
    let (_, session) = dispatch_cloud_direct(global, action)?;
    Ok(CommandOutput::ok(
        format!("ok: scrolled {} (cloud)", direction.as_str()),
        json!({
            "mode": "cloud",
            "action": "scroll",
            "direction": direction.as_str(),
            "amount": amount,
            "taskId": session.cloud_task_id,
        }),
    ))
}

/// Runs `phone --cloud press`.
///
/// # Errors
///
/// Returns [`CliError`] on unsupported key, auth, or Cloud API failure.
pub fn run_cloud_press(global: &GlobalOptions, key: &str) -> Result<CommandOutput, CliError> {
    let action = build_cloud_press_action(key)?;
    let (_, session) = dispatch_cloud_direct(global, action)?;
    Ok(CommandOutput::ok(
        format!("ok: pressed {key} (cloud)"),
        json!({
            "mode": "cloud",
            "action": "press",
            "key": key,
            "taskId": session.cloud_task_id,
        }),
    ))
}

/// Runs `phone --cloud open`.
///
/// # Errors
///
/// Returns [`CliError`] on auth or Cloud API failure.
pub fn run_cloud_open(global: &GlobalOptions, target: &str) -> Result<CommandOutput, CliError> {
    let action = build_cloud_open_action(target);
    let (_, session) = dispatch_cloud_direct(global, action)?;
    Ok(CommandOutput::ok(
        format!("ok: opened {target} (cloud)"),
        json!({
            "mode": "cloud",
            "action": "open",
            "target": target,
            "taskId": session.cloud_task_id,
        }),
    ))
}

/// Runs `phone --cloud screenshot`.
///
/// # Errors
///
/// Returns [`CliError`] on auth, Cloud API, or download failure.
pub fn run_cloud_screenshot(
    global: &GlobalOptions,
    path: Option<&str>,
    base64_flag: bool,
) -> Result<CommandOutput, CliError> {
    let (status, _) = dispatch_cloud_direct(global, json!({ "type": "screenshot" }))?;
    let raw_out = status.output.unwrap_or_default();
    let parsed: Value = serde_json::from_str(&raw_out).unwrap_or(Value::String(raw_out));
    let screenshot_val = parsed
        .get("screenshot")
        .or_else(|| parsed.get("data"))
        .and_then(Value::as_str)
        .or_else(|| parsed.as_str())
        .ok_or_else(|| {
            CliError::runtime(
                "screenshot_error",
                "cloud screenshot response contained no image data",
            )
        })?;

    let png_bytes = if let Some(b64) = screenshot_val.strip_prefix("data:image/png;base64,") {
        decode_base64(b64).map_err(|e| CliError::runtime("screenshot_error", e))?
    } else if screenshot_val.starts_with("https://") || screenshot_val.starts_with("http://") {
        let mut resp = cloud_agent()
            .get(screenshot_val)
            .call()
            .map_err(|e| CliError::runtime("screenshot_error", format!("download failed: {e}")))?;
        resp.body_mut()
            .read_to_vec()
            .map_err(|e| CliError::runtime("screenshot_error", format!("read failed: {e}")))?
    } else {
        decode_base64(screenshot_val).map_err(|e| CliError::runtime("screenshot_error", e))?
    };

    finalize_screenshot_output(&png_bytes, path, base64_flag)
}

/// Builds the Lusor Cloud browser CDP WebSocket endpoint for `device_id`.
///
/// Defaults to `wss://device.lusor.ai` when `explicit_api_url` is unset (or matches
/// [`DEFAULT_CLOUD_API_URL`]), while preserving any custom `LUSOR_API_URL` origin.
#[must_use]
pub fn build_cloud_browser_ws_url(explicit_api_url: Option<&str>, device_id: &str) -> String {
    let origin = match explicit_api_url.map(|s| s.trim().trim_end_matches('/')) {
        Some(raw) if !raw.is_empty() && raw != DEFAULT_CLOUD_API_URL => raw,
        _ => DEFAULT_CLOUD_DEVICE_URL,
    };
    let ws_base = origin
        .replacen("https://", "wss://", 1)
        .replacen("http://", "ws://", 1);
    format!("{ws_base}/v1/devices/{device_id}/browser/cdp")
}

/// Runs `phone --cloud browser` (alias `phone --cloud cdp`) returning the Cloud CDP WebSocket URL.
///
/// # Errors
///
/// Returns [`CliError`] if `--device` is omitted or auth fails.
pub fn run_cloud_cdp(
    global: &GlobalOptions,
    action: &CdpAction,
) -> Result<CommandOutput, CliError> {
    let cfg = resolve_cloud_config()?;
    let device_id = global.device.as_deref().ok_or_else(|| {
        CliError::bad_request(
            "device_required",
            "pass --device <cloud-device-id> for `phone --cloud browser`",
        )
    })?;
    let explicit_env = std::env::var("LUSOR_API_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let ws_url = build_cloud_browser_ws_url(
        explicit_env.as_deref().map(|_| cfg.api_url.as_str()),
        device_id,
    );

    match action {
        CdpAction::Ws { .. } => Ok(CommandOutput::ok(
            format!("{ws_url}\nheader: Authorization: Bearer $LUSOR_API_KEY"),
            json!({
                "mode": "cloud",
                "protocol": "cdp",
                "device": device_id,
                "wsUrl": ws_url,
                "authHeader": "Authorization: Bearer $LUSOR_API_KEY",
            }),
        )),
        _ => Err(CliError::bad_request(
            "unsupported",
            format!(
                "connect directly to {ws_url} with `Authorization: Bearer $LUSOR_API_KEY` (use `phone --cloud browser ws` to print the endpoint)"
            ),
        )),
    }
}

fn extract_cloud_err(body: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = val
            .get("message")
            .or_else(|| val.get("error"))
            .and_then(Value::as_str)
        {
            return msg.to_string();
        }
    }
    body.chars().take(200).collect()
}
