//! Local screen and session recorder (`phone record`).
//!
//! Captures timestamped UI hierarchy snapshots (`seq`, `app`, `title`, canonical `k<32-hex>`
//! `screenKey`, interactive controls) and PNG keyframes (`frames/step-0001.png` + `SHA-256`)
//! into an owner-only (`0o700`) output directory with atomic `0o600` `steps.json`, optional
//! `--sanitize` PII/secret scrubbing, optional `--video` (`ffmpeg` frame stitch or Android
//! `adb screenrecord`), optional `--audio` host capture and muxing, and optional `--script`
//! (`0o700` POSIX `replay.sh`).

use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::{self, Read as _, Write as _};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStderr, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use lusor_drivers::interact::{InteractElement, SnapshotScreen};
use lusor_format::{trim_js_whitespace, Platform};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::backend::open_local_live_device;
use crate::cli::{GlobalOptions, OutputFormat, RecordSpec};
use crate::live::shell_quote_arg;
use crate::map::{
    app_map_label, check_safe_write_destination, effective_control_label, fingerprint_snapshot,
    is_scroll_or_page_container, redact_pii_and_secrets, sha256_digest, write_bytes_atomic,
    write_json_atomic,
};
use crate::output::{
    is_snapshot_element_interactive, parse_formatted_interactivity, short_role, write_stderr_line,
    CliError, CommandOutput,
};

/// Schema version written to `steps.json`.
pub const RECORDING_SCHEMA_VERSION: u32 = 1;
/// Default maximum steps captured by `phone record`.
pub const DEFAULT_RECORD_MAX_STEPS: usize = 30;
/// Minimum allowed `--max-steps`.
pub const MIN_RECORD_MAX_STEPS: usize = 1;
/// Maximum allowed `--max-steps`.
pub const MAX_RECORD_MAX_STEPS: usize = 500;
/// Default capture interval in milliseconds.
pub const DEFAULT_RECORD_INTERVAL_MS: u64 = 1000;
/// Minimum allowed `--interval-ms`.
pub const MIN_RECORD_INTERVAL_MS: u64 = 200;
/// Maximum allowed `--interval-ms`.
pub const MAX_RECORD_INTERVAL_MS: u64 = 10_000;
/// Minimum allowed `--duration-s`.
pub const MIN_RECORD_DURATION_S: u64 = 1;
/// Maximum allowed `--duration-s`.
pub const MAX_RECORD_DURATION_S: u64 = 600;

const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const FFMPEG_INSTALL_HINT: &str = "install ffmpeg (macOS: brew install ffmpeg, Debian/Ubuntu: sudo apt install ffmpeg, Windows: winget install Gyan.FFmpeg)";
const ADB_SCREENRECORD_MAX_SECS: u64 = 180;
const ADB_CLEANUP_TIMEOUT: Duration = Duration::from_secs(3);
const AUDIO_STOP_TIMEOUT: Duration = Duration::from_secs(5);
const CHILD_POLL_INTERVAL: Duration = Duration::from_millis(50);
const MAX_CAPTURED_STDERR_BYTES: usize = 8 * 1024;
const PRIOR_RECORDING_FILES: &[&str] = &["steps.json", "recording.mp4", "audio.wav", "replay.sh"];
const RECORD_LOCK_FILE: &str = ".phone-record.lock";

static MEDIA_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Device abstraction backing `phone record` for real local devices and deterministic tests.
pub trait RecordDevice {
    /// Returns the target mobile platform (`Android` or `Ios`).
    fn platform(&self) -> Platform;

    /// Returns the connected device serial, UDID, or synthetic test identifier.
    fn device_id(&self) -> &str;

    /// Returns the active driver name (`"adb"`, `"native"`, `"wda"`, ...).
    fn driver_name(&self) -> &str;

    /// Captures a fresh stamped UI hierarchy snapshot (`seq` + `e0..eN` refs).
    ///
    /// # Errors
    ///
    /// Returns [`CliError`] when reading the UI tree fails.
    fn snapshot(&mut self) -> Result<SnapshotScreen, CliError>;

    /// Captures raw PNG screenshot bytes from the device.
    ///
    /// # Errors
    ///
    /// Returns [`CliError`] when capturing the frame fails.
    fn capture_frame(&mut self) -> Result<Vec<u8>, CliError>;
}

/// Strategy for locating an external helper executable (`ffmpeg` or `adb`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum ToolResolution {
    /// Locate the executable on `PATH`.
    #[default]
    AutoPath,
    /// Use an explicit executable path.
    Explicit(PathBuf),
    /// Treat the tool as unavailable (for deterministic testing).
    Unavailable,
}

/// Host OS audio capture backend selected for `ffmpeg`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioPlatform {
    /// `macOS` `avfoundation`.
    Macos,
    /// Linux `PulseAudio` (`pulse`).
    Linux,
    /// Windows `DirectShow` (`dshow`).
    Windows,
}

impl AudioPlatform {
    /// Returns the compile-time host [`AudioPlatform`].
    #[must_use]
    pub const fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self::Macos
        }
        #[cfg(target_os = "windows")]
        {
            Self::Windows
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Self::Linux
        }
    }
}

/// Execution configuration for [`execute_record`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(clippy::struct_excessive_bools)]
pub struct RecordRunConfig {
    /// Output directory where `steps.json`, `frames/`, and optional artifacts are written.
    pub out_dir: PathBuf,
    /// Maximum steps to capture (`1..=500`).
    pub max_steps: usize,
    /// Logical capture interval in milliseconds (`200..=10000`).
    pub interval_ms: u64,
    /// Optional sleep override between steps (`None` sleeps `interval_ms`).
    pub sleep_interval: Option<Duration>,
    /// Optional maximum recording duration in seconds (`1..=600`).
    pub duration_s: Option<u64>,
    /// Record or stitch `<out>/recording.mp4`.
    pub video: bool,
    /// Record host audio into `<out>/audio.wav` (and mux when `video` is also set).
    pub audio: bool,
    /// Optional explicit audio input device name (requires `audio == true`).
    pub audio_device: Option<String>,
    /// Redact PII and secrets before writing `steps.json` and `replay.sh`.
    pub sanitize: bool,
    /// Emit `<out>/replay.sh`.
    pub script: bool,
    /// How to resolve `ffmpeg`.
    pub ffmpeg_tool: ToolResolution,
    /// How to resolve `adb`.
    pub adb_tool: ToolResolution,
}

impl RecordRunConfig {
    /// Builds a [`RecordRunConfig`] from parsed CLI flags, defaulting `--out` to
    /// `./phone-recording-<unix-ms>` when omitted.
    #[must_use]
    pub fn from_spec(spec: &RecordSpec) -> Self {
        let out_dir = spec
            .out_dir
            .as_deref()
            .map_or_else(default_record_out_dir, PathBuf::from);
        Self {
            out_dir,
            max_steps: spec.max_steps,
            interval_ms: spec.interval_ms,
            sleep_interval: None,
            duration_s: spec.duration_s,
            video: spec.video,
            audio: spec.audio,
            audio_device: spec.audio_device.clone(),
            sanitize: spec.sanitize,
            script: spec.script,
            ffmpeg_tool: ToolResolution::AutoPath,
            adb_tool: ToolResolution::AutoPath,
        }
    }
}

/// Interactive control summary stored per step inside `steps.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedControl {
    /// Generational snapshot ref (`e0`, `e1`, ...).
    pub r#ref: String,
    /// Short widget role (`button`, `input`, `password`, `switch`, ...).
    pub role: String,
    /// Native widget class name.
    pub class: String,
    /// Logical bounding box `[x, y, width, height]`.
    pub frame: [i32; 4],
    /// Semantic control label when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Raw text attribute when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Accessibility description when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    /// Resource or accessibility identifier when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub res: Option<String>,
    /// Current control value when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// Checked state when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    /// Selected state when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected: Option<bool>,
    /// Disabled state when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled: Option<bool>,
}

