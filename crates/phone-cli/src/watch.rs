//! Open-source recording and video analyzer (`phone watch`).
//!
//! Analyzes `phone record` directories (`steps.json` + `frames/`) or standalone video files
//! (`.mp4`, `.mov`, `.webm`, `.mkv`, `.avi`) offline with pure-Rust scene-change and loop
//! detection (`stall` runs and period `2..=4` alternating `cycle` loops), plus optional local
//! `tesseract` OCR, local `whisper-cli` / `whisper` audio transcription with an explicit local
//! model (`PHONE_CLI_WHISPER_MODEL`), and opt-in BYOK vision chat/completions OCR
//! (`--ocr byok --byok-url <url> --byok-model <name>`). Makes zero network calls unless
//! `--ocr byok` is explicitly enabled.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fmt::{self, Write as _};
use std::fs::{self, File};
use std::io::{self, Read as _};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::{Host, Url};

use crate::cli::{GlobalOptions, OutputFormat, WatchOcrMode, WatchSpec, WatchTranscribeMode};
use crate::map::{check_safe_write_destination, sha256_digest, write_bytes_atomic};
use crate::output::{encode_base64, CliError, CommandOutput};
use crate::record::{RecordedStep, RecordingManifest, ToolResolution, RECORDING_SCHEMA_VERSION};

/// Schema version emitted in [`WatchReport`].
pub const WATCH_SCHEMA_VERSION: u32 = 1;
/// Default maximum frames analyzed by `phone watch`.
pub const DEFAULT_WATCH_MAX_FRAMES: usize = 60;
/// Minimum allowed `--max-frames`.
pub const MIN_WATCH_MAX_FRAMES: usize = 1;
/// Maximum allowed `--max-frames`.
pub const MAX_WATCH_MAX_FRAMES: usize = 500;
/// Default keyframe extraction rate for standalone videos.
pub const DEFAULT_WATCH_FPS: f64 = 1.0;
/// Minimum allowed `--fps`.
pub const MIN_WATCH_FPS: f64 = 0.1;
/// Maximum allowed `--fps`.
pub const MAX_WATCH_FPS: f64 = 10.0;
/// Default minimum consecutive repetitions required to report a loop.
pub const DEFAULT_WATCH_LOOP_THRESHOLD: usize = 3;
/// Minimum allowed `--loop-threshold`.
pub const MIN_WATCH_LOOP_THRESHOLD: usize = 2;
/// Maximum allowed `--loop-threshold`.
pub const MAX_WATCH_LOOP_THRESHOLD: usize = 20;

const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const MAX_MANIFEST_BYTES: u64 = 32 * 1024 * 1024;
const MAX_FRAME_BYTES: u64 = 32 * 1024 * 1024;
const MAX_AUDIO_BYTES: u64 = 256 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_OCR_OUTPUT_BYTES: usize = 256 * 1024;
const MAX_BYOK_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_TRANSCRIPT_BYTES: usize = 256 * 1024;
const MAX_STDERR_BYTES: usize = 8 * 1024;
const MAX_CYCLE_PERIOD: usize = 4;
const MAX_BYOK_MODEL_CHARS: usize = 256;

const FFMPEG_TIMEOUT: Duration = Duration::from_secs(120);
const TESSERACT_TIMEOUT: Duration = Duration::from_secs(30);
const WHISPER_TIMEOUT: Duration = Duration::from_secs(120);
const BYOK_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const CHILD_POLL_INTERVAL: Duration = Duration::from_millis(25);

const SUPPORTED_VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "webm", "mkv", "avi"];
const PROTECTED_RECORDING_FILES: &[&str] =
    &["steps.json", "recording.mp4", "audio.wav", "replay.sh"];

const FFMPEG_INSTALL_HINT: &str = "install ffmpeg (macOS: brew install ffmpeg, Debian/Ubuntu: sudo apt install ffmpeg, Windows: winget install Gyan.FFmpeg)";
const TESSERACT_INSTALL_HINT: &str = "install tesseract (macOS: brew install tesseract, Debian/Ubuntu: sudo apt install tesseract-ocr, Windows: winget install UB-Mannheim.TesseractOCR)";
const WHISPER_INSTALL_HINT: &str = "install whisper.cpp (whisper-cli) or a local whisper CLI and set PHONE_CLI_WHISPER_MODEL=/path/to/local-model";
const BYOK_VISION_OCR_PROMPT: &str = "Extract all visible UI text from this mobile screen screenshot in reading order. Return only the extracted text.";

static WATCH_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Input source kind analyzed by `phone watch`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WatchSourceKind {
    /// A `phone record` directory (`steps.json` + `frames/`).
    Recording,
    /// A standalone video file (`.mp4`, `.mov`, `.webm`, `.mkv`, `.avi`).
    Video,
}

impl WatchSourceKind {
    /// Returns the canonical lowercase source label.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Recording => "recording",
            Self::Video => "video",
        }
    }
}

/// Kind of detected loop in a recording or video timeline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoopKind {
    /// Consecutive identical states repeating at least `loop_threshold` times.
    Stall,
    /// Repeating alternating state cycle of period `2..=4`.
    Cycle,
}

impl LoopKind {
    /// Returns the canonical lowercase loop kind label.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stall => "stall",
            Self::Cycle => "cycle",
        }
    }
}

/// One detected stall or alternating cycle in the analyzed timeline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedLoop {
    /// Loop classification (`"stall"` or `"cycle"`).
    pub kind: LoopKind,
    /// Number of states in one cycle (`1` for stall, `2..=4` for cycle).
    pub period: usize,
    /// 1-based first step in the detected loop.
    pub start_step: usize,
    /// 1-based last step in the detected loop.
    pub end_step: usize,
    /// Number of consecutive full repetitions observed (`>= loop_threshold`).
    pub repetitions: usize,
    /// Distinct state identifiers forming one period of the loop.
    pub states: Vec<String>,
    /// Human-readable summary of the detected loop.
    pub summary: String,
}

/// One frame or step entry in [`WatchReport::timeline`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchTimelineEntry {
    /// 1-based step or frame number.
    pub step: usize,
    /// Elapsed milliseconds since start of the recording or video.
    pub elapsed_ms: u64,
    /// Relative frame path inside the recording or extracted frame label.
    pub frame_path: String,
    /// Lowercase 64-character hex `SHA-256` digest of the PNG frame bytes.
    pub frame_sha256: String,
    /// Foreground app package or bundle identifier (populated for recordings).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// Screen title (populated for recordings).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Canonical `k<32-hex>` screen key (populated for recordings).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_key: Option<String>,
    /// `true` when this frame's state signature changed from the preceding frame.
    pub scene_change: bool,
    /// OCR text extracted from this frame when OCR ran and returned non-empty text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_text: Option<String>,
}

/// Structured analysis report emitted by `phone watch` (schema v1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchReport {
    /// Report schema version (`1`).
    pub schema_version: u32,
    /// Input kind (`"recording"` or `"video"`).
    pub source_kind: WatchSourceKind,
    /// Input path supplied to `phone watch`.
    pub input: String,
    /// Target mobile platform from `steps.json`, or `None` for standalone videos.
    pub platform: Option<String>,
    /// Total number of analyzed frames or steps.
    pub total_frames: usize,
    /// Number of unique PNG frames (distinct `SHA-256` digests).
    pub unique_frames: usize,
    /// Number of transitions where the state signature changed from the preceding frame.
    pub scene_changes: usize,
    /// Minimum repetitions required to report a stall or cycle loop.
    pub loop_threshold: usize,
    /// Detected stalls and period `2..=4` alternating cycles.
    pub loops: Vec<DetectedLoop>,
    /// Effective OCR adapter used (`"none"`, `"tesseract"`, or `"byok"`).
    pub ocr_provider: String,
    /// Effective transcription adapter used (`"none"`, `"whisper-cli"`, or `"whisper"`).
    pub transcribe_provider: String,
    /// Audio transcript text when transcription succeeded with non-empty output.
    pub transcript: Option<String>,
    /// Informational notes about skipped optional tools, missing audio, or truncation.
    pub notes: Vec<String>,
    /// Ordered per-frame analysis timeline.
    pub timeline: Vec<WatchTimelineEntry>,
}

/// Execution configuration for [`execute_watch`].
#[derive(Clone, PartialEq)]
pub struct WatchRunConfig {
    /// Recording directory, `steps.json`, or standalone video file to analyze.
    pub input: PathBuf,
    /// OCR strategy (`auto`, `tesseract`, `byok`, or `none`).
    pub ocr: WatchOcrMode,
    /// Audio transcription strategy (`auto`, `whisper`, or `none`).
    pub transcribe: WatchTranscribeMode,
    /// User-configured vision chat/completions endpoint URL (required when `ocr == Byok`).
    pub byok_url: Option<String>,
    /// Model name for BYOK vision OCR (required when `ocr == Byok`).
    pub byok_model: Option<String>,
    /// Optional BYOK Bearer API key (loaded from `PHONE_CLI_API_KEY` or `OPENAI_API_KEY`).
    pub byok_api_key: Option<String>,
    /// Maximum frames to analyze (`1..=500`).
    pub max_frames: usize,
    /// Extraction frame rate for standalone videos (`0.1..=10.0`).
    pub fps: f64,
    /// Minimum consecutive repetitions for stall and cycle loop detection (`2..=20`).
    pub loop_threshold: usize,
    /// Optional output file path for writing the rendered report atomically (`0o600`).
    pub out_path: Option<PathBuf>,
    /// How to resolve `ffmpeg`.
    pub ffmpeg_tool: ToolResolution,
    /// How to resolve `tesseract`.
    pub tesseract_tool: ToolResolution,
    /// How to resolve `whisper-cli`.
    pub whisper_cli_tool: ToolResolution,
    /// How to resolve `whisper`.
    pub whisper_tool: ToolResolution,
    /// Local Whisper model path (loaded from `PHONE_CLI_WHISPER_MODEL`).
    pub whisper_model_path: Option<PathBuf>,
}

impl fmt::Debug for WatchRunConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WatchRunConfig")
            .field("input", &self.input)
            .field("ocr", &self.ocr)
            .field("transcribe", &self.transcribe)
            .field("byok_url", &self.byok_url)
            .field("byok_model", &self.byok_model)
            .field(
                "byok_api_key",
                &self.byok_api_key.as_ref().map(|_| "[redacted]"),
            )
            .field("max_frames", &self.max_frames)
            .field("fps", &self.fps)
            .field("loop_threshold", &self.loop_threshold)
            .field("out_path", &self.out_path)
            .field("ffmpeg_tool", &self.ffmpeg_tool)
            .field("tesseract_tool", &self.tesseract_tool)
            .field("whisper_cli_tool", &self.whisper_cli_tool)
            .field("whisper_tool", &self.whisper_tool)
            .field("whisper_model_path", &self.whisper_model_path)
            .finish()
    }
}

impl WatchRunConfig {
    /// Builds a [`WatchRunConfig`] from parsed CLI flags and process environment variables.
    #[must_use]
    pub fn from_spec(spec: &WatchSpec) -> Self {
        let byok_api_key = if spec.ocr == WatchOcrMode::Byok {
            load_byok_api_key()
        } else {
            None
        };
        let whisper_model_path = std::env::var_os("PHONE_CLI_WHISPER_MODEL")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        Self {
            input: PathBuf::from(&spec.input),
            ocr: spec.ocr,
            transcribe: spec.transcribe,
            byok_url: spec.byok_url.clone(),
            byok_model: spec.byok_model.clone(),
            byok_api_key,
            max_frames: spec.max_frames,
            fps: spec.fps,
            loop_threshold: spec.loop_threshold,
            out_path: spec.out_path.as_deref().map(PathBuf::from),
            ffmpeg_tool: ToolResolution::AutoPath,
            tesseract_tool: ToolResolution::AutoPath,
            whisper_cli_tool: ToolResolution::AutoPath,
            whisper_tool: ToolResolution::AutoPath,
            whisper_model_path,
        }
    }
}

/// Result returned by [`execute_watch`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchOutcome {
    /// Structured analysis report.
    pub report: WatchReport,
    /// Destination path written when `--out` was requested.
    pub out_path: Option<PathBuf>,
}

// ---------------------------------------------------------------------------
// Strict CLI & boundary validation helpers
// ---------------------------------------------------------------------------

/// Validates `<input>` is non-empty and free of NUL or control characters.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when empty or containing control characters.
pub fn validate_watch_input_path(raw: &str) -> Result<(), CliError> {
    if raw.trim().is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "watch requires a non-empty <recording-dir-or-video> path",
        ));
    }
    if raw.contains('\0') || raw.chars().any(char::is_control) {
        return Err(CliError::bad_request(
            "bad_request",
            "<recording-dir-or-video> must not contain NUL or control characters",
        ));
    }
    Ok(())
}

/// Validates `--out` is non-empty and free of NUL or control characters.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when empty or containing control characters.
pub fn validate_watch_out_path(raw: &str) -> Result<(), CliError> {
    if raw.trim().is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "--out requires a non-empty file path",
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

/// Validates `--max-frames` is within `1..=500`.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when outside `1..=500`.
pub fn validate_watch_max_frames(max_frames: usize) -> Result<(), CliError> {
    if (MIN_WATCH_MAX_FRAMES..=MAX_WATCH_MAX_FRAMES).contains(&max_frames) {
        Ok(())
    } else {
        Err(CliError::bad_request(
            "bad_request",
            format!(
                "--max-frames must be an integer between {MIN_WATCH_MAX_FRAMES} and {MAX_WATCH_MAX_FRAMES}"
            ),
        ))
    }
}

/// Validates `--fps` is finite and within `0.1..=10.0`.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when non-finite or outside `0.1..=10.0`.
pub fn validate_watch_fps(fps: f64) -> Result<(), CliError> {
    if fps.is_finite() && (MIN_WATCH_FPS..=MAX_WATCH_FPS).contains(&fps) {
        Ok(())
    } else {
        Err(CliError::bad_request(
            "bad_request",
            format!("--fps must be a finite number between {MIN_WATCH_FPS} and {MAX_WATCH_FPS}"),
        ))
    }
}

/// Validates `--loop-threshold` is within `2..=20`.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when outside `2..=20`.
pub fn validate_watch_loop_threshold(loop_threshold: usize) -> Result<(), CliError> {
    if (MIN_WATCH_LOOP_THRESHOLD..=MAX_WATCH_LOOP_THRESHOLD).contains(&loop_threshold) {
        Ok(())
    } else {
        Err(CliError::bad_request(
            "bad_request",
            format!(
                "--loop-threshold must be an integer between {MIN_WATCH_LOOP_THRESHOLD} and {MAX_WATCH_LOOP_THRESHOLD}"
            ),
        ))
    }
}

/// Validates `--byok-model` is non-empty, bounded, and free of NUL or control characters.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) when malformed.
pub fn validate_byok_model(raw: &str) -> Result<(), CliError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-model requires a non-empty model name",
        ));
    }
    if raw.contains('\0') || raw.chars().any(char::is_control) {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-model must not contain NUL or control characters",
        ));
    }
    if trimmed.chars().count() > MAX_BYOK_MODEL_CHARS {
        return Err(CliError::bad_request(
            "bad_request",
            format!("--byok-model must be at most {MAX_BYOK_MODEL_CHARS} characters"),
        ));
    }
    Ok(())
}

/// Validates `--byok-url` accepts only `https://` or loopback `http://127.0.0.1|localhost|[::1]`
/// and rejects embedded userinfo, control characters, and non-loopback cleartext `http://`.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) on invalid, insecure, or credential-bearing URLs.
pub fn validate_byok_url(raw: &str) -> Result<String, CliError> {
    if raw.contains('\0') || raw.chars().any(char::is_control) {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-url must not contain NUL or control characters",
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-url requires a non-empty URL",
        ));
    }

    if let Some((_, after_scheme)) = trimmed.split_once("://") {
        let authority_end = after_scheme
            .find(['/', '?', '#'])
            .unwrap_or(after_scheme.len());
        if after_scheme[..authority_end].contains('@') {
            return Err(CliError::bad_request(
                "bad_request",
                "--byok-url must not contain embedded userinfo credentials",
            ));
        }
    }

    let parsed = Url::parse(trimmed).map_err(|_| {
        CliError::bad_request(
            "bad_request",
            "--byok-url must be a valid https:// or loopback http:// URL",
        )
    })?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-url must not contain embedded userinfo credentials",
        ));
    }

    let Some(host) = parsed.host() else {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-url must include a host",
        ));
    };

    let is_loopback = match host {
        Host::Domain(domain) => domain.eq_ignore_ascii_case("localhost"),
        Host::Ipv4(ip) => ip.is_loopback(),
        Host::Ipv6(ip) => ip.is_loopback(),
    };

    match parsed.scheme() {
        "https" => Ok(parsed.to_string()),
        "http" if is_loopback => Ok(parsed.to_string()),
        "http" => Err(CliError::bad_request(
            "bad_request",
            "refusing non-loopback cleartext http:// --byok-url; use https:// or loopback http://127.0.0.1, http://localhost, or http://[::1]",
        )),
        scheme => Err(CliError::bad_request(
            "bad_request",
            format!("unsupported --byok-url scheme \"{scheme}\"; expected https or loopback http"),
        )),
    }
}

/// Resolves the chat/completions-compatible endpoint URL from a validated `--byok-url`.
///
/// Accepts either a full `/v1/chat/completions` URL, a base origin (`https://host`), a `/v1`
/// prefix, or a custom endpoint path.
///
/// # Errors
///
/// Returns exit-2 [`CliError`] (`bad_request`) if the URL fails [`validate_byok_url`].
pub fn resolve_byok_endpoint(raw: &str) -> Result<String, CliError> {
    let validated = validate_byok_url(raw)?;
    let mut parsed = Url::parse(&validated).map_err(|_| {
        CliError::bad_request(
            "bad_request",
            "--byok-url must be a valid https:// or loopback http:// URL",
        )
    })?;
    let trimmed_path = parsed.path().trim_end_matches('/');
    if trimmed_path.is_empty() {
        parsed.set_path("/v1/chat/completions");
    } else if trimmed_path.ends_with("/v1") {
        parsed.set_path(&format!("{trimmed_path}/chat/completions"));
    }
    Ok(parsed.to_string())
}

/// Loads the opt-in BYOK API key from `PHONE_CLI_API_KEY` or `OPENAI_API_KEY`.
#[must_use]
pub fn load_byok_api_key() -> Option<String> {
    for var in ["PHONE_CLI_API_KEY", "OPENAI_API_KEY"] {
        if let Ok(raw) = std::env::var(var) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn validate_byok_api_key(key: &str) -> Result<&str, CliError> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "missing API key for --ocr byok: set PHONE_CLI_API_KEY or OPENAI_API_KEY",
        ));
    }
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err(CliError::bad_request(
            "bad_request",
            "BYOK API key must not contain NUL or control characters",
        ));
    }
    Ok(trimmed)
}

fn validate_watch_config(config: &WatchRunConfig) -> Result<(), CliError> {
    let input_raw = config
        .input
        .to_str()
        .ok_or_else(|| CliError::bad_request("bad_request", "<input> path must be valid UTF-8"))?;
    validate_watch_input_path(input_raw)?;
    validate_watch_max_frames(config.max_frames)?;
    validate_watch_fps(config.fps)?;
    validate_watch_loop_threshold(config.loop_threshold)?;

    if let Some(out) = config.out_path.as_deref() {
        let out_raw = out.to_str().ok_or_else(|| {
            CliError::bad_request("bad_request", "--out path must be valid UTF-8")
        })?;
        validate_watch_out_path(out_raw)?;
    }

    if config.ocr == WatchOcrMode::Byok {
        let Some(url) = config.byok_url.as_deref() else {
            return Err(CliError::bad_request(
                "bad_request",
                "--ocr byok requires --byok-url <url>",
            ));
        };
        let _ = validate_byok_url(url)?;
        let Some(model) = config.byok_model.as_deref() else {
            return Err(CliError::bad_request(
                "bad_request",
                "--ocr byok requires --byok-model <name>",
            ));
        };
        validate_byok_model(model)?;
        let Some(key) = config.byok_api_key.as_deref() else {
            return Err(CliError::bad_request(
                "bad_request",
                "missing API key for --ocr byok: set PHONE_CLI_API_KEY or OPENAI_API_KEY",
            ));
        };
        let _ = validate_byok_api_key(key)?;
    } else if config.byok_url.is_some() || config.byok_model.is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-url and --byok-model require --ocr byok",
        ));
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/// Executes `phone watch` for a local recording directory or standalone video file.
///
/// Rejects `--cloud` with exit-2 `unsupported_mode`.
///
/// # Errors
///
/// Returns [`CliError`] on `--cloud`, validation errors, path-confinement violations, missing
/// required dependencies, or runtime extraction/OCR/transcription errors.
pub fn run_watch(global: &GlobalOptions, spec: &WatchSpec) -> Result<CommandOutput, CliError> {
    if global.cloud {
        return Err(CliError::bad_request(
            "unsupported_mode",
            "`phone watch` analyzes local recording directories and video files; omit --cloud",
        ));
    }

    let config = WatchRunConfig::from_spec(spec);
    let format = global.output_format();
    let outcome = execute_watch(&config, format, global.format_explicit)?;
    Ok(format_watch_output(&outcome, format))
}