/// One timestamped step inside `steps.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedStep {
    /// 1-based step index.
    pub step: usize,
    /// Capture timestamp in Unix epoch milliseconds.
    pub timestamp_ms: u64,
    /// Elapsed milliseconds since recording started.
    pub elapsed_ms: u64,
    /// Monotonic snapshot generation sequence number.
    pub seq: u64,
    /// Foreground app package or bundle identifier.
    pub app: String,
    /// Extracted screen title.
    pub title: String,
    /// Canonical `k<32-hex>` screen fingerprint key from `fingerprint_snapshot`.
    pub screen_key: String,
    /// Structural layout fingerprint from `fingerprint_snapshot`.
    pub layout: String,
    /// Logical screen width in points or pixels when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_width: Option<u32>,
    /// Logical screen height in points or pixels when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_height: Option<u32>,
    /// Relative path to the saved PNG keyframe (`frames/step-0001.png`).
    pub frame_path: String,
    /// Lowercase 64-character hex `SHA-256` digest of the saved PNG frame bytes.
    pub frame_sha256: String,
    /// `true` on step 1 or whenever `screenKey` or `frameSha256` differs from the previous step.
    pub changed: bool,
    /// Interactive controls visible on this screen.
    pub controls: Vec<RecordedControl>,
}

/// Top-level `steps.json` manifest written by `phone record`.
///
/// Every file path stored inside this manifest is strictly relative to the recording output
/// directory so recordings never leak local host usernames or paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingManifest {
    /// Recording schema version (`1`).
    pub schema_version: u32,
    /// Target mobile platform (`"android"` or `"ios"`).
    pub platform: String,
    /// Connected device serial, UDID, or synthetic test identifier (redacted under `--sanitize`).
    pub device: String,
    /// Active driver name (`"adb"`, `"native"`, `"wda"`, ...).
    pub driver: String,
    /// Recording start time in Unix epoch milliseconds.
    pub started_at_ms: u64,
    /// Total elapsed recording duration in milliseconds.
    pub duration_ms: u64,
    /// Configured capture interval in milliseconds.
    pub interval_ms: u64,
    /// Whether PII and secret sanitization was applied before writing artifacts.
    pub sanitized: bool,
    /// Total number of recorded steps.
    pub steps_recorded: usize,
    /// Number of steps where `screenKey` or `frameSha256` changed from the previous step.
    pub changed_steps: usize,
    /// Number of distinct `screenKey` values observed during the recording.
    pub unique_screens: usize,
    /// Relative path to recorded video (`"recording.mp4"`) when `--video` was enabled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_path: Option<String>,
    /// Relative path to recorded audio (`"audio.wav"`) when `--audio` was enabled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_path: Option<String>,
    /// Relative path to replay script (`"replay.sh"`) when `--script` was enabled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_path: Option<String>,
    /// Ordered list of timestamped captured steps.
    pub steps: Vec<RecordedStep>,
}

/// Result returned by [`execute_record`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordOutcome {
    /// Normalized recording output directory path.
    pub out_dir: PathBuf,
    /// Path to the written `steps.json` manifest.
    pub manifest_path: PathBuf,
    /// Path to `<out>/recording.mp4` when generated.
    pub video_path: Option<PathBuf>,
    /// Path to `<out>/audio.wav` when generated.
    pub audio_path: Option<PathBuf>,
    /// Path to `<out>/replay.sh` when generated.
    pub script_path: Option<PathBuf>,
    /// Written recording manifest.
    pub manifest: RecordingManifest,
}

/// Validates `--max-steps` is within `1..=500`.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when outside `1..=500`.
pub fn validate_record_max_steps(max_steps: usize) -> Result<(), CliError> {
    if (MIN_RECORD_MAX_STEPS..=MAX_RECORD_MAX_STEPS).contains(&max_steps) {
        Ok(())
    } else {
        Err(CliError::bad_request(
            "bad_request",
            format!(
                "--max-steps must be an integer between {MIN_RECORD_MAX_STEPS} and {MAX_RECORD_MAX_STEPS}"
            ),
        ))
    }
}

/// Validates `--interval-ms` is within `200..=10000`.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when outside `200..=10000`.
pub fn validate_record_interval_ms(interval_ms: u64) -> Result<(), CliError> {
    if (MIN_RECORD_INTERVAL_MS..=MAX_RECORD_INTERVAL_MS).contains(&interval_ms) {
        Ok(())
    } else {
        Err(CliError::bad_request(
            "bad_request",
            format!(
                "--interval-ms must be an integer between {MIN_RECORD_INTERVAL_MS} and {MAX_RECORD_INTERVAL_MS}"
            ),
        ))
    }
}

/// Validates `--duration-s` is within `1..=600`.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when outside `1..=600`.
pub fn validate_record_duration_s(duration_s: u64) -> Result<(), CliError> {
    if (MIN_RECORD_DURATION_S..=MAX_RECORD_DURATION_S).contains(&duration_s) {
        Ok(())
    } else {
        Err(CliError::bad_request(
            "bad_request",
            format!(
                "--duration-s must be an integer between {MIN_RECORD_DURATION_S} and {MAX_RECORD_DURATION_S}"
            ),
        ))
    }
}

/// Validates `--out` is non-empty and free of NUL or control characters.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when empty or containing control characters.
pub fn validate_record_out_dir(raw: &str) -> Result<(), CliError> {
    if raw.trim().is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "--out requires a non-empty directory path",
        ));
    }
    if raw.contains('\0') || raw.chars().any(char::is_control) {
        return Err(CliError::bad_request(
            "bad_request",
            "--out must not contain NUL or control characters",
        ));
    }
    Ok(())
}

/// Validates `--audio-device` is non-empty, free of control characters, and does not begin with
/// `-` (preventing `ffmpeg` option injection).
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when invalid or unsafe.
pub fn validate_record_audio_device(raw: &str) -> Result<(), CliError> {
    if raw.trim().is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "--audio-device requires a non-empty device name",
        ));
    }
    if raw.contains('\0') || raw.chars().any(char::is_control) {
        return Err(CliError::bad_request(
            "bad_request",
            "--audio-device must not contain NUL or control characters",
        ));
    }
    if raw.starts_with('-') || raw.trim_start().starts_with('-') {
        return Err(CliError::bad_request(
            "bad_request",
            "--audio-device must not start with '-'",
        ));
    }
    Ok(())
}

/// Executes `phone record` against a connected local iPhone or Android device.
///
/// Rejects `--cloud` with exit-2 `unsupported_mode` pointing callers to Lusor Cloud replays.
///
/// # Errors
///
/// Returns [`CliError`] on `--cloud`, invalid options, missing `ffmpeg`/`adb`, unsafe output
/// paths, or device capture failures.
pub fn run_record(global: &GlobalOptions, spec: &RecordSpec) -> Result<CommandOutput, CliError> {
    if global.cloud {
        return Err(CliError::bad_request(
            "unsupported_mode",
            "`phone record` records local connected iOS and Android devices; for Lusor Cloud Phones, use Lusor Cloud replays in the Lusor dashboard",
        ));
    }

    let config = RecordRunConfig::from_spec(spec);
    validate_record_config(&config)?;

    let mut device = open_local_live_device(global)?;
    let outcome = execute_record(&mut device, &config)?;
    Ok(format_record_output(&outcome, global.output_format()))
}