/// Runs the `phone watch` analysis pipeline against `config` with injectable tool resolution.
///
/// # Errors
///
/// Returns [`CliError`] on invalid options, symlink or path-confinement violations
/// (`unsafe_path`), missing dependencies (`missing_dependency`), checksum mismatches, timeouts,
/// or OCR/transcription/I/O failures.
pub fn execute_watch(
    config: &WatchRunConfig,
    format: OutputFormat,
    format_explicit: bool,
) -> Result<WatchOutcome, CliError> {
    validate_watch_config(config)?;

    let mut notes: Vec<String> = Vec::new();
    let ocr_plan = resolve_ocr_plan(config, &mut notes)?;
    let transcribe_plan = resolve_transcribe_plan(config, &mut notes)?;

    let source = classify_watch_input(&config.input)?;
    if let Some(out) = config.out_path.as_deref() {
        validate_watch_out_destination(out, &source, &[])?;
    }

    let mut extracted = match &source {
        WatchInputSource::Recording {
            canon_root,
            steps_path,
        } => load_recording_source(canon_root, steps_path, config.max_frames, &mut notes)?,
        WatchInputSource::Video { canon_video } => load_video_source(
            canon_video,
            config,
            config.transcribe != WatchTranscribeMode::None,
            &mut notes,
        )?,
    };

    if let Some(out) = config.out_path.as_deref() {
        validate_watch_out_destination(out, &source, &extracted.protected_paths)?;
    }

    let ocr_results = run_ocr_pass(&ocr_plan, &extracted.frames)?;
    let (transcribe_provider, transcript) = run_transcribe_pass(
        &transcribe_plan,
        extracted.audio_path.as_deref(),
        &mut notes,
    )?;

    let report = build_watch_report(
        config,
        &extracted,
        &ocr_results,
        ocr_plan.provider_name(),
        transcribe_provider,
        transcript,
        notes,
    );

    // INVARIANT: drop private extraction temp dir only after OCR and transcription finish.
    extracted.temp_dir.take();

    let out_path = if let Some(dest) = config.out_path.as_deref() {
        let content = render_report_for_file(&report, dest, format, format_explicit)?;
        write_bytes_atomic(dest, content.as_bytes(), 0o600)?;
        Some(dest.to_path_buf())
    } else {
        None
    };

    Ok(WatchOutcome { report, out_path })
}

// ---------------------------------------------------------------------------
// Input classification, confinement, and Mode A / Mode B loading
// ---------------------------------------------------------------------------

enum WatchInputSource {
    Recording {
        canon_root: PathBuf,
        steps_path: PathBuf,
    },
    Video {
        canon_video: PathBuf,
    },
}

struct LoadedFrame {
    step: usize,
    elapsed_ms: u64,
    frame_rel: String,
    abs_path: PathBuf,
    frame_sha256: String,
    app: Option<String>,
    title: Option<String>,
    screen_key: Option<String>,
}

struct ExtractedSource {
    source_kind: WatchSourceKind,
    platform: Option<String>,
    frames: Vec<LoadedFrame>,
    audio_path: Option<PathBuf>,
    protected_paths: Vec<PathBuf>,
    temp_dir: Option<PrivateTempDir>,
}

fn classify_watch_input(input: &Path) -> Result<WatchInputSource, CliError> {
    let meta = fs::symlink_metadata(input).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to inspect input {}: {err}", input.display()),
        )
    })?;
    if meta.file_type().is_symlink() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("refusing symbolic link input: {}", input.display()),
        ));
    }

    if meta.is_dir() {
        let canon_root = fs::canonicalize(input).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to canonicalize {}: {err}", input.display()),
            )
        })?;
        let steps_path = canon_root.join("steps.json");
        return Ok(WatchInputSource::Recording {
            canon_root,
            steps_path,
        });
    }

    if !meta.is_file() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "input path is not a regular file or directory: {}",
                input.display()
            ),
        ));
    }

    let is_steps_json = input
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("steps.json"));
    if is_steps_json {
        return classify_steps_json_input(input);
    }

    let ext = input
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    if ext
        .as_deref()
        .is_some_and(|e| SUPPORTED_VIDEO_EXTENSIONS.contains(&e))
    {
        if meta.len() > MAX_VIDEO_BYTES {
            return Err(CliError::bad_request(
                "file_too_large",
                format!(
                    "video file exceeds {MAX_VIDEO_BYTES} byte limit: {}",
                    input.display()
                ),
            ));
        }
        let canon_video = fs::canonicalize(input).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to canonicalize {}: {err}", input.display()),
            )
        })?;
        return Ok(WatchInputSource::Video { canon_video });
    }

    Err(CliError::bad_request(
        "bad_request",
        format!(
            "unsupported watch input {}: expected a `phone record` directory, steps.json, or video file (.mp4, .mov, .webm, .mkv, .avi)",
            input.display()
        ),
    ))
}

fn classify_steps_json_input(input: &Path) -> Result<WatchInputSource, CliError> {
    let parent = match input.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let parent_meta = fs::symlink_metadata(parent).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!(
                "failed to inspect recording directory {}: {err}",
                parent.display()
            ),
        )
    })?;
    if parent_meta.file_type().is_symlink() || !parent_meta.is_dir() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "recording directory must be a real directory, not a symlink: {}",
                parent.display()
            ),
        ));
    }
    let canon_root = fs::canonicalize(parent).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to canonicalize {}: {err}", parent.display()),
        )
    })?;
    let steps_path = canon_root.join("steps.json");
    Ok(WatchInputSource::Recording {
        canon_root,
        steps_path,
    })
}

fn read_regular_file_bounded(
    path: &Path,
    max_bytes: u64,
    label: &str,
) -> Result<Vec<u8>, CliError> {
    let meta = fs::symlink_metadata(path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to inspect {label} {}: {err}", path.display()),
        )
    })?;
    if meta.file_type().is_symlink() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("refusing symbolic link {label}: {}", path.display()),
        ));
    }
    if !meta.is_file() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("{label} is not a regular file: {}", path.display()),
        ));
    }
    if meta.len() > max_bytes {
        return Err(CliError::bad_request(
            "file_too_large",
            format!("{label} exceeds {max_bytes} byte limit: {}", path.display()),
        ));
    }

    let file = File::open(path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to open {label} {}: {err}", path.display()),
        )
    })?;
    let handle_meta = file.metadata().map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to stat {label} {}: {err}", path.display()),
        )
    })?;
    if !handle_meta.is_file() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("{label} is not a regular file: {}", path.display()),
        ));
    }

    let capacity = usize::try_from(handle_meta.len().min(max_bytes)).unwrap_or(0);
    let mut buf = Vec::with_capacity(capacity);
    let mut limited = file.take(max_bytes.saturating_add(1));
    limited.read_to_end(&mut buf).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to read {label} {}: {err}", path.display()),
        )
    })?;
    if (buf.len() as u64) > max_bytes {
        return Err(CliError::bad_request(
            "file_too_large",
            format!("{label} exceeds {max_bytes} byte limit: {}", path.display()),
        ));
    }
    Ok(buf)
}

fn parse_safe_relative_segments<'a>(
    rel_raw: &'a str,
    label: &str,
) -> Result<Vec<&'a std::ffi::OsStr>, CliError> {
    if rel_raw.trim().is_empty() || rel_raw.contains('\0') || rel_raw.chars().any(char::is_control)
    {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("invalid {label} path in recording manifest"),
        ));
    }
    if rel_raw.starts_with('/') || rel_raw.starts_with('\\') {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("refusing absolute {label} path outside recording root: {rel_raw}"),
        ));
    }

    let rel = Path::new(rel_raw);
    if rel.is_absolute() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("refusing absolute {label} path outside recording root: {rel_raw}"),
        ));
    }

    let mut segments: Vec<&std::ffi::OsStr> = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => segments.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    format!("refusing {label} path escaping recording root: {rel_raw}"),
                ));
            }
        }
    }

    if segments.is_empty() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("refusing empty {label} path in recording manifest"),
        ));
    }
    Ok(segments)
}

/// Resolves a relative path from `steps.json` strictly inside `canon_root`.
///
/// Rejects empty strings, NUL/control characters, absolute paths, `..` traversal, symlink
/// directory or file components, non-regular files, and any canonical target escaping
/// `canon_root` with exit-2 `unsafe_path`.
///
/// # Errors
///
/// Returns exit-2 `unsafe_path` on confinement or symlink violations, or exit-1 `io_error` if a
/// safe relative file does not exist on disk.
pub fn confine_relative_path(
    canon_root: &Path,
    rel_raw: &str,
    label: &str,
) -> Result<PathBuf, CliError> {
    let segments = parse_safe_relative_segments(rel_raw, label)?;
    let last_idx = segments.len() - 1;
    let mut current = canon_root.to_path_buf();
    for (idx, seg) in segments.iter().enumerate() {
        current.push(seg);
        let meta = match fs::symlink_metadata(&current) {
            Ok(meta) => meta,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                return Err(CliError::runtime(
                    "io_error",
                    format!("missing {label} file: {}", current.display()),
                ));
            }
            Err(err) => {
                return Err(CliError::runtime(
                    "io_error",
                    format!("failed to inspect {label} {}: {err}", current.display()),
                ));
            }
        };
        if meta.file_type().is_symlink() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!(
                    "refusing symbolic link in {label} path: {}",
                    current.display()
                ),
            ));
        }
        if idx < last_idx {
            if !meta.is_dir() {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    format!("{label} ancestor is not a directory: {}", current.display()),
                ));
            }
        } else if !meta.is_file() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!("{label} is not a regular file: {}", current.display()),
            ));
        }
    }

    let canon_target = fs::canonicalize(&current).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!(
                "failed to canonicalize {label} {}: {err}",
                current.display()
            ),
        )
    })?;
    if !canon_target.starts_with(canon_root) || canon_target == canon_root {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("refusing {label} escaping recording root: {rel_raw}"),
        ));
    }

    Ok(canon_target)
}

fn confine_optional_protected_path(
    canon_root: &Path,
    rel_opt: Option<&str>,
    label: &str,
) -> Result<Option<PathBuf>, CliError> {
    let Some(rel) = rel_opt.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match confine_relative_path(canon_root, rel, label) {
        Ok(abs) => Ok(Some(abs)),
        Err(err)
            if err.code == "io_error"
                && err.message.starts_with(&format!("missing {label} file:")) =>
        {
            let segments = parse_safe_relative_segments(rel, label)?;
            let mut candidate = canon_root.to_path_buf();
            for seg in segments {
                candidate.push(seg);
            }
            Ok(Some(candidate))
        }
        Err(err) => Err(err),
    }
}

fn collect_recording_protected_paths(
    canon_root: &Path,
    confined_frames: &[PathBuf],
    audio_path: Option<&PathBuf>,
    manifest: &RecordingManifest,
) -> Result<Vec<PathBuf>, CliError> {
    let mut protected_paths: Vec<PathBuf> = Vec::with_capacity(confined_frames.len() + 3);
    protected_paths.extend(confined_frames.iter().cloned());
    if let Some(audio) = audio_path {
        protected_paths.push(audio.clone());
    }
    for (rel_opt, label) in [
        (manifest.video_path.as_deref(), "videoPath"),
        (manifest.script_path.as_deref(), "scriptPath"),
    ] {
        if let Some(path) = confine_optional_protected_path(canon_root, rel_opt, label)? {
            protected_paths.push(path);
        }
    }
    Ok(protected_paths)
}

fn load_recording_source(
    canon_root: &Path,
    steps_path: &Path,
    max_frames: usize,
    notes: &mut Vec<String>,
) -> Result<ExtractedSource, CliError> {
    let manifest_bytes = read_regular_file_bounded(steps_path, MAX_MANIFEST_BYTES, "steps.json")?;
    let canon_steps = fs::canonicalize(steps_path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to canonicalize steps.json: {err}"),
        )
    })?;
    if !canon_steps.starts_with(canon_root) {
        return Err(CliError::bad_request(
            "unsafe_path",
            "refusing steps.json outside recording root",
        ));
    }

    let manifest: RecordingManifest = serde_json::from_slice(&manifest_bytes).map_err(|err| {
        CliError::bad_request(
            "invalid_manifest",
            format!("invalid steps.json in {}: {err}", canon_root.display()),
        )
    })?;
    if manifest.schema_version != RECORDING_SCHEMA_VERSION {
        return Err(CliError::bad_request(
            "unsupported_schema",
            format!(
                "unsupported recording schemaVersion {} (expected {RECORDING_SCHEMA_VERSION})",
                manifest.schema_version
            ),
        ));
    }

    // INVARIANT: confine every manifest path upfront so --out protection covers unsampled frames too.
    let mut confined_frames: Vec<PathBuf> = Vec::with_capacity(manifest.steps.len());
    for step in &manifest.steps {
        let abs = confine_relative_path(canon_root, &step.frame_path, "framePath")?;
        confined_frames.push(abs);
    }

    let audio_path = match manifest.audio_path.as_deref() {
        Some(rel) if !rel.trim().is_empty() => {
            let abs = confine_relative_path(canon_root, rel, "audioPath")?;
            let meta = fs::symlink_metadata(&abs).map_err(|err| {
                CliError::runtime(
                    "io_error",
                    format!("failed to inspect audioPath {}: {err}", abs.display()),
                )
            })?;
            if meta.len() > MAX_AUDIO_BYTES {
                return Err(CliError::bad_request(
                    "file_too_large",
                    format!("audioPath exceeds {MAX_AUDIO_BYTES} byte limit"),
                ));
            }
            Some(abs)
        }
        Some(_) => {
            return Err(CliError::bad_request(
                "unsafe_path",
                "invalid empty audioPath in recording manifest",
            ));
        }
        None => None,
    };

    let protected_paths = collect_recording_protected_paths(
        canon_root,
        &confined_frames,
        audio_path.as_ref(),
        &manifest,
    )?;

    if manifest.steps.is_empty() {
        notes.push("recording manifest contains no steps".to_string());
    }

    let analyze_count = manifest.steps.len().min(max_frames);
    if manifest.steps.len() > max_frames {
        notes.push(format!(
            "analyzed first {max_frames} of {} recorded steps (--max-frames={max_frames})",
            manifest.steps.len()
        ));
    }

    let mut frames: Vec<LoadedFrame> = Vec::with_capacity(analyze_count);
    for (step, abs_path) in manifest
        .steps
        .iter()
        .zip(confined_frames.into_iter())
        .take(analyze_count)
    {
        frames.push(load_recorded_frame(step, abs_path)?);
    }

    let platform = (!manifest.platform.trim().is_empty()).then_some(manifest.platform);
    Ok(ExtractedSource {
        source_kind: WatchSourceKind::Recording,
        platform,
        frames,
        audio_path,
        protected_paths,
        temp_dir: None,
    })
}

fn load_recorded_frame(step: &RecordedStep, abs_path: PathBuf) -> Result<LoadedFrame, CliError> {
    let png_bytes = read_regular_file_bounded(&abs_path, MAX_FRAME_BYTES, "frame")?;
    if !png_bytes.starts_with(&PNG_MAGIC) {
        return Err(CliError::runtime(
            "invalid_frame",
            format!(
                "step {} frame {} is not a valid PNG file",
                step.step, step.frame_path
            ),
        ));
    }
    let actual_sha = sha256_hex_lower(&png_bytes);
    drop(png_bytes);
    if !step.frame_sha256.trim().is_empty()
        && !step.frame_sha256.trim().eq_ignore_ascii_case(&actual_sha)
    {
        return Err(CliError::runtime(
            "checksum_mismatch",
            format!(
                "step {} frame {} SHA-256 mismatch (manifest={}, actual={actual_sha})",
                step.step, step.frame_path, step.frame_sha256
            ),
        ));
    }

    Ok(LoadedFrame {
        step: step.step,
        elapsed_ms: step.elapsed_ms,
        frame_rel: step.frame_path.clone(),
        abs_path,
        frame_sha256: actual_sha,
        app: (!step.app.trim().is_empty()).then(|| step.app.clone()),
        title: (!step.title.trim().is_empty()).then(|| step.title.clone()),
        screen_key: (!step.screen_key.trim().is_empty()).then(|| step.screen_key.clone()),
    })
}

fn load_video_source(
    canon_video: &Path,
    config: &WatchRunConfig,
    extract_audio: bool,
    notes: &mut Vec<String>,
) -> Result<ExtractedSource, CliError> {
    let ffmpeg = resolve_tool("ffmpeg", &config.ffmpeg_tool).ok_or_else(|| {
        CliError::runtime(
            "missing_dependency",
            "ffmpeg not found on PATH; analyzing standalone video files requires ffmpeg",
        )
        .with_hint(FFMPEG_INSTALL_HINT)
    })?;

    let temp_dir = PrivateTempDir::create("phone-watch")?;
    let frame_pattern = temp_dir.path().join("frame-%04d.png");
    let vf_filter = format!("fps={}", format_ffmpeg_fps(config.fps));
    let frame_args = vec![
        "-nostdin".to_string(),
        "-y".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-protocol_whitelist".to_string(),
        "file,pipe".to_string(),
        "-i".to_string(),
        safe_tool_path(canon_video),
        "-vf".to_string(),
        vf_filter,
        "-frames:v".to_string(),
        config.max_frames.to_string(),
        safe_tool_path(&frame_pattern),
    ];

    let frame_run = run_command_bounded(
        &ffmpeg,
        &frame_args,
        None,
        FFMPEG_TIMEOUT,
        MAX_STDERR_BYTES,
        MAX_STDERR_BYTES,
    )?;
    if !frame_run.status.success() {
        let detail = String::from_utf8_lossy(&frame_run.stderr);
        return Err(CliError::runtime(
            "video_error",
            format!("ffmpeg failed to extract keyframes: {}", detail.trim()),
        ));
    }

    let mut frame_files: Vec<PathBuf> = Vec::new();
    for idx in 1..=config.max_frames {
        let candidate = temp_dir.path().join(format!("frame-{idx:04}.png"));
        if candidate.exists() {
            frame_files.push(candidate);
        } else {
            break;
        }
    }
    if frame_files.is_empty() {
        return Err(CliError::runtime(
            "video_error",
            "ffmpeg extracted zero keyframes from input video",
        ));
    }

    let mut frames: Vec<LoadedFrame> = Vec::with_capacity(frame_files.len());
    for (idx, frame_abs) in frame_files.into_iter().enumerate() {
        let step_num = idx + 1;
        let png_bytes = read_regular_file_bounded(&frame_abs, MAX_FRAME_BYTES, "extracted frame")?;
        if !png_bytes.starts_with(&PNG_MAGIC) {
            return Err(CliError::runtime(
                "invalid_frame",
                format!("extracted frame {step_num} is not a valid PNG file"),
            ));
        }
        let frame_sha256 = sha256_hex_lower(&png_bytes);
        drop(png_bytes);
        #[allow(
            clippy::cast_precision_loss,
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss
        )]
        let elapsed_ms = (((idx as f64) / config.fps) * 1000.0).round().max(0.0) as u64;
        frames.push(LoadedFrame {
            step: step_num,
            elapsed_ms,
            frame_rel: format!("frame-{step_num:04}.png"),
            abs_path: frame_abs,
            frame_sha256,
            app: None,
            title: None,
            screen_key: None,
        });
    }

    let audio_path = if extract_audio {
        extract_video_audio(&ffmpeg, canon_video, temp_dir.path(), notes)?
    } else {
        None
    };

    Ok(ExtractedSource {
        source_kind: WatchSourceKind::Video,
        platform: None,
        frames,
        audio_path,
        protected_paths: Vec::new(),
        temp_dir: Some(temp_dir),
    })
}

fn extract_video_audio(
    ffmpeg: &Path,
    canon_video: &Path,
    temp_dir: &Path,
    notes: &mut Vec<String>,
) -> Result<Option<PathBuf>, CliError> {
    let audio_out = temp_dir.join("audio.wav");
    let audio_args = vec![
        "-nostdin".to_string(),
        "-y".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-protocol_whitelist".to_string(),
        "file,pipe".to_string(),
        "-i".to_string(),
        safe_tool_path(canon_video),
        "-vn".to_string(),
        "-acodec".to_string(),
        "pcm_s16le".to_string(),
        "-ac".to_string(),
        "1".to_string(),
        "-ar".to_string(),
        "16000".to_string(),
        "-f".to_string(),
        "wav".to_string(),
        "-fs".to_string(),
        MAX_AUDIO_BYTES.to_string(),
        safe_tool_path(&audio_out),
    ];

    let run = run_command_bounded(
        ffmpeg,
        &audio_args,
        None,
        FFMPEG_TIMEOUT,
        MAX_STDERR_BYTES,
        MAX_STDERR_BYTES,
    )?;

    if !run.status.success() {
        let _ = fs::remove_file(&audio_out);
        notes.push("no audio track extracted from video; skipped transcription".to_string());
        return Ok(None);
    }

    let Ok(meta) = fs::symlink_metadata(&audio_out) else {
        let _ = fs::remove_file(&audio_out);
        notes.push("video audio track is empty; skipped transcription".to_string());
        return Ok(None);
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() <= 44 {
        let _ = fs::remove_file(&audio_out);
        notes.push("video audio track is empty; skipped transcription".to_string());
        return Ok(None);
    }
    if meta.len() > MAX_AUDIO_BYTES {
        let _ = fs::remove_file(&audio_out);
        return Err(CliError::bad_request(
            "file_too_large",
            format!("extracted video audio exceeds {MAX_AUDIO_BYTES} byte limit"),
        ));
    }

    Ok(Some(audio_out))
}

// ---------------------------------------------------------------------------
// Safe --out validation (canonical ancestor check, symlink & input protection)
// ---------------------------------------------------------------------------

fn validate_watch_out_destination(
    out_path: &Path,
    source: &WatchInputSource,
    extra_protected: &[PathBuf],
) -> Result<(), CliError> {
    check_safe_write_destination(out_path)?;
    check_out_ancestors_no_symlinks(out_path)?;

    let norm_out = normalize_path_for_comparison(out_path);
    check_safe_write_destination(&norm_out)?;
    match source {
        WatchInputSource::Recording { canon_root, .. } => {
            if norm_out == *canon_root {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    "refusing --out targeting the input recording directory itself",
                ));
            }
            for name in PROTECTED_RECORDING_FILES {
                let protected = canon_root.join(name);
                if norm_out == protected || norm_out.starts_with(&protected) {
                    return Err(CliError::bad_request(
                        "unsafe_path",
                        format!("refusing --out that would overwrite recording artifact {name}"),
                    ));
                }
            }
            let frames_dir = canon_root.join("frames");
            if norm_out == frames_dir || norm_out.starts_with(&frames_dir) {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    "refusing --out inside or onto the input recording frames/ directory",
                ));
            }
            for protected in extra_protected {
                if norm_out == *protected || norm_out.starts_with(protected) {
                    return Err(CliError::bad_request(
                        "unsafe_path",
                        "refusing --out that would overwrite an input recording file",
                    ));
                }
            }
        }
        WatchInputSource::Video { canon_video } => {
            if norm_out == *canon_video {
                return Err(CliError::bad_request(
                    "unsafe_path",
                    "refusing --out that would overwrite the input video file",
                ));
            }
        }
    }

    Ok(())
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