/// Runs the recording session against any [`RecordDevice`] implementation.
///
/// Validates options, checks required external media tools upfront before capturing any steps,
/// prepares safe `0o700` output directories, records timestamped snapshots and `0o600` PNG
/// keyframes, applies optional `--sanitize` scrubbing, writes optional video/audio/replay
/// artifacts, and atomically writes `0o600` `steps.json`.
///
/// # Errors
///
/// Returns [`CliError`] on invalid options, missing dependencies (`missing_dependency`),
/// concurrent output lock contention (`output_busy`), existing recording artifacts
/// (`output_exists`), symlink or directory safety errors (`unsafe_path`), media capture errors,
/// or device failures.
pub fn execute_record<D: RecordDevice>(
    device: &mut D,
    config: &RecordRunConfig,
) -> Result<RecordOutcome, CliError> {
    validate_record_config(config)?;
    let media_plan = resolve_media_plan(config, device.platform())?;
    let (clean_out, _dir_lock) = prepare_output_directories(&config.out_dir, config)?;
    let frames_dir = clean_out.join("frames");

    let platform_str = match device.platform() {
        Platform::Android => "android",
        Platform::Ios => "ios",
    };
    let device_label = if config.sanitize {
        sanitize_record_text(device.device_id())
    } else {
        device.device_id().to_string()
    };
    let driver_label = device.driver_name().to_string();

    let started_at_ms = unix_now_ms();
    let started_instant = Instant::now();

    let adb_session = match &media_plan.video {
        VideoStrategy::AdbScreenrecord { adb } => Some(AdbScreenrecordSession::start(
            adb,
            device.device_id(),
            estimate_recording_secs(config).clamp(1, ADB_SCREENRECORD_MAX_SECS),
            started_at_ms,
        )?),
        VideoStrategy::None | VideoStrategy::FfmpegFrames { .. } => None,
    };

    let audio_session = match &media_plan.audio_ffmpeg {
        Some(ffmpeg) => Some(AudioCaptureSession::start(
            ffmpeg,
            AudioPlatform::current(),
            config.audio_device.as_deref(),
            estimate_audio_cap_secs(config),
            &clean_out,
        )?),
        None => None,
    };

    let capture = run_capture_loop(
        device,
        config,
        &clean_out,
        &frames_dir,
        started_instant,
        &CaptureMeta {
            platform: platform_str,
            device: &device_label,
            driver: &driver_label,
            started_at_ms,
        },
    )?;

    let audio_path = match audio_session {
        Some(session) => Some(session.finish(&clean_out)?),
        None => None,
    };

    let video_path = match (adb_session, &media_plan.video) {
        (Some(session), _) => Some(session.finish_and_pull(&clean_out)?),
        (None, VideoStrategy::FfmpegFrames { ffmpeg }) => Some(stitch_frames_with_ffmpeg(
            ffmpeg,
            &frames_dir,
            config.interval_ms,
            capture.steps.len(),
            audio_path.as_deref(),
            &clean_out,
        )?),
        (None, VideoStrategy::None | VideoStrategy::AdbScreenrecord { .. }) => None,
    };

    let duration_ms = u64::try_from(started_instant.elapsed().as_millis()).unwrap_or(u64::MAX);
    let manifest = RecordingManifest {
        schema_version: RECORDING_SCHEMA_VERSION,
        platform: platform_str.to_string(),
        device: device_label,
        driver: driver_label,
        started_at_ms,
        duration_ms,
        interval_ms: config.interval_ms,
        sanitized: config.sanitize,
        steps_recorded: capture.steps.len(),
        changed_steps: capture.changed_steps,
        unique_screens: capture.unique_screens,
        video_path: video_path.as_ref().map(|_| "recording.mp4".to_string()),
        audio_path: audio_path.as_ref().map(|_| "audio.wav".to_string()),
        script_path: config.script.then(|| "replay.sh".to_string()),
        steps: capture.steps,
    };

    let script_path = if config.script {
        let dest = clean_out.join("replay.sh");
        let script_text = render_replay_script(&manifest);
        write_bytes_atomic(&dest, script_text.as_bytes(), 0o700)?;
        Some(dest)
    } else {
        None
    };

    let manifest_path = clean_out.join("steps.json");
    write_json_atomic(&manifest_path, &manifest)?;

    Ok(RecordOutcome {
        out_dir: clean_out,
        manifest_path,
        video_path,
        audio_path,
        script_path,
        manifest,
    })
}

struct CaptureMeta<'a> {
    platform: &'a str,
    device: &'a str,
    driver: &'a str,
    started_at_ms: u64,
}

struct CaptureResult {
    steps: Vec<RecordedStep>,
    changed_steps: usize,
    unique_screens: usize,
}

fn run_capture_loop<D: RecordDevice>(
    device: &mut D,
    config: &RecordRunConfig,
    out_dir: &Path,
    frames_dir: &Path,
    started_instant: Instant,
    meta: &CaptureMeta<'_>,
) -> Result<CaptureResult, CliError> {
    let sleep_step = config
        .sleep_interval
        .unwrap_or_else(|| Duration::from_millis(config.interval_ms));
    let duration_limit = config.duration_s.map(Duration::from_secs);
    let manifest_path = out_dir.join("steps.json");

    let mut steps: Vec<RecordedStep> = Vec::with_capacity(config.max_steps.min(64));
    let mut unique_keys: HashSet<String> = HashSet::new();
    let mut changed_steps = 0usize;
    let mut prev_key: Option<String> = None;
    let mut prev_sha: Option<String> = None;

    for step_num in 1..=config.max_steps {
        if step_num > 1
            && !wait_for_next_tick(step_num, sleep_step, duration_limit, started_instant)
        {
            break;
        }

        let step = capture_one_step(
            device,
            step_num,
            frames_dir,
            started_instant,
            config.sanitize,
            prev_key.as_deref(),
            prev_sha.as_deref(),
        )?;

        if step.changed {
            changed_steps += 1;
        }
        unique_keys.insert(step.screen_key.clone());
        prev_key = Some(step.screen_key.clone());
        prev_sha = Some(step.frame_sha256.clone());
        let elapsed_ms = step.elapsed_ms;
        steps.push(step);

        // Flush an incremental checkpoint so interrupting a long run leaves a valid manifest.
        let checkpoint = RecordingManifest {
            schema_version: RECORDING_SCHEMA_VERSION,
            platform: meta.platform.to_string(),
            device: meta.device.to_string(),
            driver: meta.driver.to_string(),
            started_at_ms: meta.started_at_ms,
            duration_ms: elapsed_ms,
            interval_ms: config.interval_ms,
            sanitized: config.sanitize,
            steps_recorded: steps.len(),
            changed_steps,
            unique_screens: unique_keys.len(),
            video_path: None,
            audio_path: None,
            script_path: None,
            steps: steps.clone(),
        };
        write_json_atomic(&manifest_path, &checkpoint)?;
    }

    Ok(CaptureResult {
        steps,
        changed_steps,
        unique_screens: unique_keys.len(),
    })
}

fn wait_for_next_tick(
    step_num: usize,
    sleep_step: Duration,
    duration_limit: Option<Duration>,
    started_instant: Instant,
) -> bool {
    let elapsed = started_instant.elapsed();
    if duration_limit.is_some_and(|limit| elapsed >= limit) {
        return false;
    }
    let tick_index = u32::try_from(step_num - 1).unwrap_or(u32::MAX);
    let target_offset = sleep_step.saturating_mul(tick_index);
    if duration_limit.is_some_and(|limit| target_offset >= limit) {
        return false;
    }
    let wait = target_offset.saturating_sub(elapsed);
    if !wait.is_zero() {
        thread::sleep(wait);
    }
    duration_limit.is_none_or(|limit| started_instant.elapsed() < limit)
}

fn capture_one_step<D: RecordDevice>(
    device: &mut D,
    step_num: usize,
    frames_dir: &Path,
    started_instant: Instant,
    sanitize: bool,
    prev_key: Option<&str>,
    prev_sha: Option<&str>,
) -> Result<RecordedStep, CliError> {
    let raw_snap = device.snapshot()?;
    let png_bytes = device.capture_frame()?;
    if !png_bytes.starts_with(&PNG_MAGIC) {
        return Err(CliError::runtime(
            "screenshot_error",
            "device returned non-PNG frame bytes",
        ));
    }

    let timestamp_ms = unix_now_ms();
    let elapsed_ms = u64::try_from(started_instant.elapsed().as_millis()).unwrap_or(u64::MAX);
    let effective_snap = if sanitize {
        sanitize_snapshot(&raw_snap)
    } else {
        raw_snap
    };

    let fp = fingerprint_snapshot(&effective_snap);
    let controls = extract_recorded_controls(&effective_snap, sanitize);
    let frame_rel = format!("frames/step-{step_num:04}.png");
    let frame_abs = frames_dir.join(format!("step-{step_num:04}.png"));
    write_bytes_atomic(&frame_abs, &png_bytes, 0o600)?;

    let frame_sha256 = sha256_hex_lower(&png_bytes);
    let changed = step_num == 1
        || prev_key != Some(fp.key.as_str())
        || prev_sha != Some(frame_sha256.as_str());

    let (screen_width, screen_height) = match effective_snap.size {
        Some(sz) if sz.width > 0 && sz.height > 0 => (Some(sz.width), Some(sz.height)),
        _ => (None, None),
    };

    Ok(RecordedStep {
        step: step_num,
        timestamp_ms,
        elapsed_ms,
        seq: effective_snap.seq,
        app: fp.app,
        title: fp.title,
        screen_key: fp.key,
        layout: fp.layout,
        screen_width,
        screen_height,
        frame_path: frame_rel,
        frame_sha256,
        changed,
        controls,
    })
}