fn check_out_ancestors_no_symlinks(out_path: &Path) -> Result<(), CliError> {
    let Some(parent) = out_path.parent() else {
        return Ok(());
    };
    if parent.as_os_str().is_empty() {
        return Ok(());
    }

    let mut prefix = PathBuf::new();
    for comp in parent.components() {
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
                        if !is_macos_system_dir_symlink(&prefix) {
                            return Err(CliError::bad_request(
                                "unsafe_path",
                                format!(
                                    "refusing symbolic link in --out path: {}",
                                    prefix.display()
                                ),
                            ));
                        }
                    } else if !meta.is_dir() {
                        return Err(CliError::bad_request(
                            "unsafe_path",
                            format!(
                                "--out path component is not a directory: {}",
                                prefix.display()
                            ),
                        ));
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::NotFound => break,
                Err(err) => {
                    return Err(CliError::runtime(
                        "io_error",
                        format!("failed to inspect --out path {}: {err}", prefix.display()),
                    ));
                }
            },
        }
    }
    Ok(())
}

fn normalize_path_for_comparison(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else if let Ok(cwd) = std::env::current_dir() {
        cwd.join(path)
    } else {
        path.to_path_buf()
    };

    // INVARIANT: resolve existing symlinks left-to-right before collapsing `..` components.
    let mut resolved = PathBuf::new();
    let mut missing_tail: Vec<OsString> = Vec::new();

    for comp in abs.components() {
        match comp {
            Component::Prefix(prefix) => {
                resolved.push(prefix.as_os_str());
            }
            Component::RootDir => {
                resolved.push(comp.as_os_str());
                if let Ok(canon) = fs::canonicalize(&resolved) {
                    resolved = canon;
                }
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if missing_tail.is_empty() {
                    let candidate = resolved.join(Component::ParentDir);
                    if let Ok(canon) = fs::canonicalize(&candidate) {
                        resolved = canon;
                    } else {
                        match resolved.components().next_back() {
                            Some(Component::Normal(_)) => {
                                resolved.pop();
                            }
                            None | Some(Component::ParentDir) => {
                                resolved.push(Component::ParentDir);
                            }
                            Some(Component::RootDir | Component::Prefix(_) | Component::CurDir) => {
                            }
                        }
                    }
                } else {
                    missing_tail.pop();
                }
            }
            Component::Normal(seg) => {
                if missing_tail.is_empty() {
                    let candidate = resolved.join(seg);
                    if let Ok(canon) = fs::canonicalize(&candidate) {
                        resolved = canon;
                    } else {
                        missing_tail.push(seg.to_os_string());
                    }
                } else {
                    missing_tail.push(seg.to_os_string());
                }
            }
        }
    }

    for part in missing_tail {
        resolved.push(part);
    }
    resolved
}

// ---------------------------------------------------------------------------
// Pure-Rust scene-change and loop detection
// ---------------------------------------------------------------------------

/// Input frame state used by [`detect_loops`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopStateItem {
    /// 1-based step or frame number.
    pub step: usize,
    /// Exact state signature (`screenKey:frameSha256` for recordings, or `frameSha256` for video).
    pub signature: String,
    /// Concise state identifier included in [`DetectedLoop::states`].
    pub state_id: String,
    /// Optional human-readable screen title for summary text.
    pub title: Option<String>,
}

/// Detects consecutive `stall` loops (period 1) and alternating `cycle` loops (period `2..=4`)
/// repeating at least `loop_threshold` times.
#[must_use]
pub fn detect_loops(items: &[LoopStateItem], loop_threshold: usize) -> Vec<DetectedLoop> {
    let threshold = loop_threshold.max(MIN_WATCH_LOOP_THRESHOLD);
    let sigs: Vec<&str> = items.iter().map(|i| i.signature.as_str()).collect();
    let mut loops: Vec<DetectedLoop> = Vec::new();
    let mut idx = 0usize;

    while idx < items.len() {
        let mut matched: Option<(LoopKind, usize, usize)> = None;

        let stall_reps = count_period_repetitions(&sigs, idx, 1);
        if stall_reps >= threshold {
            matched = Some((LoopKind::Stall, 1, stall_reps));
        } else {
            for period in 2..=MAX_CYCLE_PERIOD {
                let reps = count_period_repetitions(&sigs, idx, period);
                if reps >= threshold {
                    matched = Some((LoopKind::Cycle, period, reps));
                    break;
                }
            }
        }

        if let Some((kind, period, repetitions)) = matched {
            let span = period * repetitions;
            let end_idx = idx + span - 1;
            let start_step = items[idx].step;
            let end_step = items[end_idx].step;
            let states: Vec<String> = items[idx..idx + period]
                .iter()
                .map(|it| it.state_id.clone())
                .collect();
            let summary = build_loop_summary(
                kind,
                period,
                repetitions,
                start_step,
                end_step,
                &items[idx..idx + period],
            );
            loops.push(DetectedLoop {
                kind,
                period,
                start_step,
                end_step,
                repetitions,
                states,
                summary,
            });
            idx += span;
        } else {
            idx += 1;
        }
    }

    loops
}

fn is_primitive_motif(motif: &[&str]) -> bool {
    let len = motif.len();
    if len <= 1 {
        return len == 1;
    }
    for d in 1..len {
        if !len.is_multiple_of(d) {
            continue;
        }
        let pattern = &motif[..d];
        if motif.chunks_exact(d).all(|chunk| chunk == pattern) {
            return false;
        }
    }
    true
}

fn count_period_repetitions(sigs: &[&str], start: usize, period: usize) -> usize {
    let remaining = sigs.len().saturating_sub(start);
    if period == 0 || remaining < period {
        return 0;
    }
    let motif = &sigs[start..start + period];
    if !is_primitive_motif(motif) {
        return 0;
    }
    let mut reps = 1usize;
    while start + (reps + 1) * period <= sigs.len() {
        let next = &sigs[start + reps * period..start + (reps + 1) * period];
        if next == motif {
            reps += 1;
        } else {
            break;
        }
    }
    reps
}

fn build_loop_summary(
    kind: LoopKind,
    period: usize,
    repetitions: usize,
    start_step: usize,
    end_step: usize,
    motif_items: &[LoopStateItem],
) -> String {
    match kind {
        LoopKind::Stall => {
            if let Some(title) = motif_items
                .first()
                .and_then(|it| it.title.as_deref())
                .filter(|t| !t.trim().is_empty())
            {
                format!(
                    "stall on \"{title}\": repeated {repetitions} times (steps {start_step}-{end_step})"
                )
            } else {
                format!("stall: repeated {repetitions} times (steps {start_step}-{end_step})")
            }
        }
        LoopKind::Cycle => {
            let titles: Vec<&str> = motif_items
                .iter()
                .filter_map(|it| it.title.as_deref().filter(|t| !t.trim().is_empty()))
                .collect();
            if titles.len() == period {
                format!(
                    "{period}-step cycle ({}) repeated {repetitions} times (steps {start_step}-{end_step})",
                    titles.join(" -> ")
                )
            } else {
                format!(
                    "{period}-step cycle repeated {repetitions} times (steps {start_step}-{end_step})"
                )
            }
        }
    }
}

fn frame_state_signature(source_kind: WatchSourceKind, frame: &LoadedFrame) -> (String, String) {
    let short_sha = &frame.frame_sha256[..frame.frame_sha256.len().min(12)];
    match (source_kind, frame.screen_key.as_deref()) {
        (WatchSourceKind::Recording, Some(key)) if !key.trim().is_empty() => (
            format!("{key}:{}", frame.frame_sha256),
            format!("{key}#{short_sha}"),
        ),
        _ => (frame.frame_sha256.clone(), short_sha.to_string()),
    }
}

// ---------------------------------------------------------------------------
// Pluggable OCR adapters (tesseract local + opt-in BYOK vision chat/completions)
// ---------------------------------------------------------------------------

enum OcrPlan {
    None,
    Tesseract {
        bin: PathBuf,
    },
    Byok {
        endpoint: String,
        model: String,
        api_key: String,
    },
}

impl OcrPlan {
    const fn provider_name(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Tesseract { .. } => "tesseract",
            Self::Byok { .. } => "byok",
        }
    }
}

fn resolve_ocr_plan(config: &WatchRunConfig, notes: &mut Vec<String>) -> Result<OcrPlan, CliError> {
    match config.ocr {
        WatchOcrMode::None => Ok(OcrPlan::None),
        WatchOcrMode::Auto => {
            if let Some(bin) = resolve_tool("tesseract", &config.tesseract_tool) {
                Ok(OcrPlan::Tesseract { bin })
            } else {
                notes.push(
                    "tesseract not found on PATH; skipped local OCR (install tesseract or pass --ocr byok --byok-url <url> --byok-model <name>)"
                        .to_string(),
                );
                Ok(OcrPlan::None)
            }
        }
        WatchOcrMode::Tesseract => {
            let bin = resolve_tool("tesseract", &config.tesseract_tool).ok_or_else(|| {
                CliError::runtime(
                    "missing_dependency",
                    "tesseract not found on PATH; --ocr tesseract requires tesseract",
                )
                .with_hint(TESSERACT_INSTALL_HINT)
            })?;
            Ok(OcrPlan::Tesseract { bin })
        }
        WatchOcrMode::Byok => {
            let raw_url = config.byok_url.as_deref().ok_or_else(|| {
                CliError::bad_request("bad_request", "--ocr byok requires --byok-url <url>")
            })?;
            let endpoint = resolve_byok_endpoint(raw_url)?;
            let raw_model = config.byok_model.as_deref().ok_or_else(|| {
                CliError::bad_request("bad_request", "--ocr byok requires --byok-model <name>")
            })?;
            validate_byok_model(raw_model)?;
            let model = raw_model.trim().to_string();
            let raw_key = config.byok_api_key.as_deref().ok_or_else(|| {
                CliError::bad_request(
                    "bad_request",
                    "missing API key for --ocr byok: set PHONE_CLI_API_KEY or OPENAI_API_KEY",
                )
            })?;
            let api_key = validate_byok_api_key(raw_key)?.to_string();
            Ok(OcrPlan::Byok {
                endpoint,
                model,
                api_key,
            })
        }
    }
}

fn run_ocr_pass(plan: &OcrPlan, frames: &[LoadedFrame]) -> Result<Vec<Option<String>>, CliError> {
    if matches!(plan, OcrPlan::None) || frames.is_empty() {
        return Ok(vec![None; frames.len()]);
    }

    let byok_agent = matches!(plan, OcrPlan::Byok { .. }).then(|| {
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .timeout_global(Some(BYOK_HTTP_TIMEOUT))
            .build()
            .new_agent()
    });

    let mut cache: HashMap<String, Option<String>> = HashMap::new();
    let mut results: Vec<Option<String>> = Vec::with_capacity(frames.len());

    for frame in frames {
        if let Some(cached) = cache.get(&frame.frame_sha256) {
            results.push(cached.clone());
            continue;
        }

        let extracted = match plan {
            OcrPlan::None => None,
            OcrPlan::Tesseract { bin } => run_tesseract_frame(bin, &frame.abs_path)?,
            OcrPlan::Byok {
                endpoint,
                model,
                api_key,
            } => {
                let agent = byok_agent.as_ref().ok_or_else(|| {
                    CliError::runtime(
                        "ocr_error",
                        "internal BYOK HTTP client initialization failed",
                    )
                })?;
                let png_bytes =
                    read_regular_file_bounded(&frame.abs_path, MAX_FRAME_BYTES, "frame")?;
                if !png_bytes.starts_with(&PNG_MAGIC) {
                    return Err(CliError::runtime(
                        "invalid_frame",
                        format!(
                            "step {} frame {} is not a valid PNG file",
                            frame.step, frame.frame_rel
                        ),
                    ));
                }
                let actual_sha = sha256_hex_lower(&png_bytes);
                if actual_sha != frame.frame_sha256 {
                    return Err(CliError::runtime(
                        "checksum_mismatch",
                        format!(
                            "step {} frame {} changed on disk before OCR (expected={}, actual={actual_sha})",
                            frame.step, frame.frame_rel, frame.frame_sha256
                        ),
                    ));
                }
                let ocr_res = run_byok_vision_ocr(agent, endpoint, model, api_key, &png_bytes)?;
                drop(png_bytes);
                ocr_res
            }
        };

        cache.insert(frame.frame_sha256.clone(), extracted.clone());
        results.push(extracted);
    }

    Ok(results)
}

fn run_tesseract_frame(bin: &Path, frame_path: &Path) -> Result<Option<String>, CliError> {
    let args = vec![
        safe_tool_path(frame_path),
        "stdout".to_string(),
        "--psm".to_string(),
        "6".to_string(),
    ];
    let run = run_command_bounded(
        bin,
        &args,
        None,
        TESSERACT_TIMEOUT,
        MAX_OCR_OUTPUT_BYTES,
        MAX_STDERR_BYTES,
    )?;
    if !run.status.success() {
        let stderr = String::from_utf8_lossy(&run.stderr);
        return Err(CliError::runtime(
            "ocr_error",
            format!("tesseract failed: {}", stderr.trim()),
        ));
    }
    let text = String::from_utf8_lossy(&run.stdout);
    let cleaned = normalize_extracted_text(&text);
    Ok((!cleaned.is_empty()).then_some(cleaned))
}

fn run_byok_vision_ocr(
    agent: &ureq::Agent,
    endpoint: &str,
    model: &str,
    api_key: &str,
    png_bytes: &[u8],
) -> Result<Option<String>, CliError> {
    let data_url = format!("data:image/png;base64,{}", encode_base64(png_bytes));
    let payload = json!({
        "model": model,
        "temperature": 0,
        "max_tokens": 512,
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": BYOK_VISION_OCR_PROMPT
                    },
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": data_url
                        }
                    }
                ]
            }
        ]
    });

    let auth_header = format!("Bearer {api_key}");
    let mut resp = agent
        .post(endpoint)
        .header("Authorization", &auth_header)
        .header("Accept", "application/json")
        .send_json(&payload)
        .map_err(|err| {
            let safe_err = redact_secret(&err.to_string(), api_key);
            CliError::runtime("ocr_error", format!("BYOK OCR request failed: {safe_err}"))
        })?;

    let status = resp.status().as_u16();
    let mut raw_bytes = Vec::new();
    let limit = (MAX_BYOK_RESPONSE_BYTES as u64).saturating_add(1);
    resp.body_mut()
        .as_reader()
        .take(limit)
        .read_to_end(&mut raw_bytes)
        .map_err(|err| {
            let safe_err = redact_secret(&err.to_string(), api_key);
            CliError::runtime(
                "ocr_error",
                format!("failed reading BYOK OCR response: {safe_err}"),
            )
        })?;

    if raw_bytes.len() > MAX_BYOK_RESPONSE_BYTES {
        return Err(CliError::runtime(
            "ocr_error",
            format!("BYOK OCR response exceeded {MAX_BYOK_RESPONSE_BYTES} byte limit"),
        ));
    }

    if status == 401 || status == 403 {
        return Err(CliError::runtime(
            "unauthorized",
            format!("BYOK OCR endpoint rejected API key (HTTP {status})"),
        ));
    }

    let body_text = String::from_utf8_lossy(&raw_bytes);
    if !(200..300).contains(&status) {
        let detail = extract_safe_http_error(&body_text, api_key);
        return Err(CliError::runtime(
            "ocr_error",
            format!("BYOK OCR endpoint returned HTTP {status}: {detail}"),
        ));
    }

    let parsed: Value = serde_json::from_str(&body_text).map_err(|err| {
        let safe_err = redact_secret(&err.to_string(), api_key);
        CliError::runtime(
            "ocr_error",
            format!("invalid JSON from BYOK OCR endpoint: {safe_err}"),
        )
    })?;

    let content = extract_chat_completion_text(&parsed).ok_or_else(|| {
        CliError::runtime(
            "ocr_error",
            "BYOK OCR response missing choices[0].message.content",
        )
    })?;
    let cleaned = normalize_extracted_text(&redact_secret(&content, api_key));
    Ok((!cleaned.is_empty()).then_some(cleaned))
}

fn extract_chat_completion_text(val: &Value) -> Option<String> {
    let content = val
        .get("choices")?
        .as_array()?
        .first()?
        .get("message")?
        .get("content")?;

    if let Some(s) = content.as_str() {
        return Some(s.to_string());
    }
    if let Some(parts) = content.as_array() {
        let mut combined = String::new();
        for part in parts {
            if let Some(t) = part.get("text").and_then(Value::as_str) {
                if !combined.is_empty() {
                    combined.push('\n');
                }
                combined.push_str(t);
            }
        }
        return Some(combined);
    }
    None
}

pub(crate) fn extract_safe_http_error(body: &str, api_key: &str) -> String {
    let redacted_body = redact_secret(body, api_key);
    let raw: String = if let Ok(val) = serde_json::from_str::<Value>(&redacted_body) {
        val.get("error")
            .and_then(|e| {
                e.get("message")
                    .and_then(Value::as_str)
                    .or_else(|| e.as_str())
            })
            .or_else(|| val.get("message").and_then(Value::as_str))
            .map_or_else(
                || redacted_body.chars().take(200).collect(),
                |msg| redact_secret(msg, api_key).chars().take(200).collect(),
            )
    } else {
        redacted_body.chars().take(200).collect()
    };
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        "upstream error".to_string()
    } else {
        collapsed
    }
}

fn redact_secret(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        return text.to_string();
    }
    text.replace(secret, "[redacted]")
}

// ---------------------------------------------------------------------------
// Pluggable Whisper transcription adapters (`whisper-cli` / `whisper`)
// ---------------------------------------------------------------------------

enum TranscribePlan {
    None,
    WhisperCli { bin: PathBuf, model: PathBuf },
    Whisper { bin: PathBuf, model: PathBuf },
}

fn validate_whisper_model_path(path: &Path) -> Result<PathBuf, CliError> {
    let raw = path.to_str().ok_or_else(|| {
        CliError::bad_request(
            "bad_request",
            "PHONE_CLI_WHISPER_MODEL path must be valid UTF-8",
        )
    })?;
    if raw.trim().is_empty()
        || raw.contains('\0')
        || raw.chars().any(char::is_control)
        || raw.starts_with('-')
        || raw.trim_start().starts_with('-')
    {
        return Err(CliError::bad_request(
            "unsafe_path",
            "PHONE_CLI_WHISPER_MODEL must be a valid regular file path without control characters or a leading '-'",
        ));
    }

    let meta = fs::symlink_metadata(path).map_err(|err| {
        CliError::bad_request(
            "unsafe_path",
            format!(
                "PHONE_CLI_WHISPER_MODEL could not be inspected ({}): {err}",
                path.display()
            ),
        )
    })?;
    if meta.file_type().is_symlink() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "refusing symbolic link PHONE_CLI_WHISPER_MODEL: {}",
                path.display()
            ),
        ));
    }
    if !meta.is_file() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!(
                "PHONE_CLI_WHISPER_MODEL is not a regular file: {}",
                path.display()
            ),
        ));
    }

    fs::canonicalize(path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!(
                "failed to canonicalize PHONE_CLI_WHISPER_MODEL {}: {err}",
                path.display()
            ),
        )
    })
}