fn validate_record_config(config: &RecordRunConfig) -> Result<(), CliError> {
    let out_raw = config
        .out_dir
        .to_str()
        .ok_or_else(|| CliError::bad_request("bad_request", "--out path must be valid UTF-8"))?;
    validate_record_out_dir(out_raw)?;
    validate_record_max_steps(config.max_steps)?;
    validate_record_interval_ms(config.interval_ms)?;
    if let Some(secs) = config.duration_s {
        validate_record_duration_s(secs)?;
    }
    if let Some(dev) = config.audio_device.as_deref() {
        if !config.audio {
            return Err(CliError::bad_request(
                "bad_request",
                "--audio-device requires --audio",
            ));
        }
        validate_record_audio_device(dev)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Output directory and atomic media temp-file safety
// ---------------------------------------------------------------------------

fn default_record_out_dir() -> PathBuf {
    PathBuf::from(format!("./phone-recording-{}", unix_now_ms()))
}

fn normalize_clean_path(path: &Path) -> PathBuf {
    let mut clean = PathBuf::new();
    for comp in path.components() {
        clean.push(comp.as_os_str());
    }
    if clean.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        clean
    }
}

#[cfg(target_os = "macos")]
fn is_macos_system_dir_symlink(prefix: &Path) -> bool {
    matches!(prefix.to_str(), Some("/var" | "/tmp" | "/etc"))
        && fs::metadata(prefix).is_ok_and(|m| m.is_dir())
}

#[cfg(not(target_os = "macos"))]
fn is_macos_system_dir_symlink(_prefix: &Path) -> bool {
    false
}

fn try_create_dir_0700(path: &Path) -> Result<bool, CliError> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => return Ok(false),
        Err(err) => {
            return Err(CliError::runtime(
                "io_error",
                format!("failed to create directory {}: {err}", path.display()),
            ));
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!(
                    "failed to set 0700 permissions on directory {}: {err}",
                    path.display()
                ),
            )
        })?;
    }
    Ok(true)
}

fn create_dir_0700(path: &Path) -> Result<(), CliError> {
    if !try_create_dir_0700(path)? {
        return Err(CliError::runtime(
            "io_error",
            format!("directory already exists: {}", path.display()),
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn check_private_dir_mode(path: &Path, meta: &fs::Metadata, label: &str) -> Result<(), CliError> {
    use std::os::unix::fs::PermissionsExt as _;

    let mode = meta.permissions().mode() & 0o777;
    if mode & 0o077 != 0 {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "{label} {} is accessible by group or others (mode {mode:04o}); chmod 0700 or choose a fresh --out directory",
                path.display()
            ),
        ));
    }
    Ok(())
}

#[cfg(not(unix))]
fn check_private_dir_mode(
    _path: &Path,
    _meta: &fs::Metadata,
    _label: &str,
) -> Result<(), CliError> {
    Ok(())
}

fn check_existing_path_components(comps: &[Component<'_>]) -> Result<(), CliError> {
    let last_idx = comps.len().saturating_sub(1);
    let mut prefix = PathBuf::new();

    for (idx, comp) in comps.iter().enumerate() {
        prefix.push(comp.as_os_str());
        match comp {
            Component::Prefix(_) | Component::RootDir | Component::CurDir => {}
            Component::ParentDir => {
                if let Ok(meta) = fs::symlink_metadata(&prefix) {
                    if !meta.is_dir() {
                        return Err(CliError::bad_request(
                            "unsafe_path",
                            format!(
                                "output path ancestor is not a directory: {}",
                                prefix.display()
                            ),
                        ));
                    }
                }
            }
            Component::Normal(_) => match fs::symlink_metadata(&prefix) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        if idx == last_idx || !is_macos_system_dir_symlink(&prefix) {
                            return Err(CliError::bad_request(
                                "unsafe_path",
                                format!(
                                    "refusing symbolic link in output path: {}",
                                    prefix.display()
                                ),
                            ));
                        }
                    } else if !meta.is_dir() {
                        return Err(CliError::bad_request(
                            "unsafe_path",
                            format!(
                                "output path component is not a directory: {}",
                                prefix.display()
                            ),
                        ));
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::NotFound => break,
                Err(err) => {
                    return Err(CliError::runtime(
                        "io_error",
                        format!("failed to inspect output path {}: {err}", prefix.display()),
                    ));
                }
            },
        }
    }
    Ok(())
}

fn inspect_existing_frames_dir(frames_dir: &Path) -> Result<bool, CliError> {
    let frames_meta = match fs::symlink_metadata(frames_dir) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => {
            return Err(CliError::runtime(
                "io_error",
                format!(
                    "failed to inspect frames directory {}: {err}",
                    frames_dir.display()
                ),
            ));
        }
    };
    if frames_meta.file_type().is_symlink() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "refusing symbolic link frames directory: {}",
                frames_dir.display()
            ),
        ));
    }
    if !frames_meta.is_dir() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("frames path is not a directory: {}", frames_dir.display()),
        ));
    }
    check_private_dir_mode(frames_dir, &frames_meta, "frames directory")?;

    let entries = fs::read_dir(frames_dir).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!(
                "failed to read frames directory {}: {err}",
                frames_dir.display()
            ),
        )
    })?;
    let mut has_entries = false;
    for entry_res in entries {
        let entry = entry_res.map_err(|err| {
            CliError::runtime(
                "io_error",
                format!(
                    "failed to read entry in frames directory {}: {err}",
                    frames_dir.display()
                ),
            )
        })?;
        let file_type = entry.file_type().map_err(|err| {
            CliError::runtime(
                "io_error",
                format!(
                    "failed to inspect frames entry {}: {err}",
                    entry.path().display()
                ),
            )
        })?;
        if file_type.is_symlink() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!(
                    "refusing symbolic link in frames directory: {}",
                    entry.path().display()
                ),
            ));
        }
        has_entries = true;
    }
    Ok(has_entries)
}

fn inspect_existing_output_dir(clean: &Path) -> Result<(), CliError> {
    let out_meta = match fs::symlink_metadata(clean) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => {
            return Err(CliError::runtime(
                "io_error",
                format!(
                    "failed to inspect output directory {}: {err}",
                    clean.display()
                ),
            ));
        }
    };
    if out_meta.file_type().is_symlink() || !out_meta.is_dir() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "output directory must be a real directory, not a symlink: {}",
                clean.display()
            ),
        ));
    }
    check_private_dir_mode(clean, &out_meta, "output directory")?;

    let mut has_prior_artifacts = false;
    for name in PRIOR_RECORDING_FILES {
        let candidate = clean.join(name);
        match fs::symlink_metadata(&candidate) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(CliError::bad_request(
                        "unsafe_path",
                        format!(
                            "refusing symbolic link at output destination: {}",
                            candidate.display()
                        ),
                    ));
                }
                has_prior_artifacts = true;
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(CliError::runtime(
                    "io_error",
                    format!(
                        "failed to inspect output destination {}: {err}",
                        candidate.display()
                    ),
                ));
            }
        }
    }

    if inspect_existing_frames_dir(&clean.join("frames"))? {
        has_prior_artifacts = true;
    }

    if has_prior_artifacts {
        return Err(CliError::bad_request(
            "output_exists",
            "output directory already contains recording artifacts; choose a fresh --out directory",
        ));
    }

    Ok(())
}

struct RecordDirLock {
    path: PathBuf,
}

impl RecordDirLock {
    fn acquire(out_dir: &Path) -> Result<Self, CliError> {
        let path = out_dir.join(RECORD_LOCK_FILE);
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        let mut file = opts.open(&path).map_err(|err| {
            if err.kind() == io::ErrorKind::AlreadyExists {
                CliError::bad_request(
                    "output_busy",
                    "output directory is already claimed by another phone record run",
                )
            } else {
                CliError::runtime(
                    "io_error",
                    format!("failed to create output lock {}: {err}", path.display()),
                )
            }
        })?;
        let lock = Self { path };
        let _ = writeln!(file, "pid={}", std::process::id());
        drop(file);
        Ok(lock)
    }
}