fn resolve_transcribe_plan(
    config: &WatchRunConfig,
    notes: &mut Vec<String>,
) -> Result<TranscribePlan, CliError> {
    if config.transcribe == WatchTranscribeMode::None {
        return Ok(TranscribePlan::None);
    }

    let whisper_cli = resolve_tool("whisper-cli", &config.whisper_cli_tool);
    let whisper_py = resolve_tool("whisper", &config.whisper_tool);

    if whisper_cli.is_none() && whisper_py.is_none() {
        if config.transcribe == WatchTranscribeMode::Whisper {
            return Err(CliError::runtime(
                "missing_dependency",
                "neither whisper-cli nor whisper found on PATH; --transcribe whisper requires a local Whisper CLI",
            )
            .with_hint(WHISPER_INSTALL_HINT));
        }
        notes.push(
            "neither whisper-cli nor whisper found on PATH; skipped local audio transcription"
                .to_string(),
        );
        return Ok(TranscribePlan::None);
    }

    let chosen_name = if whisper_cli.is_some() {
        "whisper-cli"
    } else {
        "whisper"
    };
    let Some(model_raw) = config.whisper_model_path.as_deref() else {
        if config.transcribe == WatchTranscribeMode::Whisper {
            return Err(CliError::runtime(
                "missing_dependency",
                format!("{chosen_name} found on PATH but PHONE_CLI_WHISPER_MODEL is unset"),
            )
            .with_hint("set PHONE_CLI_WHISPER_MODEL=/path/to/local-model"));
        }
        notes.push(format!(
            "{chosen_name} found on PATH but PHONE_CLI_WHISPER_MODEL is unset; skipped transcription (set PHONE_CLI_WHISPER_MODEL=/path/to/local-model)"
        ));
        return Ok(TranscribePlan::None);
    };

    let model = validate_whisper_model_path(model_raw)?;
    if let Some(cli_bin) = whisper_cli {
        return Ok(TranscribePlan::WhisperCli {
            bin: cli_bin,
            model,
        });
    }
    if let Some(py_bin) = whisper_py {
        return Ok(TranscribePlan::Whisper { bin: py_bin, model });
    }
    Ok(TranscribePlan::None)
}

fn run_transcribe_pass(
    plan: &TranscribePlan,
    audio_path: Option<&Path>,
    notes: &mut Vec<String>,
) -> Result<(&'static str, Option<String>), CliError> {
    let Some(audio) = audio_path else {
        let already_noted = notes.iter().any(|n| n.contains("audio"));
        if !matches!(plan, TranscribePlan::None) && !already_noted {
            notes.push("no audio track available; skipped transcription".to_string());
        }
        return Ok(("none", None));
    };

    match plan {
        TranscribePlan::None => Ok(("none", None)),
        TranscribePlan::WhisperCli { bin, model } => {
            let transcript = run_whisper_cli(bin, model, audio)?;
            Ok(("whisper-cli", transcript))
        }
        TranscribePlan::Whisper { bin, model } => {
            let transcript = run_whisper_python(bin, model, audio)?;
            Ok(("whisper", transcript))
        }
    }
}

fn run_whisper_cli(
    bin: &Path,
    model: &Path,
    audio_path: &Path,
) -> Result<Option<String>, CliError> {
    let canon_audio = fs::canonicalize(audio_path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!(
                "failed to canonicalize audio {}: {err}",
                audio_path.display()
            ),
        )
    })?;
    let temp_dir = PrivateTempDir::create("phone-watch-whisper")?;
    let out_prefix = temp_dir.path().join("transcript");
    let args = vec![
        "-m".to_string(),
        safe_tool_path(model),
        "-f".to_string(),
        safe_tool_path(&canon_audio),
        "--no-timestamps".to_string(),
        "-otxt".to_string(),
        "-of".to_string(),
        safe_tool_path(&out_prefix),
    ];

    let run = run_command_bounded(
        bin,
        &args,
        Some(temp_dir.path()),
        WHISPER_TIMEOUT,
        MAX_TRANSCRIPT_BYTES,
        MAX_STDERR_BYTES,
    )?;
    if !run.status.success() {
        let stderr = String::from_utf8_lossy(&run.stderr);
        return Err(CliError::runtime(
            "transcribe_error",
            format!("whisper-cli failed: {}", stderr.trim()),
        ));
    }

    let txt_path = temp_dir.path().join("transcript.txt");
    let raw_text = if fs::symlink_metadata(&txt_path).is_ok() {
        let bytes = read_regular_file_bounded(
            &txt_path,
            MAX_TRANSCRIPT_BYTES as u64,
            "whisper-cli transcript",
        )?;
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        String::from_utf8_lossy(&run.stdout).into_owned()
    };

    let cleaned = normalize_extracted_text(&raw_text);
    Ok((!cleaned.is_empty()).then_some(cleaned))
}

fn run_whisper_python(
    bin: &Path,
    model: &Path,
    audio_path: &Path,
) -> Result<Option<String>, CliError> {
    let canon_audio = fs::canonicalize(audio_path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!(
                "failed to canonicalize audio {}: {err}",
                audio_path.display()
            ),
        )
    })?;
    let temp_dir = PrivateTempDir::create("phone-watch-whisper")?;
    let args = vec![
        safe_tool_path(&canon_audio),
        "--model".to_string(),
        safe_tool_path(model),
        "--output_format".to_string(),
        "txt".to_string(),
        "--output_dir".to_string(),
        safe_tool_path(temp_dir.path()),
    ];

    let run = run_command_bounded(
        bin,
        &args,
        Some(temp_dir.path()),
        WHISPER_TIMEOUT,
        MAX_STDERR_BYTES,
        MAX_STDERR_BYTES,
    )?;
    if !run.status.success() {
        let stderr = String::from_utf8_lossy(&run.stderr);
        return Err(CliError::runtime(
            "transcribe_error",
            format!("whisper failed: {}", stderr.trim()),
        ));
    }

    let expected_name = canon_audio
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|stem| format!("{stem}.txt"));
    let txt_path = locate_whisper_txt_output(temp_dir.path(), expected_name.as_deref())?;
    let Some(path) = txt_path else {
        return Ok(None);
    };

    let bytes =
        read_regular_file_bounded(&path, MAX_TRANSCRIPT_BYTES as u64, "whisper transcript")?;
    let cleaned = normalize_extracted_text(&String::from_utf8_lossy(&bytes));
    Ok((!cleaned.is_empty()).then_some(cleaned))
}

fn locate_whisper_txt_output(
    temp_dir: &Path,
    expected_name: Option<&str>,
) -> Result<Option<PathBuf>, CliError> {
    let canon_tmp = fs::canonicalize(temp_dir).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to canonicalize temp dir: {err}"),
        )
    })?;

    if let Some(name) = expected_name {
        let candidate = canon_tmp.join(name);
        if fs::symlink_metadata(&candidate).is_ok() {
            let safe = confine_relative_path(&canon_tmp, name, "whisper transcript")?;
            return Ok(Some(safe));
        }
    }

    let entries = fs::read_dir(&canon_tmp).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to read whisper output directory: {err}"),
        )
    })?;
    let mut found: Vec<PathBuf> = Vec::new();
    for entry_res in entries {
        let entry = entry_res.map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to inspect whisper output entry: {err}"),
            )
        })?;
        let path = entry.path();
        let is_txt = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"));
        if !is_txt {
            continue;
        }
        let meta = fs::symlink_metadata(&path).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to stat whisper output {}: {err}", path.display()),
            )
        })?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!(
                    "refusing non-regular whisper transcript file: {}",
                    path.display()
                ),
            ));
        }
        let canon = fs::canonicalize(&path).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to canonicalize {}: {err}", path.display()),
            )
        })?;
        if !canon.starts_with(&canon_tmp) {
            return Err(CliError::bad_request(
                "unsafe_path",
                "refusing whisper transcript escaping temp directory",
            ));
        }
        found.push(canon);
    }

    found.sort();
    Ok(found.into_iter().next())
}

// ---------------------------------------------------------------------------
// Report construction and compact / markdown / json formatting
// ---------------------------------------------------------------------------

fn build_watch_report(
    config: &WatchRunConfig,
    extracted: &ExtractedSource,
    ocr_results: &[Option<String>],
    ocr_provider: &str,
    transcribe_provider: &str,
    transcript: Option<String>,
    notes: Vec<String>,
) -> WatchReport {
    let mut unique_hashes: HashSet<&str> = HashSet::with_capacity(extracted.frames.len());
    let mut loop_inputs: Vec<LoopStateItem> = Vec::with_capacity(extracted.frames.len());
    let mut timeline: Vec<WatchTimelineEntry> = Vec::with_capacity(extracted.frames.len());
    let mut prev_sig: Option<String> = None;
    let mut scene_changes = 0usize;

    for (idx, frame) in extracted.frames.iter().enumerate() {
        unique_hashes.insert(frame.frame_sha256.as_str());
        let (signature, state_id) = frame_state_signature(extracted.source_kind, frame);
        let scene_change = prev_sig
            .as_deref()
            .is_some_and(|prev| prev != signature.as_str());
        if scene_change {
            scene_changes += 1;
        }
        prev_sig = Some(signature.clone());

        loop_inputs.push(LoopStateItem {
            step: frame.step,
            signature,
            state_id,
            title: frame.title.clone(),
        });

        let ocr_text = ocr_results.get(idx).cloned().flatten();
        timeline.push(WatchTimelineEntry {
            step: frame.step,
            elapsed_ms: frame.elapsed_ms,
            frame_path: frame.frame_rel.clone(),
            frame_sha256: frame.frame_sha256.clone(),
            app: frame.app.clone(),
            title: frame.title.clone(),
            screen_key: frame.screen_key.clone(),
            scene_change,
            ocr_text,
        });
    }

    let loops = detect_loops(&loop_inputs, config.loop_threshold);

    WatchReport {
        schema_version: WATCH_SCHEMA_VERSION,
        source_kind: extracted.source_kind,
        input: config.input.display().to_string(),
        platform: extracted.platform.clone(),
        total_frames: extracted.frames.len(),
        unique_frames: unique_hashes.len(),
        scene_changes,
        loop_threshold: config.loop_threshold,
        loops,
        ocr_provider: ocr_provider.to_string(),
        transcribe_provider: transcribe_provider.to_string(),
        transcript,
        notes,
        timeline,
    }
}