impl Drop for RecordDirLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn prepare_output_directories(
    out_dir: &Path,
    config: &RecordRunConfig,
) -> Result<(PathBuf, RecordDirLock), CliError> {
    let clean = normalize_clean_path(out_dir);
    let comps: Vec<Component<'_>> = clean.components().collect();

    check_existing_path_components(&comps)?;

    let last_idx = comps.len().saturating_sub(1);
    let mut prefix = PathBuf::new();
    for (idx, comp) in comps.iter().enumerate() {
        prefix.push(comp.as_os_str());
        match comp {
            Component::Prefix(_) | Component::RootDir | Component::CurDir => {}
            Component::ParentDir => {
                if let Ok(meta) = fs::symlink_metadata(&prefix) {
                    if !meta.is_dir() {
                        return Err(CliError::bad_request(
                            "unsafe_path",
                            format!(
                                "output path ancestor is not a directory: {}",
                                prefix.display()
                            ),
                        ));
                    }
                }
            }
            Component::Normal(_) => {
                ensure_safe_dir_component(&prefix, idx == last_idx)?;
            }
        }
    }

    let out_meta = fs::symlink_metadata(&clean).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!(
                "failed to inspect output directory {}: {err}",
                clean.display()
            ),
        )
    })?;
    if out_meta.file_type().is_symlink() || !out_meta.is_dir() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "output directory must be a real directory, not a symlink: {}",
                clean.display()
            ),
        ));
    }
    check_private_dir_mode(&clean, &out_meta, "output directory")?;

    // INVARIANT: claim the exclusive directory lock before inspecting prior artifacts or creating
    // `frames/` so concurrent recorders cannot race on an existing empty private `--out` directory.
    let lock = RecordDirLock::acquire(&clean)?;

    inspect_existing_output_dir(&clean)?;
    ensure_frames_dir(&clean.join("frames"))?;

    check_safe_write_destination(&clean.join("steps.json"))?;
    if config.script {
        check_safe_write_destination(&clean.join("replay.sh"))?;
    }
    if config.video {
        check_safe_write_destination(&clean.join("recording.mp4"))?;
    }
    if config.audio {
        check_safe_write_destination(&clean.join("audio.wav"))?;
    }

    Ok((clean, lock))
}

fn validate_existing_dir_component(
    prefix: &Path,
    meta: &fs::Metadata,
    is_final: bool,
) -> Result<(), CliError> {
    if meta.file_type().is_symlink() {
        if is_final || !is_macos_system_dir_symlink(prefix) {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!(
                    "refusing symbolic link in output path: {}",
                    prefix.display()
                ),
            ));
        }
    } else if !meta.is_dir() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "output path component is not a directory: {}",
                prefix.display()
            ),
        ));
    }
    Ok(())
}

fn ensure_safe_dir_component(prefix: &Path, is_final: bool) -> Result<(), CliError> {
    match fs::symlink_metadata(prefix) {
        Ok(meta) => validate_existing_dir_component(prefix, &meta, is_final),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            if !try_create_dir_0700(prefix)? {
                let meta = fs::symlink_metadata(prefix).map_err(|meta_err| {
                    CliError::runtime(
                        "io_error",
                        format!(
                            "failed to inspect output path {}: {meta_err}",
                            prefix.display()
                        ),
                    )
                })?;
                validate_existing_dir_component(prefix, &meta, is_final)?;
            }
            Ok(())
        }
        Err(err) => Err(CliError::runtime(
            "io_error",
            format!("failed to inspect output path {}: {err}", prefix.display()),
        )),
    }
}

fn ensure_frames_dir(frames_dir: &Path) -> Result<(), CliError> {
    match fs::symlink_metadata(frames_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    format!(
                        "refusing symbolic link frames directory: {}",
                        frames_dir.display()
                    ),
                ));
            }
            if !meta.is_dir() {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    format!("frames path is not a directory: {}", frames_dir.display()),
                ));
            }
            check_private_dir_mode(frames_dir, &meta, "frames directory")?;
            Ok(())
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => create_dir_0700(frames_dir),
        Err(err) => Err(CliError::runtime(
            "io_error",
            format!(
                "failed to inspect frames directory {}: {err}",
                frames_dir.display()
            ),
        )),
    }
}

struct AtomicMediaTemp {
    path: PathBuf,
    committed: bool,
}

impl AtomicMediaTemp {
    fn create(dir: &Path, stem: &str, ext: &str) -> Result<Self, CliError> {
        let seq = MEDIA_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = dir.join(format!(".{stem}.tmp.{}.{seq}.{ext}", std::process::id()));
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        let file = opts.open(&path).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to create temp media file {}: {err}", path.display()),
            )
        })?;
        drop(file);
        Ok(Self {
            path,
            committed: false,
        })
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn commit(mut self, dest: &Path) -> Result<PathBuf, CliError> {
        let meta = fs::symlink_metadata(&self.path).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!(
                    "missing recorded media output {}: {err}",
                    self.path.display()
                ),
            )
        })?;
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() == 0 {
            return Err(CliError::runtime(
                "media_error",
                format!(
                    "recorded media file {} is empty or invalid",
                    self.path.display()
                ),
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600)).map_err(|err| {
                CliError::runtime(
                    "io_error",
                    format!(
                        "failed to set 0600 permissions on {}: {err}",
                        self.path.display()
                    ),
                )
            })?;
        }
        check_safe_write_destination(dest)?;
        fs::rename(&self.path, dest).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to move media file to {}: {err}", dest.display()),
            )
        })?;
        self.committed = true;
        Ok(dest.to_path_buf())
    }
}