/// Renders a [`WatchReport`] as compact plain text.
#[must_use]
pub fn format_watch_compact(report: &WatchReport, out_path: Option<&Path>) -> String {
    let mut out = String::new();
    let _ = write!(
        out,
        "watch: source={} frames={} unique={} scene_changes={} loops={} ocr={} transcribe={}",
        report.source_kind.as_str(),
        report.total_frames,
        report.unique_frames,
        report.scene_changes,
        report.loops.len(),
        report.ocr_provider,
        report.transcribe_provider
    );
    if let Some(plat) = report.platform.as_deref() {
        let _ = write!(out, " platform={plat}");
    }

    if !report.loops.is_empty() {
        out.push_str("\nloops:");
        for lp in &report.loops {
            let _ = write!(
                out,
                "\n  - {} (period={}, reps={}, steps={}-{}): {}",
                lp.kind.as_str(),
                lp.period,
                lp.repetitions,
                lp.start_step,
                lp.end_step,
                lp.summary
            );
        }
    }

    if let Some(tx) = report.transcript.as_deref() {
        let _ = write!(out, "\ntranscript: {}", collapse_inline(tx));
    }

    if !report.notes.is_empty() {
        out.push_str("\nnotes:");
        for note in &report.notes {
            let _ = write!(out, "\n  - {note}");
        }
    }

    if !report.timeline.is_empty() {
        out.push_str("\ntimeline:");
        for entry in &report.timeline {
            let short_sha = &entry.frame_sha256[..entry.frame_sha256.len().min(12)];
            let _ = write!(out, "\n  step {} (+{}ms)", entry.step, entry.elapsed_ms);
            if let Some(key) = entry.screen_key.as_deref() {
                let _ = write!(out, " [{key}]");
            }
            if let Some(title) = entry.title.as_deref() {
                let _ = write!(out, " \"{}\"", collapse_inline(title));
            }
            let _ = write!(out, " sha={short_sha}");
            if entry.scene_change {
                out.push_str(" [changed]");
            }
            if let Some(ocr) = entry.ocr_text.as_deref() {
                let _ = write!(out, " ocr=\"{}\"", collapse_inline(ocr));
            }
        }
    }

    if let Some(dest) = out_path {
        let _ = write!(out, "\nout: {}", dest.display());
    }
    out
}

/// Renders a [`WatchReport`] as clean Markdown.
#[must_use]
pub fn format_watch_markdown(report: &WatchReport, out_path: Option<&Path>) -> String {
    let mut md = String::new();
    md.push_str("# Phone Watch Report\n\n");
    let plat_seg = report
        .platform
        .as_deref()
        .map_or_else(String::new, |p| format!(" | platform: `{p}`"));
    let _ = writeln!(
        md,
        "> source: `{}`{plat_seg} | frames: {} | unique: {} | scene changes: {} | loops: {} | ocr: `{}` | transcribe: `{}`\n",
        report.source_kind.as_str(),
        report.total_frames,
        report.unique_frames,
        report.scene_changes,
        report.loops.len(),
        report.ocr_provider,
        report.transcribe_provider
    );
    let _ = writeln!(md, "- **Input:** `{}`", report.input);
    if let Some(dest) = out_path {
        let _ = writeln!(md, "- **Output file:** `{}`", dest.display());
    }

    md.push_str("\n## Loops\n\n");
    if report.loops.is_empty() {
        md.push_str("_(no loops detected)_\n");
    } else {
        for lp in &report.loops {
            let _ = writeln!(
                md,
                "- **{}** (period {}, {} repetitions, steps {}-{}): {}",
                lp.kind.as_str(),
                lp.period,
                lp.repetitions,
                lp.start_step,
                lp.end_step,
                lp.summary
            );
        }
    }

    if let Some(tx) = report.transcript.as_deref() {
        md.push_str("\n## Transcript\n\n");
        let _ = writeln!(md, "{tx}");
    }

    if !report.notes.is_empty() {
        md.push_str("\n## Notes\n\n");
        for note in &report.notes {
            let _ = writeln!(md, "- {note}");
        }
    }

    md.push_str("\n## Timeline\n\n");
    if report.timeline.is_empty() {
        md.push_str("_(no frames)_\n");
    } else {
        for entry in &report.timeline {
            let short_sha = &entry.frame_sha256[..entry.frame_sha256.len().min(12)];
            let _ = write!(md, "- **Step {}** (`+{}ms`)", entry.step, entry.elapsed_ms);
            if let Some(title) = entry.title.as_deref() {
                let _ = write!(md, " {}", collapse_inline(title));
            }
            if let Some(key) = entry.screen_key.as_deref() {
                let _ = write!(md, " (`{key}`, `sha256:{short_sha}`)");
            } else {
                let _ = write!(md, " (`sha256:{short_sha}`)");
            }
            if entry.scene_change {
                md.push_str(" `[scene-change]`");
            }
            md.push('\n');
            if let Some(ocr) = entry.ocr_text.as_deref() {
                let _ = writeln!(md, "  OCR: {}", collapse_inline(ocr));
            }
        }
    }

    md.trim_end().to_string()
}

/// Formats a [`WatchOutcome`] into [`CommandOutput`] for `compact`, `markdown`, or `json`.
#[must_use]
pub fn format_watch_output(outcome: &WatchOutcome, format: OutputFormat) -> CommandOutput {
    let text = match format {
        OutputFormat::Markdown => {
            format_watch_markdown(&outcome.report, outcome.out_path.as_deref())
        }
        OutputFormat::Compact | OutputFormat::Json => {
            format_watch_compact(&outcome.report, outcome.out_path.as_deref())
        }
    };

    let mut payload = serde_json::to_value(&outcome.report).unwrap_or_else(|_| json!({}));
    if let (Some(dest), Some(obj)) = (outcome.out_path.as_deref(), payload.as_object_mut()) {
        obj.insert("outPath".to_string(), json!(dest.display().to_string()));
    }

    CommandOutput::ok(text, payload)
}

fn render_report_for_file(
    report: &WatchReport,
    dest: &Path,
    format: OutputFormat,
    format_explicit: bool,
) -> Result<String, CliError> {
    let ext = dest
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    let effective = if format_explicit || format != OutputFormat::Compact {
        format
    } else if ext.as_deref() == Some("json") {
        OutputFormat::Json
    } else if matches!(ext.as_deref(), Some("md" | "markdown")) {
        OutputFormat::Markdown
    } else {
        OutputFormat::Compact
    };

    let mut rendered = match effective {
        OutputFormat::Json => serde_json::to_string_pretty(report).map_err(|err| {
            CliError::runtime(
                "serialize_error",
                format!("failed to serialize watch report: {err}"),
            )
        })?,
        OutputFormat::Markdown => format_watch_markdown(report, None),
        OutputFormat::Compact => format_watch_compact(report, None),
    };
    if !rendered.ends_with('\n') {
        rendered.push('\n');
    }
    Ok(rendered)
}

// ---------------------------------------------------------------------------
// Private 0o700 temp dir, bounded child execution, tool resolution, utilities
// ---------------------------------------------------------------------------

struct PrivateTempDir {
    path: PathBuf,
}

impl PrivateTempDir {
    fn create(prefix: &str) -> Result<Self, CliError> {
        let base = std::env::temp_dir();
        let pid = std::process::id();
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());

        for _ in 0..64 {
            let seq = WATCH_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let candidate = base.join(format!("{prefix}-{pid}-{ts}-{seq}"));
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt as _;
                builder.mode(0o700);
            }
            match builder.create(&candidate) {
                Ok(()) => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt as _;
                        fs::set_permissions(&candidate, fs::Permissions::from_mode(0o700))
                            .map_err(|err| {
                                let _ = fs::remove_dir_all(&candidate);
                                CliError::runtime(
                                    "io_error",
                                    format!(
                                        "failed to set 0700 permissions on temp dir {}: {err}",
                                        candidate.display()
                                    ),
                                )
                            })?;
                    }
                    return Ok(Self { path: candidate });
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
                Err(err) => {
                    return Err(CliError::runtime(
                        "io_error",
                        format!(
                            "failed to create private temp dir {}: {err}",
                            candidate.display()
                        ),
                    ));
                }
            }
        }

        Err(CliError::runtime(
            "io_error",
            "failed to allocate a unique private temporary directory",
        ))
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for PrivateTempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[derive(Debug)]
pub(crate) struct BoundedCommandOutput {
    pub(crate) status: ExitStatus,
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: Vec<u8>,
}

struct PipeDrain {
    handle: JoinHandle<()>,
    rx: mpsc::Receiver<Vec<u8>>,
}

fn spawn_pipe_drain<R: io::Read + Send + 'static>(mut reader: R, max_bytes: usize) -> PipeDrain {
    let (tx, rx) = mpsc::sync_channel(1);
    let handle = thread::spawn(move || {
        let mut kept = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let remaining = max_bytes.saturating_sub(kept.len());
                    if remaining > 0 {
                        kept.extend_from_slice(&buf[..n.min(remaining)]);
                    }
                }
            }
        }
        let _ = tx.send(kept);
    });
    PipeDrain { handle, rx }
}

fn collect_pipe_drain(
    drain: Option<PipeDrain>,
    deadline: Instant,
    bin: &Path,
    timeout: Duration,
) -> Result<Vec<u8>, CliError> {
    let Some(PipeDrain { handle, rx }) = drain else {
        return Ok(Vec::new());
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    match rx.recv_timeout(remaining) {
        Ok(bytes) => {
            let _ = handle.join();
            Ok(bytes)
        }
        Err(mpsc::RecvTimeoutError::Timeout) => Err(CliError::runtime(
            "timeout",
            format!(
                "{} timed out after {}s waiting for output pipes to close",
                bin.file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("child process"),
                timeout.as_secs()
            ),
        )),
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            let _ = handle.join();
            Ok(Vec::new())
        }
    }
}

pub(crate) fn run_command_bounded(
    bin: &Path,
    args: &[String],
    cwd: Option<&Path>,
    timeout: Duration,
    max_stdout: usize,
    max_stderr: usize,
) -> Result<BoundedCommandOutput, CliError> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }

    let mut child = cmd.spawn().map_err(|err| {
        CliError::runtime(
            "process_error",
            format!("failed to start {}: {err}", bin.display()),
        )
    })?;

    let stdout_drain = child
        .stdout
        .take()
        .map(|pipe| spawn_pipe_drain(pipe, max_stdout));
    let stderr_drain = child
        .stderr
        .take()
        .map(|pipe| spawn_pipe_drain(pipe, max_stderr));

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(CHILD_POLL_INTERVAL),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(CliError::runtime(
                    "timeout",
                    format!(
                        "{} timed out after {}s",
                        bin.file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("child process"),
                        timeout.as_secs()
                    ),
                ));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(CliError::runtime(
                    "process_error",
                    format!("failed waiting for {}: {err}", bin.display()),
                ));
            }
        }
    };

    let stdout = collect_pipe_drain(stdout_drain, deadline, bin, timeout)?;
    let stderr = collect_pipe_drain(stderr_drain, deadline, bin, timeout)?;

    Ok(BoundedCommandOutput {
        status,
        stdout,
        stderr,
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

fn format_ffmpeg_fps(fps: f64) -> String {
    let formatted = format!("{fps:.4}");
    let trimmed = formatted.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() {
        "1".to_string()
    } else {
        trimmed.to_string()
    }
}

fn sha256_hex_lower(bytes: &[u8]) -> String {
    let digest = sha256_digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn normalize_extracted_text(raw: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for line in raw.lines() {
        let cleaned: String = line
            .chars()
            .filter(|c| !c.is_control() || *c == '\t')
            .collect();
        let trimmed = cleaned.trim();
        if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
    }
    lines.join("\n")
}

fn collapse_inline(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}