impl Drop for AtomicMediaTemp {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

// ---------------------------------------------------------------------------
// Sanitization (reusing map::redact_pii_and_secrets + password field scrubbing)
// ---------------------------------------------------------------------------

/// Redacts PII, secrets, SSNs, and inline `password=` / `passcode=` values from `input`.
#[must_use]
pub fn sanitize_record_text(input: &str) -> String {
    let (redacted, _) = redact_pii_and_secrets(input);
    redact_inline_password_values(&redacted)
}

fn is_single_redacted_placeholder(s: &str) -> bool {
    s.strip_prefix("[redacted-")
        .and_then(|rest| rest.strip_suffix(']'))
        .is_some_and(|tag| {
            !tag.is_empty() && tag.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
        })
}

struct PasswordKeyPrefix {
    after_sep: usize,
    quoted_key: bool,
}

const fn is_inline_whitespace(b: u8) -> bool {
    matches!(b, b' ' | b'\t')
}

const fn is_json_whitespace(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

fn match_password_key_prefix(bytes: &[u8], i: usize) -> Option<PasswordKeyPrefix> {
    const KEYS: &[&str] = &["password", "passwd", "passcode"];
    let len = bytes.len();
    if i >= len {
        return None;
    }
    let at_boundary = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
    if !at_boundary {
        return None;
    }

    let quoted_key = matches!(bytes[i], b'"' | b'\'');
    let key_end = if quoted_key {
        let quote = bytes[i];
        let mut matched_end = None;
        for &key in KEYS {
            let klen = key.len();
            if i + 1 + klen < len
                && bytes[i + 1..i + 1 + klen].eq_ignore_ascii_case(key.as_bytes())
                && bytes[i + 1 + klen] == quote
            {
                matched_end = Some(i + 1 + klen + 1);
                break;
            }
        }
        matched_end?
    } else {
        let mut matched_end = None;
        for &key in KEYS {
            let klen = key.len();
            if i + klen < len && bytes[i..i + klen].eq_ignore_ascii_case(key.as_bytes()) {
                matched_end = Some(i + klen);
                break;
            }
        }
        matched_end?
    };

    let skip_ws: fn(u8) -> bool = if quoted_key {
        is_json_whitespace
    } else {
        is_inline_whitespace
    };
    let mut sep_pos = key_end;
    while sep_pos < len && skip_ws(bytes[sep_pos]) {
        sep_pos += 1;
    }
    if sep_pos < len && matches!(bytes[sep_pos], b'=' | b':') {
        Some(PasswordKeyPrefix {
            after_sep: sep_pos + 1,
            quoted_key,
        })
    } else {
        None
    }
}

fn redact_inline_password_values(input: &str) -> String {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0usize;

    while i < len {
        if let Some(prefix) = match_password_key_prefix(bytes, i) {
            let skip_ws: fn(u8) -> bool = if prefix.quoted_key {
                is_json_whitespace
            } else {
                is_inline_whitespace
            };
            let mut val_start = prefix.after_sep;
            while val_start < len && skip_ws(bytes[val_start]) {
                val_start += 1;
            }

            if val_start < len && matches!(bytes[val_start], b'"' | b'\'') {
                let val_quote = bytes[val_start];
                let mut cursor = val_start + 1;
                let mut closed = false;
                while cursor < len {
                    let b = bytes[cursor];
                    if b == b'\\' {
                        if let Some(escaped) = input[cursor + 1..].chars().next() {
                            if matches!(escaped, '\n' | '\r') {
                                break;
                            }
                            cursor += 1 + escaped.len_utf8();
                        } else {
                            cursor += 1;
                        }
                    } else if b == val_quote {
                        closed = true;
                        break;
                    } else if matches!(b, b'\n' | b'\r') {
                        break;
                    } else {
                        cursor += 1;
                    }
                }
                let inner = &input[val_start + 1..cursor];
                out.push_str(&input[i..=val_start]);
                if !inner.is_empty() {
                    if is_single_redacted_placeholder(inner) {
                        out.push_str(inner);
                    } else {
                        out.push_str("[redacted-password]");
                    }
                }
                if closed {
                    out.push(val_quote as char);
                    i = cursor + 1;
                } else {
                    i = cursor;
                }
                continue;
            }

            let mut val_end = val_start;
            while val_end < len
                && !bytes[val_end].is_ascii_whitespace()
                && !matches!(
                    bytes[val_end],
                    b'&' | b';' | b',' | b'"' | b'\'' | b')' | b']' | b'}'
                )
            {
                val_end += 1;
            }
            if val_end > val_start {
                out.push_str(&input[i..val_start]);
                let val_slice = &input[val_start..val_end];
                let is_redacted_unquoted = bytes.get(val_end) == Some(&b']')
                    && val_slice.strip_prefix("[redacted-").is_some_and(|tag| {
                        !tag.is_empty() && tag.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
                    });
                if is_redacted_unquoted {
                    out.push_str(val_slice);
                } else {
                    out.push_str("[redacted-password]");
                }
                i = val_end;
                continue;
            }
        }

        let Some(ch) = input[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn contains_sensitive_field_keyword(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("password")
        || lower.contains("passwd")
        || lower.contains("passcode")
        || lower.contains("secret")
        || lower.contains("pincode")
    {
        return true;
    }
    lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| word == "pin")
}

fn is_password_element(el: &InteractElement) -> bool {
    let role = short_role(&el.class);
    if role == "password" {
        return true;
    }
    if role == "input" {
        if el
            .id
            .as_deref()
            .is_some_and(contains_sensitive_field_keyword)
        {
            return true;
        }
        if el
            .desc
            .as_deref()
            .is_some_and(contains_sensitive_field_keyword)
        {
            return true;
        }
    }
    false
}

fn sanitize_opt_string(value: Option<&str>) -> Option<String> {
    value.map(sanitize_record_text)
}

fn sanitize_snapshot(screen: &SnapshotScreen) -> SnapshotScreen {
    let mut sanitized = screen.clone();
    sanitized.app = sanitize_opt_string(screen.app.as_deref());
    sanitized.formatted = screen.formatted.as_deref().map(sanitize_record_text);

    for el in &mut sanitized.elements {
        if is_password_element(el) {
            if el
                .text
                .as_deref()
                .is_some_and(|t| !trim_js_whitespace(t).is_empty())
            {
                el.text = Some("[redacted-password]".to_string());
            }
            if el
                .value
                .as_deref()
                .is_some_and(|v| !trim_js_whitespace(v).is_empty())
            {
                el.value = Some("[redacted-password]".to_string());
            }
            el.desc = sanitize_opt_string(el.desc.as_deref());
            el.id = sanitize_opt_string(el.id.as_deref());
        } else {
            el.text = sanitize_opt_string(el.text.as_deref());
            el.desc = sanitize_opt_string(el.desc.as_deref());
            el.id = sanitize_opt_string(el.id.as_deref());
            el.value = sanitize_opt_string(el.value.as_deref());
        }
    }

    sanitized
}

fn extract_recorded_controls(screen: &SnapshotScreen, sanitized: bool) -> Vec<RecordedControl> {
    let native_flags = parse_formatted_interactivity(screen);
    let mut controls = Vec::new();

    for (idx, el) in screen.elements.iter().enumerate() {
        if !is_snapshot_element_interactive(el, idx, native_flags.as_deref()) {
            continue;
        }
        if is_scroll_or_page_container(el, screen) {
            continue;
        }
        let ref_tok = el.r#ref.clone().unwrap_or_else(|| format!("e{idx}"));
        let role = short_role(&el.class).to_string();
        let raw_label = effective_control_label(screen, idx)
            .or_else(|| el.semantic_label().map(|s| app_map_label(&s)));
        let label = if sanitized && is_password_element(el) && raw_label.is_some() {
            Some("[redacted-password]".to_string())
        } else {
            raw_label
        };

        controls.push(RecordedControl {
            r#ref: ref_tok,
            role,
            class: el.class.clone(),
            frame: el.frame,
            label,
            text: el.text.clone(),
            desc: el.desc.clone(),
            res: el.id.clone(),
            value: el.value.clone(),
            checked: el.checked,
            selected: el.selected,
            disabled: el.disabled,
        });
    }

    controls
}

// ---------------------------------------------------------------------------
// External media tool resolution, video stitching, adb screenrecord, audio
// ---------------------------------------------------------------------------

enum VideoStrategy {
    None,
    FfmpegFrames { ffmpeg: PathBuf },
    AdbScreenrecord { adb: PathBuf },
}

struct MediaPlan {
    video: VideoStrategy,
    audio_ffmpeg: Option<PathBuf>,
}

fn resolve_media_plan(config: &RecordRunConfig, platform: Platform) -> Result<MediaPlan, CliError> {
    if config.audio {
        let ffmpeg = resolve_tool("ffmpeg", &config.ffmpeg_tool).ok_or_else(|| {
            CliError::runtime(
                "missing_dependency",
                "ffmpeg not found on PATH; --audio requires ffmpeg",
            )
            .with_hint(FFMPEG_INSTALL_HINT)
        })?;
        let video = if config.video {
            VideoStrategy::FfmpegFrames {
                ffmpeg: ffmpeg.clone(),
            }
        } else {
            VideoStrategy::None
        };
        return Ok(MediaPlan {
            video,
            audio_ffmpeg: Some(ffmpeg),
        });
    }

    if config.video {
        if let Some(ffmpeg) = resolve_tool("ffmpeg", &config.ffmpeg_tool) {
            return Ok(MediaPlan {
                video: VideoStrategy::FfmpegFrames { ffmpeg },
                audio_ffmpeg: None,
            });
        }
        if platform == Platform::Android {
            if let Some(adb) = resolve_tool("adb", &config.adb_tool) {
                return Ok(MediaPlan {
                    video: VideoStrategy::AdbScreenrecord { adb },
                    audio_ffmpeg: None,
                });
            }
            return Err(CliError::runtime(
                "missing_dependency",
                "neither ffmpeg nor adb found on PATH; --video requires ffmpeg or Android adb screenrecord",
            )
            .with_hint(FFMPEG_INSTALL_HINT));
        }
        return Err(CliError::runtime(
            "missing_dependency",
            "ffmpeg not found on PATH; --video on iOS requires ffmpeg",
        )
        .with_hint(FFMPEG_INSTALL_HINT));
    }

    Ok(MediaPlan {
        video: VideoStrategy::None,
        audio_ffmpeg: None,
    })
}

fn resolve_tool(name: &str, resolution: &ToolResolution) -> Option<PathBuf> {
    match resolution {
        ToolResolution::Unavailable => None,
        ToolResolution::Explicit(path) => is_executable_file(path).then(|| path.clone()),
        ToolResolution::AutoPath => find_executable_on_path(name),
    }
}

fn find_executable_on_path(name: &str) -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_env) {
        let candidate = dir.join(name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{name}.exe"));
            if is_executable_file(&exe) {
                return Some(exe);
            }
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn safe_tool_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if raw.starts_with('-') {
        format!("./{raw}")
    } else {
        raw.into_owned()
    }
}

/// Computes the `ffmpeg -framerate` value matching `interval_ms`, clamped to `[0.1, 30.0]`.
#[must_use]
pub fn format_video_fps(interval_ms: u64) -> String {
    #[allow(clippy::cast_precision_loss)]
    let raw = 1000.0 / (interval_ms.max(1) as f64);
    let clamped = raw.clamp(0.1, 30.0);
    let formatted = format!("{clamped:.3}");
    let trimmed = formatted.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() {
        "1".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Builds the direct `ffmpeg` argv array for stitching `step_count` frames from
/// `frames/step-%04d.png` (and optional `audio.wav`) into an MP4 file.
#[must_use]
pub fn build_video_stitch_ffmpeg_args(
    frames_dir: &Path,
    interval_ms: u64,
    step_count: usize,
    audio_wav: Option<&Path>,
    out_mp4: &Path,
) -> Vec<String> {
    let fps = format_video_fps(interval_ms);
    let input_pattern = safe_tool_path(&frames_dir.join("step-%04d.png"));
    let output_path = safe_tool_path(out_mp4);

    let mut args = vec![
        "-nostdin".to_string(),
        "-y".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-framerate".to_string(),
        fps,
        "-i".to_string(),
        input_pattern,
    ];
    if let Some(wav) = audio_wav {
        args.push("-i".to_string());
        args.push(safe_tool_path(wav));
    }
    args.extend([
        "-frames:v".to_string(),
        step_count.max(1).to_string(),
        "-c:v".to_string(),
        "libx264".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-vf".to_string(),
        "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string(),
    ]);
    if audio_wav.is_some() {
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "128k".to_string(),
            "-shortest".to_string(),
        ]);
    }
    args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-f".to_string(),
        "mp4".to_string(),
        output_path,
    ]);
    args
}

/// Builds the direct `ffmpeg` argv array for bounded host audio capture across `macOS`, Linux,
/// and Windows.
#[must_use]
pub fn build_audio_ffmpeg_args(
    platform: AudioPlatform,
    audio_device: Option<&str>,
    max_secs: u64,
    out_wav: &Path,
) -> Vec<String> {
    let (format_flag, input_arg) = match platform {
        AudioPlatform::Macos => ("avfoundation", audio_device.unwrap_or(":0").to_string()),
        AudioPlatform::Linux => ("pulse", audio_device.unwrap_or("default").to_string()),
        AudioPlatform::Windows => {
            let dev = match audio_device {
                Some(raw) if raw.starts_with("audio=") => raw.to_string(),
                Some(raw) => format!("audio={raw}"),
                None => "audio=default".to_string(),
            };
            ("dshow", dev)
        }
    };
    let bounded = max_secs.clamp(1, MAX_RECORD_DURATION_S);
    vec![
        "-y".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-f".to_string(),
        format_flag.to_string(),
        "-i".to_string(),
        input_arg,
        "-t".to_string(),
        bounded.to_string(),
        "-vn".to_string(),
        "-acodec".to_string(),
        "pcm_s16le".to_string(),
        "-ar".to_string(),
        "16000".to_string(),
        "-ac".to_string(),
        "1".to_string(),
        "-f".to_string(),
        "wav".to_string(),
        safe_tool_path(out_wav),
    ]
}

fn estimate_recording_secs(config: &RecordRunConfig) -> u64 {
    let step_budget = u64::try_from(config.max_steps)
        .unwrap_or(u64::MAX)
        .saturating_mul(config.interval_ms)
        .div_ceil(1000)
        .max(2);
    if let Some(secs) = config.duration_s {
        secs.min(step_budget).max(1)
    } else {
        step_budget
    }
}

fn estimate_audio_cap_secs(config: &RecordRunConfig) -> u64 {
    if let Some(secs) = config.duration_s {
        return secs.clamp(1, MAX_RECORD_DURATION_S);
    }
    let step_ms = u64::try_from(config.max_steps)
        .unwrap_or(u64::MAX)
        .saturating_mul(config.interval_ms);
    step_ms
        .div_ceil(1000)
        .saturating_add(5)
        .clamp(1, MAX_RECORD_DURATION_S)
}

fn spawn_stderr_drain(stderr: Option<ChildStderr>) -> Option<JoinHandle<String>> {
    let mut reader = stderr?;
    thread::Builder::new()
        .name("phone-record-stderr".to_string())
        .spawn(move || {
            let mut captured = Vec::new();
            let mut buf = [0u8; 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let remaining = MAX_CAPTURED_STDERR_BYTES.saturating_sub(captured.len());
                        if remaining > 0 {
                            captured.extend_from_slice(&buf[..n.min(remaining)]);
                        }
                    }
                }
            }
            String::from_utf8_lossy(&captured).into_owned()
        })
        .ok()
}

fn finish_stderr_drain(handle: Option<JoinHandle<String>>) -> String {
    handle.and_then(|h| h.join().ok()).unwrap_or_default()
}

fn stitch_frames_with_ffmpeg(
    ffmpeg: &Path,
    frames_dir: &Path,
    interval_ms: u64,
    step_count: usize,
    audio_wav: Option<&Path>,
    out_dir: &Path,
) -> Result<PathBuf, CliError> {
    let tmp = AtomicMediaTemp::create(out_dir, "recording", "mp4")?;
    let args =
        build_video_stitch_ffmpeg_args(frames_dir, interval_ms, step_count, audio_wav, tmp.path());
    let output = Command::new(ffmpeg)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| {
            CliError::runtime("video_error", format!("failed to run ffmpeg: {err}"))
                .with_hint(FFMPEG_INSTALL_HINT)
        })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(CliError::runtime(
            "video_error",
            format!("ffmpeg failed to encode recording.mp4: {}", stderr.trim()),
        ));
    }
    tmp.commit(&out_dir.join("recording.mp4"))
}

struct AudioCaptureSession {
    child: Option<Child>,
    stderr_drain: Option<JoinHandle<String>>,
    temp: Option<AtomicMediaTemp>,
}

impl AudioCaptureSession {
    fn start(
        ffmpeg: &Path,
        platform: AudioPlatform,
        audio_device: Option<&str>,
        max_secs: u64,
        out_dir: &Path,
    ) -> Result<Self, CliError> {
        let temp = AtomicMediaTemp::create(out_dir, "audio", "wav")?;
        let args = build_audio_ffmpeg_args(platform, audio_device, max_secs, temp.path());
        let mut child = Command::new(ffmpeg)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| {
                CliError::runtime(
                    "audio_error",
                    format!("failed to start ffmpeg audio: {err}"),
                )
                .with_hint(FFMPEG_INSTALL_HINT)
            })?;
        let stderr_drain = spawn_stderr_drain(child.stderr.take());
        Ok(Self {
            child: Some(child),
            stderr_drain,
            temp: Some(temp),
        })
    }

    fn finish(mut self, out_dir: &Path) -> Result<PathBuf, CliError> {
        let Some(mut child) = self.child.take() else {
            return Err(CliError::runtime(
                "audio_error",
                "audio capture process was already stopped",
            ));
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(b"q\n");
            let _ = stdin.flush();
        }
        let deadline = Instant::now() + AUDIO_STOP_TIMEOUT;
        let exited = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < deadline => thread::sleep(CHILD_POLL_INTERVAL),
                Ok(None) | Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
            }
        };
        let stderr_msg = finish_stderr_drain(self.stderr_drain.take());

        let Some(temp) = self.temp.take() else {
            return Err(CliError::runtime("audio_error", "missing audio temp file"));
        };
        let has_data = fs::symlink_metadata(temp.path()).is_ok_and(|m| m.is_file() && m.len() > 44);
        if !has_data {
            let status_desc =
                exited.map_or_else(|| "timed out".to_string(), |s| format!("exited with {s}"));
            let detail = stderr_msg.trim();
            let suffix = if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            };
            return Err(CliError::runtime(
                "audio_error",
                format!("ffmpeg audio capture {status_desc} without audio data{suffix}"),
            ));
        }

        temp.commit(&out_dir.join("audio.wav"))
    }
}

impl Drop for AudioCaptureSession {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = finish_stderr_drain(self.stderr_drain.take());
    }
}

struct AdbScreenrecordSession {
    adb_bin: PathBuf,
    serial: String,
    remote_path: String,
    time_limit_secs: u64,
    child: Option<Child>,
    stderr_drain: Option<JoinHandle<String>>,
}

impl AdbScreenrecordSession {
    fn start(
        adb_bin: &Path,
        serial: &str,
        time_limit_secs: u64,
        ts_ms: u64,
    ) -> Result<Self, CliError> {
        if serial.trim().is_empty()
            || serial.contains('\0')
            || serial.chars().any(char::is_control)
            || serial.starts_with('-')
        {
            return Err(CliError::bad_request(
                "bad_request",
                "invalid Android serial for adb screenrecord",
            ));
        }
        let remote_path = format!(
            "/data/local/tmp/phone-cli-rec-{}-{ts_ms}.mp4",
            std::process::id()
        );
        let limit_str = time_limit_secs
            .clamp(1, ADB_SCREENRECORD_MAX_SECS)
            .to_string();
        let mut child = Command::new(adb_bin)
            .args([
                "-s",
                serial,
                "shell",
                "screenrecord",
                "--time-limit",
                &limit_str,
                &remote_path,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| {
                CliError::runtime(
                    "video_error",
                    format!("failed to start adb screenrecord: {err}"),
                )
            })?;
        let stderr_drain = spawn_stderr_drain(child.stderr.take());
        Ok(Self {
            adb_bin: adb_bin.to_path_buf(),
            serial: serial.to_string(),
            remote_path,
            time_limit_secs,
            child: Some(child),
            stderr_drain,
        })
    }

    fn finish_and_pull(mut self, out_dir: &Path) -> Result<PathBuf, CliError> {
        if let Some(mut child) = self.child.take() {
            let deadline =
                Instant::now() + Duration::from_secs(self.time_limit_secs.saturating_add(5));
            let mut exited_ok = false;
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        exited_ok = status.success();
                        break;
                    }
                    Ok(None) if Instant::now() < deadline => thread::sleep(CHILD_POLL_INTERVAL),
                    Ok(None) | Err(_) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
            let err_buf = finish_stderr_drain(self.stderr_drain.take());
            if !exited_ok {
                let trimmed = err_buf.trim();
                if !trimmed.is_empty() {
                    return Err(CliError::runtime(
                        "video_error",
                        format!("adb screenrecord failed: {trimmed}"),
                    ));
                }
            }
        }

        let temp = AtomicMediaTemp::create(out_dir, "recording", "mp4")?;
        let dest_arg = safe_tool_path(temp.path());
        let pull_out = Command::new(&self.adb_bin)
            .args(["-s", &self.serial, "pull", &self.remote_path, &dest_arg])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|err| {
                CliError::runtime(
                    "video_error",
                    format!("failed to run adb pull for recording.mp4: {err}"),
                )
            })?;
        if !pull_out.status.success() {
            let stderr = String::from_utf8_lossy(&pull_out.stderr);
            return Err(CliError::runtime(
                "video_error",
                format!("adb pull failed for recording.mp4: {}", stderr.trim()),
            ));
        }

        temp.commit(&out_dir.join("recording.mp4"))
    }
}

pub(crate) fn cleanup_remote_recording_file(
    adb_bin: &Path,
    serial: &str,
    remote_path: &str,
    timeout: Duration,
) -> bool {
    let mut child = match Command::new(adb_bin)
        .args(["-s", serial, "shell", "rm", "-f", remote_path])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(err) => {
            write_stderr_line(&format!(
                "warning: failed to spawn adb cleanup for {remote_path}: {err}"
            ));
            return false;
        }
    };

    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    return true;
                }
                write_stderr_line(&format!(
                    "warning: failed to remove temporary recording {remote_path} on device ({status})"
                ));
                return false;
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(CHILD_POLL_INTERVAL),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                write_stderr_line(&format!(
                    "warning: timed out after {}ms removing temporary recording {remote_path} on device",
                    timeout.as_millis()
                ));
                return false;
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                write_stderr_line(&format!(
                    "warning: failed waiting for adb cleanup of {remote_path}: {err}"
                ));
                return false;
            }
        }
    }
}

impl Drop for AdbScreenrecordSession {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = finish_stderr_drain(self.stderr_drain.take());
        let _ = cleanup_remote_recording_file(
            &self.adb_bin,
            &self.serial,
            &self.remote_path,
            ADB_CLEANUP_TIMEOUT,
        );
    }
}

// ---------------------------------------------------------------------------
// Replay script generation (--script)
// ---------------------------------------------------------------------------

/// Renders a POSIX `sh` replay script (`#!/usr/bin/env sh`, `set -eu`) from `manifest`.
///
/// Quotes all dynamic arguments with [`shell_quote_arg`] and strips newlines/control characters
/// from comment lines so screen titles cannot inject shell commands.
#[must_use]
pub fn render_replay_script(manifest: &RecordingManifest) -> String {
    let mut out = String::new();
    out.push_str("#!/usr/bin/env sh\n");
    out.push_str("set -eu\n");
    let _ = writeln!(
        out,
        "# Recorded by phone-cli (platform={}, steps={}, sanitized={})",
        sanitize_shell_comment(&manifest.platform),
        manifest.steps_recorded,
        manifest.sanitized
    );

    let mut last_app: Option<&str> = None;
    for step in &manifest.steps {
        let safe_title = sanitize_shell_comment(&step.title);
        let safe_key = sanitize_shell_comment(&step.screen_key);
        let _ = writeln!(
            out,
            "\n# step {} (+{}ms) [{}] {}",
            step.step, step.elapsed_ms, safe_key, safe_title
        );

        let app_trimmed = step.app.trim();
        let has_real_app = !app_trimmed.is_empty()
            && !app_trimmed.eq_ignore_ascii_case("unknown")
            && !app_trimmed.starts_with('-')
            && !app_trimmed.chars().any(char::is_control);
        if has_real_app && last_app != Some(app_trimmed) {
            let quoted = shell_quote_arg(app_trimmed);
            let _ = writeln!(out, "phone open {quoted}");
            last_app = Some(app_trimmed);
        }

        if step.changed || step.step == 1 {
            out.push_str("phone snapshot\n");
        } else {
            out.push_str("# (screen unchanged)\n");
        }
    }

    out
}

fn sanitize_shell_comment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for ch in raw.chars() {
        if ch.is_control() || matches!(ch, '\n' | '\r' | '\t') {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            prev_space = ch == ' ';
            out.push(ch);
        }
    }
    out.trim().to_string()
}

// ---------------------------------------------------------------------------
// Output formatting (compact, markdown, --json)
// ---------------------------------------------------------------------------

/// Formats a [`RecordOutcome`] as compact plain text, Markdown, or JSON [`CommandOutput`].
#[must_use]
pub fn format_record_output(outcome: &RecordOutcome, format: OutputFormat) -> CommandOutput {
    let out_dir_str = outcome.out_dir.display().to_string();
    let manifest_path_str = outcome.manifest_path.display().to_string();
    let video_str = outcome.video_path.as_ref().map(|p| p.display().to_string());
    let audio_str = outcome.audio_path.as_ref().map(|p| p.display().to_string());
    let script_str = outcome
        .script_path
        .as_ref()
        .map(|p| p.display().to_string());
    let m = &outcome.manifest;

    let text = match format {
        OutputFormat::Markdown => {
            let mut md = String::new();
            md.push_str("# Phone Recording\n\n");
            let _ = writeln!(
                md,
                "> platform: `{}` | driver: `{}` | steps: {} | changed: {} | unique screens: {} | duration: {}ms | sanitized: `{}`\n",
                m.platform,
                m.driver,
                m.steps_recorded,
                m.changed_steps,
                m.unique_screens,
                m.duration_ms,
                m.sanitized
            );
            let _ = writeln!(md, "- **Output directory:** `{out_dir_str}`");
            let _ = writeln!(md, "- **Manifest:** `{manifest_path_str}`");
            if let Some(v) = &video_str {
                let _ = writeln!(md, "- **Video:** `{v}`");
            }
            if let Some(a) = &audio_str {
                let _ = writeln!(md, "- **Audio:** `{a}`");
            }
            if let Some(s) = &script_str {
                let _ = writeln!(md, "- **Replay script:** `{s}`");
            }
            md.trim_end().to_string()
        }
        OutputFormat::Compact | OutputFormat::Json => {
            let mut compact = format!(
                "ok: recorded {} steps ({} changed, {} unique screens) in {}ms -> {out_dir_str}",
                m.steps_recorded, m.changed_steps, m.unique_screens, m.duration_ms
            );
            if m.sanitized {
                compact.push_str(" [sanitized]");
            }
            let _ = write!(compact, "\nmanifest: {manifest_path_str}");
            if let Some(v) = &video_str {
                let _ = write!(compact, "\nvideo: {v}");
            }
            if let Some(a) = &audio_str {
                let _ = write!(compact, "\naudio: {a}");
            }
            if let Some(s) = &script_str {
                let _ = write!(compact, "\nscript: {s}");
            }
            compact
        }
    };

    let payload = json!({
        "mode": "local",
        "platform": m.platform,
        "device": m.device,
        "driver": m.driver,
        "outDir": out_dir_str,
        "manifestPath": manifest_path_str,
        "stepsRecorded": m.steps_recorded,
        "changedSteps": m.changed_steps,
        "uniqueScreens": m.unique_screens,
        "durationMs": m.duration_ms,
        "sanitized": m.sanitized,
        "videoPath": video_str,
        "audioPath": audio_str,
        "scriptPath": script_str,
    });

    CommandOutput::ok(text, payload)
}

fn unix_now_ms() -> u64 {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    u64::try_from(millis).unwrap_or(u64::MAX)
}

fn sha256_hex_lower(bytes: &[u8]) -> String {
    let digest = sha256_digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}
