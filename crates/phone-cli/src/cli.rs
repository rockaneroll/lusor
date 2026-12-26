//! Command-line argument parsing for `phone` / `phone-cli`.
//!
//! Global flags (`--device`/`-d`, `--platform`, `--wda-url`, `--cloud`, `--session`/`--id`,
//! `--json`, `--version`/`-V`, `--help`/`-h`) may appear anywhere on the command line.

use lusor_drivers::interact::{parse_snapshot_ref, Point, Selector, Target};
use lusor_format::Platform;
use serde_json::{json, Value};

use crate::output::CliError;

/// Package version reported by `--version`.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Top-level help message printed by `phone --help`.
pub const ROOT_USAGE: &str = "\
phone: unified zero-LLM-key CLI and MCP server for iPhone (built-in zero-Xcode iOS 27+) and Android

Usage:
  phone [global options] <command> [args]

Commands:
  devices                              List local iPhones, Androids, or Cloud phones
  doctor [ios|android|cloud]           Check built-in iOS 27+, Android adb, or Lusor Cloud
  snapshot (tree) [-i]                 Read UI tree with generational seq + e0..eN refs
  read [-i]                            Read current screen as clean Markdown
  tap <ref|x y|--text|...>             Tap by snapshot ref, coordinates, or selector
  type <text> [options]                Type text into focused field or target element
  swipe <dir|x1 y1 x2 y2>              Swipe by direction or coordinates
  scroll <up|down|left|right>          Scroll the screen by direction and amount
  press <key>                          Press a hardware or keyboard key
  open <app-or-url>                    Open an app alias, bundle/package ID, or URL
  screenshot [path] [--base64]         Capture the screen as PNG
  browser (cdp) <tabs|ws|url|eval|call> Inspect iOS 27+ Safari/WebView or Android Chrome/WebView
  map <show|route|validate|sanitize|record> Inspect, route, validate, scrub, or record app maps
  walk [options]                       Explore an app locally via BFS with zero LLM API keys
  live [options]                       Serve a local loopback browser Live View with overlays
  record [options]                     Record timestamped steps, PNG frames, and optional video/audio
  watch <dir-or-video> [options]       Analyze a recording or video for loops, OCR, and audio
  skill [show|install]                 Print or install the agent SKILL.md
  mcp                                  Run the stdio JSON-RPC 2.0 MCP server

Global Options (accepted anywhere):
  -d, --device <id>                    Target device serial, UDID, or cloud device ID
  --platform <ios|android>             Force mobile platform
  --wda-url <url>                      Optional iPhone WebDriverAgent URL (tunnel, iproxy, simulator)
  --cloud                              Run against Lusor Cloud Phones (requires LUSOR_API_KEY)
  --session, --id <name>               Session name (auto-defaults per device)
  --format <compact|markdown|json>     Output format (alias: md for markdown)
  --json                               Output structured JSON on every command
  -V, --version                        Print version
  -h, --help                           Show help
";

/// Output format controlled by `--format` or `--json`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum OutputFormat {
    /// Compact token-efficient plain text.
    #[default]
    Compact,
    /// Clean human- and agent-readable Markdown.
    Markdown,
    /// Structured JSON envelope.
    Json,
}

impl OutputFormat {
    /// Parses `compact`, `markdown` (alias `md`), or `json`, case-insensitively.
    ///
    /// # Errors
    ///
    /// Returns exit-2 [`CliError`] for unrecognized format names.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "compact" => Ok(Self::Compact),
            "markdown" | "md" => Ok(Self::Markdown),
            "json" => Ok(Self::Json),
            other => Err(CliError::bad_request(
                "bad_request",
                format!("unknown --format \"{other}\": expected compact, markdown, or json"),
            )),
        }
    }

    /// Returns the canonical lowercase format label.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Compact => "compact",
            Self::Markdown => "markdown",
            Self::Json => "json",
        }
    }
}

/// Wire protocol requested for `phone browser ws`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowserProtocol {
    /// Apple `WebKit` Inspector Protocol (native on iOS 27+).
    Webkit,
    /// Chrome `DevTools` Protocol (native on Android, compatibility shim on iOS).
    Cdp,
}

impl BrowserProtocol {
    /// Parses `webkit` or `cdp`, case-insensitively.
    ///
    /// # Errors
    ///
    /// Returns exit-2 [`CliError`] for unrecognized protocol names.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "webkit" => Ok(Self::Webkit),
            "cdp" => Ok(Self::Cdp),
            other => Err(CliError::bad_request(
                "bad_request",
                format!("unknown --protocol \"{other}\": expected webkit or cdp"),
            )),
        }
    }

    /// Returns the canonical lowercase protocol name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Webkit => "webkit",
            Self::Cdp => "cdp",
        }
    }
}

/// Global options parsed from anywhere in argv.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GlobalOptions {
    /// Target device identifier (Android serial, iOS UDID, or cloud device ID).
    pub device: Option<String>,
    /// Explicit platform override (`ios` or `android`).
    pub platform: Option<Platform>,
    /// Explicit iPhone `WebDriverAgent` URL.
    pub wda_url: Option<String>,
    /// Route commands to Lusor Cloud instead of local drivers.
    pub cloud: bool,
    /// Session identifier persisted in `~/.phone-cli/sessions/<key>.json`.
    pub session: Option<String>,
    /// Emit structured JSON output instead of text.
    pub json: bool,
    /// Selected output format (`compact`, `markdown`, or `json`).
    pub format: OutputFormat,
    /// Whether `--format` or `--json` was explicitly set by the caller.
    pub format_explicit: bool,
}

impl GlobalOptions {
    /// Returns the effective output format for normal commands (`Compact` by default).
    #[must_use]
    pub const fn output_format(&self) -> OutputFormat {
        if self.json {
            OutputFormat::Json
        } else {
            self.format
        }
    }

    /// Returns the effective output format for `phone read` (`Markdown` unless overridden).
    #[must_use]
    pub const fn read_output_format(&self) -> OutputFormat {
        if self.json {
            OutputFormat::Json
        } else if self.format_explicit {
            self.format
        } else {
            OutputFormat::Markdown
        }
    }
}

/// Cardinal direction used by `swipe` and `scroll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    /// Upward direction.
    Up,
    /// Downward direction.
    Down,
    /// Leftward direction.
    Left,
    /// Rightward direction.
    Right,
}

impl Direction {
    /// Parses a direction string (`up`, `down`, `left`, `right`), case-insensitively.
    ///
    /// # Errors
    ///
    /// Returns [`CliError`] if the token is not a recognized direction.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "up" => Ok(Self::Up),
            "down" => Ok(Self::Down),
            "left" => Ok(Self::Left),
            "right" => Ok(Self::Right),
            other => Err(CliError::bad_request(
                "bad_request",
                format!("unknown direction \"{other}\": expected up, down, left, or right"),
            )),
        }
    }

    /// Returns the lowercase canonical direction label.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Left => "left",
            Self::Right => "right",
        }
    }
}

/// Optional target scope for `phone doctor [ios|android|cloud]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DoctorTarget {
    /// Check all local drivers (and cloud if `--cloud` is set).
    All,
    /// Check iOS drivers only.
    Ios,
    /// Check Android `adb` driver only.
    Android,
    /// Check Lusor Cloud auth and connectivity only.
    Cloud,
}

/// Parsed `phone tap` specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TapSpec {
    /// Resolved target (`Ref`, `Selector`, or `Coords`).
    pub target: Target,
}

/// Parsed `phone type` specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TypeSpec {
    /// Text to type into the field.
    pub text: String,
    /// Optional target element to focus/fill (`--ref` or `--text`/`--desc`/`--res`).
    pub target: Option<Target>,
    /// Whether to clear the field before typing.
    pub clear: bool,
    /// Whether to press Enter after typing.
    pub submit: bool,
}

/// Parsed `phone swipe` specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SwipeSpec {
    /// Explicit coordinate swipe `(start -> end)`.
    Coords {
        /// Starting screen point.
        start: Point,
        /// Ending screen point.
        end: Point,
        /// Swipe duration in milliseconds.
        duration_ms: u32,
    },
    /// Directional swipe computed from screen dimensions.
    Directed {
        /// Swipe direction.
        direction: Direction,
        /// Swipe duration in milliseconds.
        duration_ms: u32,
    },
}

/// Parsed `phone browser` (alias `phone cdp`) subcommand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CdpAction {
    /// List open Safari, Chrome, or `WebView` tabs.
    Tabs {
        /// Optional local TCP port.
        port: Option<u16>,
    },
    /// Print or serve a loopback `DevTools` / `WebKit` Inspector WebSocket endpoint.
    Ws {
        /// Optional local TCP port.
        port: Option<u16>,
        /// Optional tab ID or 0-based tab index.
        tab: Option<String>,
        /// Optional wire protocol (`webkit` or `cdp`).
        protocol: Option<BrowserProtocol>,
        /// Enable CDP compatibility translation on iOS `WebKit` Inspector.
        cdp_compat: bool,
    },
    /// Evaluate a JavaScript expression in the active or selected tab.
    Eval {
        /// JavaScript expression to evaluate.
        expression: String,
        /// Optional local TCP port.
        port: Option<u16>,
        /// Optional tab ID or 0-based tab index.
        tab: Option<String>,
    },
    /// Read the active tab URL, or navigate it when `target_url` is provided.
    Url {
        /// Optional URL to navigate to.
        target_url: Option<String>,
        /// Optional local TCP port.
        port: Option<u16>,
        /// Optional tab ID or 0-based tab index.
        tab: Option<String>,
    },
    /// Execute a raw JSON-RPC method (CDP on Android, `WebKit` Inspector on iOS).
    Call {
        /// Protocol method name (e.g. `DOM.getDocument`, `Runtime.evaluate`).
        method: String,
        /// JSON object parameters (defaults to `{}`).
        params: Value,
        /// Optional local TCP port.
        port: Option<u16>,
        /// Optional tab ID or 0-based tab index.
        tab: Option<String>,
    },
}

/// Alias for [`CdpAction`] matching the primary `phone browser` verb.
pub type BrowserAction = CdpAction;

/// Agent target for `phone skill install --agent <agent>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkillAgent {
    /// Claude Code.
    Claude,
    /// `OpenAI` Codex.
    Codex,
    /// Cursor IDE.
    Cursor,
    /// `OpenClaw`.
    OpenClaw,
    /// Hermes agent.
    Hermes,
    /// Pi coding agent.
    Pi,
}

impl SkillAgent {
    /// Parses a supported agent name.
    ///
    /// # Errors
    ///
    /// Returns [`CliError`] when the name is unrecognized.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            "cursor" => Ok(Self::Cursor),
            "openclaw" => Ok(Self::OpenClaw),
            "hermes" => Ok(Self::Hermes),
            "pi" => Ok(Self::Pi),
            other => Err(CliError::bad_request(
                "bad_request",
                format!(
                    "unknown --agent \"{other}\": expected claude, codex, cursor, openclaw, hermes, or pi"
                ),
            )),
        }
    }

    /// Returns the canonical lowercase agent identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Cursor => "cursor",
            Self::OpenClaw => "openclaw",
            Self::Hermes => "hermes",
            Self::Pi => "pi",
        }
    }
}

/// Install scope for `phone skill install`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SkillScope {
    /// Install into the user's home directory (`~/.claude/skills/...`).
    #[default]
    User,
    /// Install into the current working directory (`./.claude/skills/...`).
    Project,
}

impl SkillScope {
    /// Parses `user` or `project`.
    ///
    /// # Errors
    ///
    /// Returns [`CliError`] for any other value.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "user" => Ok(Self::User),
            "project" => Ok(Self::Project),
            other => Err(CliError::bad_request(
                "bad_request",
                format!("unknown --scope \"{other}\": expected user or project"),
            )),
        }
    }

    /// Returns the canonical lowercase scope name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Project => "project",
        }
    }
}

/// Sub-action for `phone skill`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SkillAction {
    /// Print the `SKILL.md` text.
    Show,
    /// Write `SKILL.md` into the resolved agent or target directory.
    Install {
        /// Optional named agent destination.
        agent: Option<SkillAgent>,
        /// Install scope (`user` or `project`).
        scope: SkillScope,
        /// Optional explicit target directory.
        target: Option<String>,
    },
}

/// Output format supported by `phone map show`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MapShowFormat {
    /// Compact plain-text screen and edge listing.
    Compact,
    /// Markdown screen and edge listing.
    Markdown,
    /// Pretty-printed canonical `app-map.json`.
    Json,
    /// Mermaid `flowchart LR` diagram.
    Mermaid,
}

impl MapShowFormat {
    /// Parses `compact`, `markdown` (alias `md`), `json`, or `mermaid`, case-insensitively.
    ///
    /// # Errors
    ///
    /// Returns exit-2 [`CliError`] for unrecognized format names.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "compact" => Ok(Self::Compact),
            "markdown" | "md" => Ok(Self::Markdown),
            "json" => Ok(Self::Json),
            "mermaid" => Ok(Self::Mermaid),
            other => Err(CliError::bad_request(
                "bad_request",
                format!(
                    "unknown --format \"{other}\": expected compact, markdown, json, or mermaid"
                ),
            )),
        }
    }

    /// Returns the canonical lowercase format label.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Compact => "compact",
            Self::Markdown => "markdown",
            Self::Json => "json",
            Self::Mermaid => "mermaid",
        }
    }
}

/// Source of an `AppMap` for read-only commands and MCP tools.
#[derive(Debug, Clone, PartialEq)]
pub enum MapInput {
    /// Read from a file path on disk.
    Path {
        /// File path to read.
        path: String,
        /// Require a `.json` file extension (enforced for read-only MCP calls).
        require_json_ext: bool,
    },
    /// Read from an inline JSON object (used by read-only MCP tools).
    Inline(Value),
}

/// Sub-action for `phone map`.
#[derive(Debug, Clone, PartialEq)]
pub enum MapAction {
    /// `phone map show <path> [--format compact|markdown|json|mermaid]`
    Show {
        /// Map source (file path or inline JSON).
        input: MapInput,
        /// Optional explicit display format override (e.g. `Mermaid`).
        format: Option<MapShowFormat>,
    },
    /// `phone map route <path> --to <target> [--app <app>] [--from-title <title>] [--max-depth <n>]`
    Route {
        /// Map source (file path or inline JSON).
        input: MapInput,
        /// Target step label.
        to: String,
        /// Optional app package or bundle identifier.
        app: Option<String>,
        /// Optional starting screen title.
        from_title: Option<String>,
        /// Optional maximum BFS depth (`1..=8`).
        max_depth: Option<usize>,
    },
    /// `phone map validate <path> [--strict]`
    Validate {
        /// Map source (file path or inline JSON).
        input: MapInput,
        /// Require `sanitized == true` and reject raw `point` edges.
        strict: bool,
    },
    /// `phone map sanitize <in-path> [--out <out-path> | --in-place] [--drop-points]`
    Sanitize {
        /// Input map file path.
        in_path: String,
        /// Optional output file path.
        out_path: Option<String>,
        /// Overwrite `in_path` atomically in place.
        in_place: bool,
        /// Remove raw coordinate-only `point` edges (true by default).
        drop_points: bool,
    },
    /// `phone map record [--out <path>] [--steps <n>] [--interval-ms <n>] [--sanitize]`
    Record {
        /// Optional output path written atomically during and after recording.
        out_path: Option<String>,
        /// Maximum number of live screen polls (default 10).
        steps: usize,
        /// Delay between consecutive screen polls in milliseconds (default 1000).
        interval_ms: u64,
        /// Automatically sanitize the recorded map before writing or printing.
        sanitize: bool,
    },
}

/// Parsed `phone walk` specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalkSpec {
    /// Optional app alias or package/bundle ID to launch first.
    pub app: Option<String>,
    /// Maximum tap steps to execute (default 20).
    pub max_steps: usize,
    /// Maximum BFS depth from the initial screen (default 3).
    pub max_depth: usize,
    /// Optional path to write the final `app-map.json`.
    pub out_path: Option<String>,
    /// Optional path to write atomic checkpoints after each step.
    pub checkpoint_path: Option<String>,
    /// Optional path to load a prior checkpoint before continuing.
    pub resume_path: Option<String>,
    /// Automatically run `phone map sanitize` on the final map.
    pub sanitize: bool,
    /// Read-only inspection of current screen candidates and denylisted controls.
    pub dry_run: bool,
}

/// Parsed `phone live` specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveSpec {
    /// Optional loopback port (`None` or `Some(0)` binds an ephemeral port).
    pub port: Option<u16>,
    /// Polling interval in milliseconds (`100..=10000`, default `500`).
    pub interval_ms: u64,
    /// Disable interactive control endpoints (`POST /action` always returns `403`).
    pub read_only: bool,
    /// Open the Live View URL in the default browser after binding.
    pub open: bool,
}

/// Parsed `phone record` specification.
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(clippy::struct_excessive_bools)]
pub struct RecordSpec {
    /// Optional output directory (defaults to `./phone-recording-<unix-ms>`).
    pub out_dir: Option<String>,
    /// Maximum steps to record (`1..=500`, default `30`).
    pub max_steps: usize,
    /// Delay between consecutive steps in milliseconds (`200..=10000`, default `1000`).
    pub interval_ms: u64,
    /// Optional maximum recording duration in seconds (`1..=600`).
    pub duration_s: Option<u64>,
    /// Record or stitch `<out>/recording.mp4`.
    pub video: bool,
    /// Capture host audio into `<out>/audio.wav` (and mux when `--video` is set).
    pub audio: bool,
    /// Optional explicit audio input device name (requires `--audio`).
    pub audio_device: Option<String>,
    /// Redact PII and secrets before writing `steps.json` and `replay.sh`.
    pub sanitize: bool,
    /// Emit an executable shell-quoted `<out>/replay.sh` script.
    pub script: bool,
}

/// OCR mode for `phone watch`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum WatchOcrMode {
    /// Use local `tesseract` if found on `PATH`, else skip OCR cleanly.
    #[default]
    Auto,
    /// Require local `tesseract` on `PATH`.
    Tesseract,
    /// Use an opt-in user-configured vision chat/completions endpoint (`--byok-url`, `--byok-model`).
    Byok,
    /// Disable OCR completely.
    None,
}

impl WatchOcrMode {
    /// Parses `auto`, `tesseract`, `byok`, or `none`, case-insensitively.
    ///
    /// # Errors
    ///
    /// Returns exit-2 [`CliError`] for unrecognized OCR modes.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "auto" => Ok(Self::Auto),
            "tesseract" => Ok(Self::Tesseract),
            "byok" => Ok(Self::Byok),
            "none" => Ok(Self::None),
            other => Err(CliError::bad_request(
                "bad_request",
                format!("unknown --ocr \"{other}\": expected auto, tesseract, byok, or none"),
            )),
        }
    }

    /// Returns the canonical lowercase OCR mode label.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Tesseract => "tesseract",
            Self::Byok => "byok",
            Self::None => "none",
        }
    }
}

/// Audio transcription mode for `phone watch`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum WatchTranscribeMode {
    /// Use local `whisper-cli` or `whisper` with `PHONE_CLI_WHISPER_MODEL` if available and audio exists, else skip cleanly.
    #[default]
    Auto,
    /// Require a local Whisper CLI (`whisper-cli` or `whisper`) and `PHONE_CLI_WHISPER_MODEL`.
    Whisper,
    /// Disable audio transcription completely.
    None,
}

impl WatchTranscribeMode {
    /// Parses `auto`, `whisper`, or `none`, case-insensitively.
    ///
    /// # Errors
    ///
    /// Returns exit-2 [`CliError`] for unrecognized transcription modes.
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "auto" => Ok(Self::Auto),
            "whisper" => Ok(Self::Whisper),
            "none" => Ok(Self::None),
            other => Err(CliError::bad_request(
                "bad_request",
                format!("unknown --transcribe \"{other}\": expected auto, whisper, or none"),
            )),
        }
    }

    /// Returns the canonical lowercase transcription mode label.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Whisper => "whisper",
            Self::None => "none",
        }
    }
}

/// Parsed `phone watch` specification.
#[derive(Debug, Clone, PartialEq)]
pub struct WatchSpec {
    /// Input `phone record` directory, `steps.json`, or standalone video file path.
    pub input: String,
    /// OCR strategy (`auto`, `tesseract`, `byok`, or `none`).
    pub ocr: WatchOcrMode,
    /// Audio transcription strategy (`auto`, `whisper`, or `none`).
    pub transcribe: WatchTranscribeMode,
    /// Optional user-configured vision chat/completions endpoint URL (required when `--ocr byok`).
    pub byok_url: Option<String>,
    /// Optional model name for BYOK vision OCR (required when `--ocr byok`).
    pub byok_model: Option<String>,
    /// Maximum frames to analyze (`1..=500`, default `60`).
    pub max_frames: usize,
    /// Keyframe extraction rate for standalone videos (`0.1..=10.0`, default `1.0`).
    pub fps: f64,
    /// Minimum consecutive repetitions for stall/cycle detection (`2..=20`, default `3`).
    pub loop_threshold: usize,
    /// Optional file path to write the rendered report atomically (`0o600`).
    pub out_path: Option<String>,
}

/// Parsed CLI command.
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    /// Show usage help.
    Help(Option<String>),
    /// Show CLI version.
    Version,
    /// `phone devices`
    Devices,
    /// `phone doctor [ios|android|cloud]`
    Doctor(DoctorTarget),
    /// `phone snapshot` (alias `tree`)
    Snapshot {
        /// Filter output to interactive elements while preserving stamped refs.
        interactive: bool,
    },
    /// `phone read` (clean Markdown screen output by default)
    Read {
        /// Filter output to interactive elements while preserving stamped refs.
        interactive: bool,
    },
    /// `phone tap ...`
    Tap(TapSpec),
    /// `phone type ...`
    Type(TypeSpec),
    /// `phone swipe ...`
    Swipe(SwipeSpec),
    /// `phone scroll <dir> [--amount <f>]`
    Scroll {
        /// Direction to scroll content.
        direction: Direction,
        /// Fraction of screen dimension to travel (`0.05..=0.95`, default `0.6`).
        amount: f64,
    },
    /// `phone press <key>`
    Press {
        /// Canonical key name.
        key: String,
    },
    /// `phone open <app-or-url>`
    Open {
        /// App name, package/bundle ID, or URL.
        target: String,
    },
    /// `phone screenshot [path] [--base64]`
    Screenshot {
        /// Optional file path to save PNG bytes.
        path: Option<String>,
        /// Include base64-encoded PNG data in output.
        base64: bool,
    },
    /// `phone browser` (alias `phone cdp`) `<tabs|ws|url|eval|call>`
    Cdp(CdpAction),
    /// `phone map <show|route|validate|sanitize|record>`
    Map(MapAction),
    /// `phone walk [options]`
    Walk(WalkSpec),
    /// `phone live [options]`
    Live(LiveSpec),
    /// `phone record [options]`
    Record(RecordSpec),
    /// `phone watch <recording-dir-or-video> [options]`
    Watch(WatchSpec),
    /// `phone skill [show|install]`
    Skill(SkillAction),
    /// `phone mcp`
    Mcp,
}

/// Fully parsed CLI invocation.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedCli {
    /// Extracted global options.
    pub global: GlobalOptions,
    /// Parsed command to execute.
    pub command: Command,
}

/// Parses a slice of CLI arguments (excluding `argv[0]`).
///
/// # Errors
///
/// Returns exit-2 [`CliError`] on unrecognized flags, missing values, or malformed arguments.
#[allow(clippy::too_many_lines)]
pub fn parse_args(args: &[String]) -> Result<ParsedCli, CliError> {
    let mut global = GlobalOptions::default();
    let mut json_flag = false;
    let mut format_flag: Option<OutputFormat> = None;
    let mut mermaid_format = false;
    let mut rest: Vec<String> = Vec::with_capacity(args.len());
    let mut want_help = false;
    let mut want_version = false;
    let mut after_double_dash = false;
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if after_double_dash {
            rest.push(args[idx].clone());
            idx += 1;
            continue;
        }
        if arg == "--" {
            after_double_dash = true;
            rest.push(args[idx].clone());
            idx += 1;
            continue;
        }

        match arg {
            "-h" | "--help" => {
                want_help = true;
                idx += 1;
            }
            "-V" | "--version" => {
                want_version = true;
                idx += 1;
            }
            "--cloud" => {
                global.cloud = true;
                idx += 1;
            }
            "--json" => {
                json_flag = true;
                idx += 1;
            }
            "--format" => {
                let val = take_next_value(args, &mut idx, arg)?;
                if val.trim().eq_ignore_ascii_case("mermaid") {
                    if format_flag.is_some() || mermaid_format {
                        return Err(CliError::bad_request(
                            "bad_request",
                            "--format is given more than once",
                        ));
                    }
                    mermaid_format = true;
                } else {
                    if mermaid_format {
                        return Err(CliError::bad_request(
                            "bad_request",
                            "--format is given more than once",
                        ));
                    }
                    set_unique_format(&mut format_flag, OutputFormat::parse(&val)?)?;
                }
            }
            "-d" | "--device" => {
                let val = take_next_value(args, &mut idx, arg)?;
                set_unique(&mut global.device, val, "--device")?;
            }
            "--platform" => {
                let val = take_next_value(args, &mut idx, arg)?;
                let plat = parse_platform(&val)?;
                if global.platform.is_some() {
                    return Err(CliError::bad_request(
                        "bad_request",
                        "--platform is given more than once",
                    ));
                }
                global.platform = Some(plat);
            }
            "--wda-url" => {
                let val = take_next_value(args, &mut idx, arg)?;
                set_unique(&mut global.wda_url, val, "--wda-url")?;
            }
            "--session" | "--id" => {
                let val = take_next_value(args, &mut idx, arg)?;
                set_unique(&mut global.session, val, "--session")?;
            }
            _ => {
                if let Some(val) = arg.strip_prefix("--format=") {
                    let non_empty = require_non_empty(val, "--format")?;
                    if non_empty.trim().eq_ignore_ascii_case("mermaid") {
                        if format_flag.is_some() || mermaid_format {
                            return Err(CliError::bad_request(
                                "bad_request",
                                "--format is given more than once",
                            ));
                        }
                        mermaid_format = true;
                    } else {
                        if mermaid_format {
                            return Err(CliError::bad_request(
                                "bad_request",
                                "--format is given more than once",
                            ));
                        }
                        set_unique_format(&mut format_flag, OutputFormat::parse(&non_empty)?)?;
                    }
                    idx += 1;
                } else if let Some(val) = arg
                    .strip_prefix("--device=")
                    .or_else(|| arg.strip_prefix("-d="))
                {
                    set_unique(
                        &mut global.device,
                        require_non_empty(val, "--device")?,
                        "--device",
                    )?;
                    idx += 1;
                } else if let Some(val) = arg.strip_prefix("--platform=") {
                    let plat = parse_platform(val)?;
                    if global.platform.is_some() {
                        return Err(CliError::bad_request(
                            "bad_request",
                            "--platform is given more than once",
                        ));
                    }
                    global.platform = Some(plat);
                    idx += 1;
                } else if let Some(val) = arg.strip_prefix("--wda-url=") {
                    set_unique(
                        &mut global.wda_url,
                        require_non_empty(val, "--wda-url")?,
                        "--wda-url",
                    )?;
                    idx += 1;
                } else if let Some(val) = arg
                    .strip_prefix("--session=")
                    .or_else(|| arg.strip_prefix("--id="))
                {
                    set_unique(
                        &mut global.session,
                        require_non_empty(val, "--session")?,
                        "--session",
                    )?;
                    idx += 1;
                } else {
                    rest.push(args[idx].clone());
                    idx += 1;
                }
            }
        }
    }

    if json_flag {
        if mermaid_format {
            return Err(CliError::bad_request(
                "bad_request",
                "cannot combine --json with --format mermaid; pass only one",
            ));
        }
        if let Some(fmt) = format_flag {
            if fmt != OutputFormat::Json {
                return Err(CliError::bad_request(
                    "bad_request",
                    format!(
                        "cannot combine --json with --format {}; pass only one",
                        fmt.as_str()
                    ),
                ));
            }
        }
        global.json = true;
        global.format = OutputFormat::Json;
        global.format_explicit = true;
    } else if let Some(fmt) = format_flag {
        global.json = fmt == OutputFormat::Json;
        global.format = fmt;
        global.format_explicit = true;
    }

    if want_version {
        return Ok(ParsedCli {
            global,
            command: Command::Version,
        });
    }

    let first_verb = rest.first().filter(|s| !s.starts_with('-')).cloned();
    if want_help || rest.is_empty() {
        return Ok(ParsedCli {
            global,
            command: Command::Help(first_verb),
        });
    }

    let verb = rest[0].as_str();
    let tail = &rest[1..];
    if mermaid_format && verb != "map" {
        return Err(CliError::bad_request(
            "bad_request",
            "unknown --format \"mermaid\": expected compact, markdown, or json",
        ));
    }
    let command = match verb {
        "devices" => parse_devices(tail)?,
        "doctor" => parse_doctor(tail)?,
        "snapshot" | "tree" => parse_snapshot(tail)?,
        "read" => parse_read(tail)?,
        "tap" => Command::Tap(parse_tap(tail)?),
        "type" => Command::Type(parse_type(tail)?),
        "swipe" => Command::Swipe(parse_swipe(tail)?),
        "scroll" => parse_scroll(tail)?,
        "press" => parse_press(tail)?,
        "open" => parse_open(tail)?,
        "screenshot" => parse_screenshot(tail)?,
        "browser" | "cdp" => Command::Cdp(parse_cdp(tail)?),
        "map" => Command::Map(parse_map(tail, mermaid_format)?),
        "walk" => Command::Walk(parse_walk(tail)?),
        "live" => Command::Live(parse_live(tail)?),
        "record" => Command::Record(parse_record(tail)?),
        "watch" => Command::Watch(parse_watch(tail)?),
        "skill" => Command::Skill(parse_skill(tail)?),
        "mcp" => parse_mcp(tail)?,
        other if other.starts_with('-') => {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{other}\""),
            ));
        }
        other => {
            return Err(CliError::bad_request(
                "unknown_command",
                format!("unknown command \"{other}\"; run `phone --help` to list commands"),
            ));
        }
    };

    Ok(ParsedCli { global, command })
}

/// Returns help text for the root command or a specific subcommand.
#[must_use]
pub fn usage_for(verb: Option<&str>) -> &'static str {
    match verb {
        Some("devices") => "Usage: phone devices [--cloud] [--wda-url <url>] [--json]\n",
        Some("doctor") => "Usage: phone doctor [ios|android|cloud] [--wda-url <url>] [--cloud] [--json]\n",
        Some("snapshot" | "tree") => "Usage: phone snapshot [--interactive|-i] [--format <compact|markdown|json>] [--device <id>] [--platform <ios|android>] [--cloud] [--json]\n",
        Some("read") => "Usage: phone read [--interactive|-i] [--format <compact|markdown|json>] [--device <id>] [--platform <ios|android>] [--cloud] [--json]\n",
        Some("tap") => "Usage: phone tap <ref> [--seq <n>]\n       phone tap <x> <y>\n       phone tap --text|--desc|--res <val> [--index <n>]\n",
        Some("type") => "Usage: phone type <text> [--ref <eN> [--seq <n>] | --text|--desc|--res <val> [--index <n>]] [--clear] [--submit]\n",
        Some("swipe") => "Usage: phone swipe <up|down|left|right> [--ms <n>]\n       phone swipe <x1> <y1> <x2> <y2> [--ms <n>]\n",
        Some("scroll") => "Usage: phone scroll <up|down|left|right> [--amount <0.05..0.95>]\n",
        Some("press") => "Usage: phone press <home|back|enter|backspace|tab|escape|up|down|left|right|recent|search|volume-up|volume-down|power>\n",
        Some("open") => "Usage: phone open <app-name|bundle-id|package-name|url>\n",
        Some("screenshot") => "Usage: phone screenshot [path] [--base64]\n",
        Some("browser" | "cdp") => "Usage: phone browser <tabs|ws|url [new-url]|eval <js>|call <method> [params-json]> [--port <n>] [--tab <id-or-index>] [--protocol <webkit|cdp>] [--cdp-compat]\n       (alias: phone cdp ...)\n",
        Some("map") => "Usage: phone map show <path> [--format compact|markdown|json|mermaid]\n       phone map route <path> --to <target> [--app <app>] [--from-title <title>] [--max-depth <n>]\n       phone map validate <path> [--strict]\n       phone map sanitize <in-path> [--out <out-path> | --in-place] [--drop-points]\n       phone map record [--out <path>] [--steps <n>] [--interval-ms <n>] [--sanitize]\n",
        Some("walk") => "Usage: phone walk [--app <app-or-alias>] [--max-steps <n>] [--max-depth <n>] [--out <path>] [--checkpoint <path>] [--resume <path>] [--sanitize] [--dry-run]\n",
        Some("live") => "Usage: phone live [--port <0..65535>] [--interval-ms <100..10000>] [--read-only] [--open] [--device <id>] [--platform <ios|android>] [--wda-url <url>] [--json]\n",
        Some("record") => "Usage: phone record [--out <dir>] [--max-steps <1..500>] [--interval-ms <200..10000>] [--duration-s <1..600>] [--video] [--audio] [--audio-device <name>] [--sanitize] [--script] [--device <id>] [--platform <ios|android>] [--wda-url <url>] [--format <compact|markdown|json>] [--json]\n",
        Some("watch") => "Usage: phone watch <recording-dir-or-video> [--ocr auto|tesseract|byok|none] [--transcribe auto|whisper|none] [--byok-url <url>] [--byok-model <name>] [--max-frames <1..500>] [--fps <0.1..10.0>] [--loop-threshold <2..20>] [--out <path>] [--format <compact|markdown|json>] [--json]\n",
        Some("skill") => "Usage: phone skill [show|install] [--agent claude|codex|cursor|openclaw|hermes|pi] [--scope user|project] [--target <dir>]\n",
        Some("mcp") => "Usage: phone mcp [--device <id>] [--platform <ios|android>] [--wda-url <url>] [--cloud]\n",
        _ => ROOT_USAGE,
    }
}

fn set_unique_format(slot: &mut Option<OutputFormat>, value: OutputFormat) -> Result<(), CliError> {
    if slot.is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            "--format is given more than once",
        ));
    }
    *slot = Some(value);
    Ok(())
}

fn take_next_value(args: &[String], idx: &mut usize, flag: &str) -> Result<String, CliError> {
    let Some(val) = args.get(*idx + 1) else {
        return Err(CliError::bad_request(
            "bad_request",
            format!("{flag} requires a value"),
        ));
    };
    *idx += 2;
    require_non_empty(val, flag)
}

fn take_opt_value(args: &[String], idx: &mut usize, flag: &str) -> Result<String, CliError> {
    let arg = args[*idx].as_str();
    if let Some((_, val)) = arg.split_once('=') {
        *idx += 1;
        return require_non_empty(val, flag);
    }
    take_next_value(args, idx, flag)
}

fn require_non_empty(val: &str, flag: &str) -> Result<String, CliError> {
    if val.trim().is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            format!("{flag} requires a non-empty value"),
        ));
    }
    Ok(val.to_string())
}

fn set_unique(slot: &mut Option<String>, value: String, flag: &str) -> Result<(), CliError> {
    if slot.is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            format!("{flag} is given more than once"),
        ));
    }
    *slot = Some(value);
    Ok(())
}

fn parse_platform(raw: &str) -> Result<Platform, CliError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ios" | "iphone" => Ok(Platform::Ios),
        "android" => Ok(Platform::Android),
        other => Err(CliError::bad_request(
            "bad_request",
            format!("unknown --platform \"{other}\": expected ios or android"),
        )),
    }
}

fn parse_devices(args: &[String]) -> Result<Command, CliError> {
    if let Some(first) = args.first() {
        return Err(CliError::bad_request(
            "bad_request",
            format!("devices takes no arguments (got \"{first}\")"),
        ));
    }
    Ok(Command::Devices)
}

fn parse_mcp(args: &[String]) -> Result<Command, CliError> {
    if let Some(first) = args.first() {
        return Err(CliError::bad_request(
            "bad_request",
            format!("mcp takes no positional arguments (got \"{first}\")"),
        ));
    }
    Ok(Command::Mcp)
}

fn parse_doctor(args: &[String]) -> Result<Command, CliError> {
    if args.is_empty() {
        return Ok(Command::Doctor(DoctorTarget::All));
    }
    if args.len() > 1 {
        return Err(CliError::bad_request(
            "bad_request",
            format!("doctor accepts at most one target (got \"{}\")", args[1]),
        ));
    }
    let target = match args[0].trim().to_ascii_lowercase().as_str() {
        "ios" | "iphone" => DoctorTarget::Ios,
        "android" => DoctorTarget::Android,
        "cloud" => DoctorTarget::Cloud,
        other => {
            return Err(CliError::bad_request(
                "bad_request",
                format!("unknown doctor target \"{other}\": expected ios, android, or cloud"),
            ));
        }
    };
    Ok(Command::Doctor(target))
}

fn parse_snapshot(args: &[String]) -> Result<Command, CliError> {
    let mut interactive = false;
    for arg in args {
        match arg.as_str() {
            "-i" | "--interactive" => interactive = true,
            other => {
                return Err(CliError::bad_request(
                    "bad_request",
                    format!("unexpected argument \"{other}\" for snapshot"),
                ));
            }
        }
    }
    Ok(Command::Snapshot { interactive })
}

fn parse_read(args: &[String]) -> Result<Command, CliError> {
    let mut interactive = false;
    for arg in args {
        match arg.as_str() {
            "-i" | "--interactive" => interactive = true,
            other => {
                return Err(CliError::bad_request(
                    "bad_request",
                    format!("unexpected argument \"{other}\" for read"),
                ));
            }
        }
    }
    Ok(Command::Read { interactive })
}

#[allow(clippy::too_many_lines)]
fn parse_tap(args: &[String]) -> Result<TapSpec, CliError> {
    let mut text: Option<String> = None;
    let mut desc: Option<String> = None;
    let mut res: Option<String> = None;
    let mut index: Option<usize> = None;
    let mut seq: Option<u64> = None;
    let mut ref_flag: Option<String> = None;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg == "--text" || arg.starts_with("--text=") {
            let val = take_opt_value(args, &mut idx, "--text")?;
            set_unique(&mut text, val, "--text")?;
        } else if arg == "--desc" || arg.starts_with("--desc=") {
            let val = take_opt_value(args, &mut idx, "--desc")?;
            set_unique(&mut desc, val, "--desc")?;
        } else if arg == "--res" || arg.starts_with("--res=") {
            let val = take_opt_value(args, &mut idx, "--res")?;
            set_unique(&mut res, val, "--res")?;
        } else if arg == "--ref" || arg.starts_with("--ref=") {
            let val = take_opt_value(args, &mut idx, "--ref")?;
            set_unique(&mut ref_flag, val, "--ref")?;
        } else if arg == "--index" || arg.starts_with("--index=") {
            let val = take_opt_value(args, &mut idx, "--index")?;
            let parsed = val.parse::<usize>().map_err(|_| {
                CliError::bad_request("bad_request", "--index must be a non-negative integer")
            })?;
            index = Some(parsed);
        } else if arg == "--seq" || arg.starts_with("--seq=") {
            let val = take_opt_value(args, &mut idx, "--seq")?;
            let parsed = val.parse::<u64>().map_err(|_| {
                CliError::bad_request("bad_request", "--seq must be a non-negative integer")
            })?;
            seq = Some(parsed);
        } else if arg.starts_with('-') && arg.parse::<i32>().is_err() {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for tap"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    let selector_count =
        usize::from(text.is_some()) + usize::from(desc.is_some()) + usize::from(res.is_some());
    if selector_count > 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "pass only one of --text, --desc, or --res",
        ));
    }

    if selector_count == 1 {
        if !positionals.is_empty() || ref_flag.is_some() || seq.is_some() {
            return Err(CliError::bad_request(
                "bad_request",
                "do not combine --text/--desc/--res with positional ref/coords or --seq",
            ));
        }
        let mut sel = if let Some(v) = text {
            Selector::text(v)
        } else if let Some(v) = desc {
            Selector::desc(v)
        } else {
            Selector::res(res.unwrap_or_default())
        };
        if let Some(i) = index {
            sel = sel.with_index(i);
        }
        return Ok(TapSpec {
            target: Target::Selector(sel),
        });
    }

    if index.is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            "--index requires --text, --desc, or --res",
        ));
    }

    if let Some(r) = ref_flag {
        if !positionals.is_empty() {
            return Err(CliError::bad_request(
                "bad_request",
                "do not combine --ref with positional arguments",
            ));
        }
        validate_ref_syntax(&r, seq)?;
        return Ok(TapSpec {
            target: Target::Ref { r#ref: r, seq },
        });
    }

    match positionals.len() {
        1 => {
            let r = positionals.remove(0);
            validate_ref_syntax(&r, seq)?;
            Ok(TapSpec {
                target: Target::Ref { r#ref: r, seq },
            })
        }
        2 => {
            if seq.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--seq cannot be combined with x y coordinates",
                ));
            }
            let x = parse_coord(&positionals[0], "x")?;
            let y = parse_coord(&positionals[1], "y")?;
            Ok(TapSpec {
                target: Target::Coords(Point { x, y }),
            })
        }
        _ => Err(CliError::bad_request(
            "bad_request",
            "tap expects <ref>, <x> <y>, or --text|--desc|--res <val>",
        )),
    }
}

#[allow(clippy::too_many_lines)]
fn parse_type(args: &[String]) -> Result<TypeSpec, CliError> {
    let mut ref_flag: Option<String> = None;
    let mut seq: Option<u64> = None;
    let mut sel_text: Option<String> = None;
    let mut sel_desc: Option<String> = None;
    let mut sel_res: Option<String> = None;
    let mut index: Option<usize> = None;
    let mut clear = false;
    let mut submit = false;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg == "--clear" {
            clear = true;
            idx += 1;
        } else if arg == "--submit" {
            submit = true;
            idx += 1;
        } else if arg == "--ref" || arg.starts_with("--ref=") {
            let val = take_opt_value(args, &mut idx, "--ref")?;
            set_unique(&mut ref_flag, val, "--ref")?;
        } else if arg == "--seq" || arg.starts_with("--seq=") {
            let val = take_opt_value(args, &mut idx, "--seq")?;
            let parsed = val.parse::<u64>().map_err(|_| {
                CliError::bad_request("bad_request", "--seq must be a non-negative integer")
            })?;
            seq = Some(parsed);
        } else if arg == "--text" || arg.starts_with("--text=") {
            let val = take_opt_value(args, &mut idx, "--text")?;
            set_unique(&mut sel_text, val, "--text")?;
        } else if arg == "--desc" || arg.starts_with("--desc=") {
            let val = take_opt_value(args, &mut idx, "--desc")?;
            set_unique(&mut sel_desc, val, "--desc")?;
        } else if arg == "--res" || arg.starts_with("--res=") {
            let val = take_opt_value(args, &mut idx, "--res")?;
            set_unique(&mut sel_res, val, "--res")?;
        } else if arg == "--index" || arg.starts_with("--index=") {
            let val = take_opt_value(args, &mut idx, "--index")?;
            let parsed = val.parse::<usize>().map_err(|_| {
                CliError::bad_request("bad_request", "--index must be a non-negative integer")
            })?;
            index = Some(parsed);
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for type"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    if positionals.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "type requires a single <text> argument",
        ));
    }
    let text = positionals.remove(0);
    if text.is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "type text must not be empty",
        ));
    }

    let sel_count = usize::from(sel_text.is_some())
        + usize::from(sel_desc.is_some())
        + usize::from(sel_res.is_some());
    if sel_count > 1 || (sel_count > 0 && ref_flag.is_some()) {
        return Err(CliError::bad_request(
            "bad_request",
            "pass at most one target (--ref, --text, --desc, or --res)",
        ));
    }

    let target = if let Some(r) = ref_flag {
        if index.is_some() {
            return Err(CliError::bad_request(
                "bad_request",
                "--index cannot be combined with --ref",
            ));
        }
        validate_ref_syntax(&r, seq)?;
        Some(Target::Ref { r#ref: r, seq })
    } else if sel_count == 1 {
        if seq.is_some() {
            return Err(CliError::bad_request(
                "bad_request",
                "--seq cannot be combined with --text/--desc/--res",
            ));
        }
        let mut sel = if let Some(v) = sel_text {
            Selector::text(v)
        } else if let Some(v) = sel_desc {
            Selector::desc(v)
        } else {
            Selector::res(sel_res.unwrap_or_default())
        };
        if let Some(i) = index {
            sel = sel.with_index(i);
        }
        Some(Target::Selector(sel))
    } else {
        if seq.is_some() || index.is_some() {
            return Err(CliError::bad_request(
                "bad_request",
                "--seq requires --ref and --index requires --text/--desc/--res",
            ));
        }
        None
    };

    Ok(TypeSpec {
        text,
        target,
        clear,
        submit,
    })
}

fn parse_swipe(args: &[String]) -> Result<SwipeSpec, CliError> {
    let mut duration_ms: u32 = 300;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--ms" || arg.starts_with("--ms=") {
            let val = take_opt_value(args, &mut idx, "--ms")?;
            let parsed = val
                .parse::<u32>()
                .ok()
                .filter(|&n| (1..=60_000).contains(&n))
                .ok_or_else(|| {
                    CliError::bad_request(
                        "bad_request",
                        "--ms must be an integer between 1 and 60000",
                    )
                })?;
            duration_ms = parsed;
        } else if arg.starts_with('-') && arg.parse::<i32>().is_err() {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for swipe"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    match positionals.len() {
        1 => {
            let direction = Direction::parse(&positionals[0])?;
            Ok(SwipeSpec::Directed {
                direction,
                duration_ms,
            })
        }
        4 => {
            let x1 = parse_coord(&positionals[0], "x1")?;
            let y1 = parse_coord(&positionals[1], "y1")?;
            let x2 = parse_coord(&positionals[2], "x2")?;
            let y2 = parse_coord(&positionals[3], "y2")?;
            Ok(SwipeSpec::Coords {
                start: Point { x: x1, y: y1 },
                end: Point { x: x2, y: y2 },
                duration_ms,
            })
        }
        _ => Err(CliError::bad_request(
            "bad_request",
            "swipe expects <up|down|left|right> or <x1> <y1> <x2> <y2>",
        )),
    }
}

fn parse_scroll(args: &[String]) -> Result<Command, CliError> {
    let mut amount: f64 = 0.6;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--amount" || arg.starts_with("--amount=") {
            let val = take_opt_value(args, &mut idx, "--amount")?;
            let parsed = val
                .parse::<f64>()
                .ok()
                .filter(|&v| v.is_finite() && v > 0.0 && v <= 1.0)
                .ok_or_else(|| {
                    CliError::bad_request(
                        "bad_request",
                        "--amount must be a finite number in (0.0, 1.0]",
                    )
                })?;
            amount = parsed;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for scroll"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    if positionals.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "scroll expects a single direction: up, down, left, or right",
        ));
    }
    let direction = Direction::parse(&positionals[0])?;
    Ok(Command::Scroll { direction, amount })
}

/// Normalizes a `phone press <key>` argument into its canonical key name.
///
/// # Errors
///
/// Returns [`CliError`] if the key name is unsupported.
pub fn normalize_press_key_name(raw: &str) -> Result<String, CliError> {
    let key = match raw.trim().to_ascii_lowercase().as_str() {
        "home" => "home",
        "back" => "back",
        "enter" | "return" => "enter",
        "backspace" | "delete" | "del" => "backspace",
        "tab" => "tab",
        "escape" | "esc" => "escape",
        "up" | "arrow-up" | "arrow_up" | "arrowup" => "up",
        "down" | "arrow-down" | "arrow_down" | "arrowdown" => "down",
        "left" | "arrow-left" | "arrow_left" | "arrowleft" => "left",
        "right" | "arrow-right" | "arrow_right" | "arrowright" => "right",
        "recent" | "recents" | "app_switcher" | "app-switcher" => "recent",
        "search" => "search",
        "volume-up" | "volume_up" | "vol-up" | "volup" => "volume-up",
        "volume-down" | "volume_down" | "vol-down" | "voldown" => "volume-down",
        "power" | "lock" => "power",
        other => {
            return Err(CliError::bad_request(
                "bad_request",
                format!(
                    "unsupported key \"{other}\": expected home, back, enter, backspace, tab, escape, up, down, left, right, recent, search, volume-up, volume-down, or power"
                ),
            ));
        }
    };
    Ok(key.to_string())
}

fn parse_press(args: &[String]) -> Result<Command, CliError> {
    if args.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "press expects a single key name (e.g. home, back, enter, power)",
        ));
    }
    let key = normalize_press_key_name(&args[0])?;
    Ok(Command::Press { key })
}

fn parse_open(args: &[String]) -> Result<Command, CliError> {
    if args.len() != 1 || args[0].trim().is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "open expects a single <app-or-url> argument",
        ));
    }
    Ok(Command::Open {
        target: args[0].trim().to_string(),
    })
}

fn parse_screenshot(args: &[String]) -> Result<Command, CliError> {
    let mut base64 = false;
    let mut path: Option<String> = None;

    for arg in args {
        match arg.as_str() {
            "--base64" => base64 = true,
            other if other.starts_with('-') => {
                return Err(CliError::bad_request(
                    "unsupported_option",
                    format!("unknown option \"{other}\" for screenshot"),
                ));
            }
            other => {
                if path.is_some() {
                    return Err(CliError::bad_request(
                        "bad_request",
                        "screenshot accepts at most one output path",
                    ));
                }
                path = Some(other.to_string());
            }
        }
    }

    Ok(Command::Screenshot { path, base64 })
}

#[allow(clippy::too_many_lines)]
fn parse_cdp(args: &[String]) -> Result<CdpAction, CliError> {
    if args.is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "browser expects a subcommand: tabs, ws, url, eval, or call",
        ));
    }
    let sub = args[0].as_str();
    let mut port: Option<u16> = None;
    let mut tab: Option<String> = None;
    let mut protocol: Option<BrowserProtocol> = None;
    let mut cdp_compat = false;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 1usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg == "--port" || arg.starts_with("--port=") {
            let val = take_opt_value(args, &mut idx, "--port")?;
            let parsed = val.parse::<u16>().ok().filter(|&p| p > 0).ok_or_else(|| {
                CliError::bad_request("bad_request", "--port must be an integer from 1 to 65535")
            })?;
            port = Some(parsed);
        } else if arg == "--tab" || arg.starts_with("--tab=") {
            let val = take_opt_value(args, &mut idx, "--tab")?;
            set_unique(&mut tab, val, "--tab")?;
        } else if arg == "--protocol" || arg.starts_with("--protocol=") {
            let val = take_opt_value(args, &mut idx, "--protocol")?;
            let parsed = BrowserProtocol::parse(&val)?;
            if protocol.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--protocol is given more than once",
                ));
            }
            protocol = Some(parsed);
        } else if arg == "--cdp-compat" {
            cdp_compat = true;
            idx += 1;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for browser"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    if sub != "ws" && (protocol.is_some() || cdp_compat) {
        return Err(CliError::bad_request(
            "bad_request",
            "--protocol and --cdp-compat are only valid with `phone browser ws`",
        ));
    }

    match sub {
        "tabs" => {
            if !positionals.is_empty() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "browser tabs takes no positional arguments",
                ));
            }
            Ok(CdpAction::Tabs { port })
        }
        "ws" => {
            if !positionals.is_empty() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "browser ws takes no positional arguments",
                ));
            }
            if protocol == Some(BrowserProtocol::Webkit) && cdp_compat {
                return Err(CliError::bad_request(
                    "bad_request",
                    "cannot combine --protocol webkit with --cdp-compat",
                ));
            }
            let effective_compat = cdp_compat || protocol == Some(BrowserProtocol::Cdp);
            Ok(CdpAction::Ws {
                port,
                tab,
                protocol,
                cdp_compat: effective_compat,
            })
        }
        "eval" => {
            if positionals.is_empty() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "browser eval requires a JavaScript expression",
                ));
            }
            Ok(CdpAction::Eval {
                expression: positionals.join(" "),
                port,
                tab,
            })
        }
        "url" => {
            if positionals.len() > 1 {
                return Err(CliError::bad_request(
                    "bad_request",
                    "browser url accepts at most one URL argument",
                ));
            }
            Ok(CdpAction::Url {
                target_url: positionals.into_iter().next(),
                port,
                tab,
            })
        }
        "call" => {
            if positionals.is_empty() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "browser call requires a JSON-RPC method name",
                ));
            }
            if positionals.len() > 2 {
                return Err(CliError::bad_request(
                    "bad_request",
                    "browser call accepts <method> and an optional JSON object [params-json]",
                ));
            }
            let method = positionals[0].trim().to_string();
            if method.is_empty() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "browser call method must not be empty",
                ));
            }
            let params = if let Some(raw_params) = positionals.get(1) {
                let parsed: Value = serde_json::from_str(raw_params).map_err(|err| {
                    CliError::bad_request(
                        "bad_request",
                        format!("browser call params must be valid JSON: {err}"),
                    )
                })?;
                if !parsed.is_object() {
                    return Err(CliError::bad_request(
                        "bad_request",
                        "browser call params must be a JSON object (e.g. '{\"depth\":1}')",
                    ));
                }
                parsed
            } else {
                json!({})
            };
            Ok(CdpAction::Call {
                method,
                params,
                port,
                tab,
            })
        }
        other => Err(CliError::bad_request(
            "bad_request",
            format!(
                "unknown browser subcommand \"{other}\": expected tabs, ws, url, eval, or call"
            ),
        )),
    }
}

fn parse_map(args: &[String], mermaid_format: bool) -> Result<MapAction, CliError> {
    if args.is_empty() {
        return Err(CliError::bad_request(
            "bad_request",
            "map expects a subcommand: show, route, validate, sanitize, or record",
        ));
    }
    let sub = args[0].as_str();
    let tail = &args[1..];
    if mermaid_format && sub != "show" {
        return Err(CliError::bad_request(
            "bad_request",
            "unknown --format \"mermaid\": expected compact, markdown, or json",
        ));
    }

    match sub {
        "show" => parse_map_show(tail, mermaid_format),
        "route" => parse_map_route(tail),
        "validate" => parse_map_validate(tail),
        "sanitize" => parse_map_sanitize(tail),
        "record" => parse_map_record(tail),
        other => Err(CliError::bad_request(
            "bad_request",
            format!(
                "unknown map subcommand \"{other}\": expected show, route, validate, sanitize, or record"
            ),
        )),
    }
}

fn parse_map_show(args: &[String], mermaid_format: bool) -> Result<MapAction, CliError> {
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for map show"),
            ));
        }
        positionals.push(args[idx].clone());
        idx += 1;
    }
    if positionals.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "map show expects a single <path> argument",
        ));
    }
    Ok(MapAction::Show {
        input: MapInput::Path {
            path: positionals.remove(0),
            require_json_ext: false,
        },
        format: mermaid_format.then_some(MapShowFormat::Mermaid),
    })
}

fn parse_map_route(args: &[String]) -> Result<MapAction, CliError> {
    let mut to: Option<String> = None;
    let mut app: Option<String> = None;
    let mut from_title: Option<String> = None;
    let mut max_depth: Option<usize> = None;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg == "--to" || arg.starts_with("--to=") {
            let val = take_opt_value(args, &mut idx, "--to")?;
            set_unique(&mut to, val, "--to")?;
        } else if arg == "--app" || arg.starts_with("--app=") {
            let val = take_opt_value(args, &mut idx, "--app")?;
            set_unique(&mut app, val, "--app")?;
        } else if arg == "--from-title" || arg.starts_with("--from-title=") {
            let val = take_opt_value(args, &mut idx, "--from-title")?;
            set_unique(&mut from_title, val, "--from-title")?;
        } else if arg == "--max-depth" || arg.starts_with("--max-depth=") {
            let val = take_opt_value(args, &mut idx, "--max-depth")?;
            let parsed = val
                .parse::<usize>()
                .ok()
                .filter(|&d| (1..=8).contains(&d))
                .ok_or_else(|| {
                    CliError::bad_request(
                        "bad_request",
                        "--max-depth must be an integer between 1 and 8",
                    )
                })?;
            max_depth = Some(parsed);
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for map route"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    if positionals.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "map route expects a single <path> argument",
        ));
    }
    let target =
        to.ok_or_else(|| CliError::bad_request("bad_request", "map route requires --to <target>"))?;
    Ok(MapAction::Route {
        input: MapInput::Path {
            path: positionals.remove(0),
            require_json_ext: false,
        },
        to: target,
        app,
        from_title,
        max_depth,
    })
}

fn parse_map_validate(args: &[String]) -> Result<MapAction, CliError> {
    let mut strict = false;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg == "--strict" {
            strict = true;
            idx += 1;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for map validate"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    if positionals.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "map validate expects a single <path> argument",
        ));
    }
    Ok(MapAction::Validate {
        input: MapInput::Path {
            path: positionals.remove(0),
            require_json_ext: false,
        },
        strict,
    })
}

fn parse_map_sanitize(args: &[String]) -> Result<MapAction, CliError> {
    let mut out_path: Option<String> = None;
    let mut in_place = false;
    let mut drop_points = true;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg == "--out" || arg.starts_with("--out=") {
            let val = take_opt_value(args, &mut idx, "--out")?;
            set_unique(&mut out_path, val, "--out")?;
        } else if arg == "--in-place" || arg == "-i" {
            in_place = true;
            idx += 1;
        } else if arg == "--drop-points" {
            drop_points = true;
            idx += 1;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for map sanitize"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    if positionals.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "map sanitize expects a single <in-path> argument",
        ));
    }
    if in_place && out_path.is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            "cannot combine --in-place with --out; pass only one",
        ));
    }

    Ok(MapAction::Sanitize {
        in_path: positionals.remove(0),
        out_path,
        in_place,
        drop_points,
    })
}

fn parse_map_record(args: &[String]) -> Result<MapAction, CliError> {
    let mut out_path: Option<String> = None;
    let mut steps: usize = 10;
    let mut interval_ms: u64 = 1000;
    let mut sanitize = false;
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--out" || arg.starts_with("--out=") {
            let val = take_opt_value(args, &mut idx, "--out")?;
            set_unique(&mut out_path, val, "--out")?;
        } else if arg == "--steps" || arg.starts_with("--steps=") {
            let val = take_opt_value(args, &mut idx, "--steps")?;
            let parsed = val
                .parse::<usize>()
                .ok()
                .filter(|&n| (1..=1000).contains(&n))
                .ok_or_else(|| {
                    CliError::bad_request(
                        "bad_request",
                        "--steps must be an integer between 1 and 1000",
                    )
                })?;
            steps = parsed;
        } else if arg == "--interval-ms" || arg.starts_with("--interval-ms=") {
            let val = take_opt_value(args, &mut idx, "--interval-ms")?;
            let parsed = val
                .parse::<u64>()
                .ok()
                .filter(|&n| (50..=60_000).contains(&n))
                .ok_or_else(|| {
                    CliError::bad_request(
                        "bad_request",
                        "--interval-ms must be an integer between 50 and 60000",
                    )
                })?;
            interval_ms = parsed;
        } else if arg == "--sanitize" {
            sanitize = true;
            idx += 1;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for map record"),
            ));
        } else {
            return Err(CliError::bad_request(
                "bad_request",
                format!("unexpected positional argument \"{arg}\" for map record"),
            ));
        }
    }

    Ok(MapAction::Record {
        out_path,
        steps,
        interval_ms,
        sanitize,
    })
}

fn parse_walk(args: &[String]) -> Result<WalkSpec, CliError> {
    let mut app: Option<String> = None;
    let mut max_steps: usize = crate::walk::DEFAULT_WALK_MAX_STEPS;
    let mut max_depth: usize = crate::walk::DEFAULT_WALK_MAX_DEPTH;
    let mut out_path: Option<String> = None;
    let mut checkpoint_path: Option<String> = None;
    let mut resume_path: Option<String> = None;
    let mut sanitize = false;
    let mut dry_run = false;
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--app" || arg.starts_with("--app=") {
            let val = take_opt_value(args, &mut idx, "--app")?;
            set_unique(&mut app, val, "--app")?;
        } else if arg == "--max-steps" || arg.starts_with("--max-steps=") {
            let val = take_opt_value(args, &mut idx, "--max-steps")?;
            let parsed = val
                .parse::<usize>()
                .ok()
                .filter(|&n| (1..=500).contains(&n))
                .ok_or_else(|| {
                    CliError::bad_request(
                        "bad_request",
                        "--max-steps must be an integer between 1 and 500",
                    )
                })?;
            max_steps = parsed;
        } else if arg == "--max-depth" || arg.starts_with("--max-depth=") {
            let val = take_opt_value(args, &mut idx, "--max-depth")?;
            let parsed = val
                .parse::<usize>()
                .ok()
                .filter(|&n| (1..=8).contains(&n))
                .ok_or_else(|| {
                    CliError::bad_request(
                        "bad_request",
                        "--max-depth must be an integer between 1 and 8",
                    )
                })?;
            max_depth = parsed;
        } else if arg == "--out" || arg.starts_with("--out=") {
            let val = take_opt_value(args, &mut idx, "--out")?;
            set_unique(&mut out_path, val, "--out")?;
        } else if arg == "--checkpoint" || arg.starts_with("--checkpoint=") {
            let val = take_opt_value(args, &mut idx, "--checkpoint")?;
            set_unique(&mut checkpoint_path, val, "--checkpoint")?;
        } else if arg == "--resume" || arg.starts_with("--resume=") {
            let val = take_opt_value(args, &mut idx, "--resume")?;
            set_unique(&mut resume_path, val, "--resume")?;
        } else if arg == "--sanitize" {
            sanitize = true;
            idx += 1;
        } else if arg == "--dry-run" {
            dry_run = true;
            idx += 1;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for walk"),
            ));
        } else {
            return Err(CliError::bad_request(
                "bad_request",
                format!("unexpected positional argument \"{arg}\" for walk"),
            ));
        }
    }

    crate::walk::validate_walk_output_paths(
        out_path.as_deref().map(std::path::Path::new),
        checkpoint_path.as_deref().map(std::path::Path::new),
        resume_path.as_deref().map(std::path::Path::new),
    )?;

    Ok(WalkSpec {
        app,
        max_steps,
        max_depth,
        out_path,
        checkpoint_path,
        resume_path,
        sanitize,
        dry_run,
    })
}

fn parse_live(args: &[String]) -> Result<LiveSpec, CliError> {
    let mut port: Option<u16> = None;
    let mut interval_ms: Option<u64> = None;
    let mut read_only = false;
    let mut open = false;
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--port" || arg.starts_with("--port=") {
            if port.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--port is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--port")?;
            let parsed = val.parse::<u16>().map_err(|_| {
                CliError::bad_request("bad_request", "--port must be an integer from 0 to 65535")
            })?;
            port = Some(parsed);
        } else if arg == "--interval-ms" || arg.starts_with("--interval-ms=") {
            if interval_ms.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--interval-ms is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--interval-ms")?;
            let parsed = val.parse::<u64>().map_err(|_| {
                CliError::bad_request(
                    "bad_request",
                    format!(
                        "--interval-ms must be an integer between {} and {}",
                        crate::live::MIN_LIVE_INTERVAL_MS,
                        crate::live::MAX_LIVE_INTERVAL_MS
                    ),
                )
            })?;
            crate::live::validate_live_interval_ms(parsed)?;
            interval_ms = Some(parsed);
        } else if arg == "--read-only" {
            read_only = true;
            idx += 1;
        } else if arg == "--open" {
            open = true;
            idx += 1;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for live"),
            ));
        } else {
            return Err(CliError::bad_request(
                "bad_request",
                format!("unexpected positional argument \"{arg}\" for live"),
            ));
        }
    }

    Ok(LiveSpec {
        port,
        interval_ms: interval_ms.unwrap_or(crate::live::DEFAULT_LIVE_INTERVAL_MS),
        read_only,
        open,
    })
}

#[allow(clippy::too_many_lines)]
fn parse_record(args: &[String]) -> Result<RecordSpec, CliError> {
    let mut out_dir: Option<String> = None;
    let mut max_steps: Option<usize> = None;
    let mut interval_ms: Option<u64> = None;
    let mut duration_s: Option<u64> = None;
    let mut video = false;
    let mut audio = false;
    let mut audio_device: Option<String> = None;
    let mut sanitize = false;
    let mut script = false;
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--out" || arg.starts_with("--out=") {
            let val = take_opt_value(args, &mut idx, "--out")?;
            crate::record::validate_record_out_dir(&val)?;
            set_unique(&mut out_dir, val, "--out")?;
        } else if arg == "--max-steps" || arg.starts_with("--max-steps=") {
            if max_steps.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--max-steps is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--max-steps")?;
            let parsed = val.parse::<usize>().map_err(|_| {
                CliError::bad_request(
                    "bad_request",
                    format!(
                        "--max-steps must be an integer between {} and {}",
                        crate::record::MIN_RECORD_MAX_STEPS,
                        crate::record::MAX_RECORD_MAX_STEPS
                    ),
                )
            })?;
            crate::record::validate_record_max_steps(parsed)?;
            max_steps = Some(parsed);
        } else if arg == "--interval-ms" || arg.starts_with("--interval-ms=") {
            if interval_ms.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--interval-ms is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--interval-ms")?;
            let parsed = val.parse::<u64>().map_err(|_| {
                CliError::bad_request(
                    "bad_request",
                    format!(
                        "--interval-ms must be an integer between {} and {}",
                        crate::record::MIN_RECORD_INTERVAL_MS,
                        crate::record::MAX_RECORD_INTERVAL_MS
                    ),
                )
            })?;
            crate::record::validate_record_interval_ms(parsed)?;
            interval_ms = Some(parsed);
        } else if arg == "--duration-s" || arg.starts_with("--duration-s=") {
            if duration_s.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--duration-s is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--duration-s")?;
            let parsed = val.parse::<u64>().map_err(|_| {
                CliError::bad_request(
                    "bad_request",
                    format!(
                        "--duration-s must be an integer between {} and {}",
                        crate::record::MIN_RECORD_DURATION_S,
                        crate::record::MAX_RECORD_DURATION_S
                    ),
                )
            })?;
            crate::record::validate_record_duration_s(parsed)?;
            duration_s = Some(parsed);
        } else if arg == "--video" {
            video = true;
            idx += 1;
        } else if arg == "--audio" {
            audio = true;
            idx += 1;
        } else if arg == "--audio-device" || arg.starts_with("--audio-device=") {
            let val = take_opt_value(args, &mut idx, "--audio-device")?;
            crate::record::validate_record_audio_device(&val)?;
            set_unique(&mut audio_device, val, "--audio-device")?;
        } else if arg == "--sanitize" {
            sanitize = true;
            idx += 1;
        } else if arg == "--script" {
            script = true;
            idx += 1;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for record"),
            ));
        } else {
            return Err(CliError::bad_request(
                "bad_request",
                format!("unexpected positional argument \"{arg}\" for record"),
            ));
        }
    }

    if audio_device.is_some() && !audio {
        return Err(CliError::bad_request(
            "bad_request",
            "--audio-device requires --audio",
        ));
    }

    Ok(RecordSpec {
        out_dir,
        max_steps: max_steps.unwrap_or(crate::record::DEFAULT_RECORD_MAX_STEPS),
        interval_ms: interval_ms.unwrap_or(crate::record::DEFAULT_RECORD_INTERVAL_MS),
        duration_s,
        video,
        audio,
        audio_device,
        sanitize,
        script,
    })
}

#[allow(clippy::too_many_lines)]
fn parse_watch(args: &[String]) -> Result<WatchSpec, CliError> {
    let mut ocr: Option<WatchOcrMode> = None;
    let mut transcribe: Option<WatchTranscribeMode> = None;
    let mut byok_url: Option<String> = None;
    let mut byok_model: Option<String> = None;
    let mut max_frames: Option<usize> = None;
    let mut fps: Option<f64> = None;
    let mut loop_threshold: Option<usize> = None;
    let mut out_path: Option<String> = None;
    let mut positionals: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--" {
            positionals.extend(args[idx + 1..].iter().cloned());
            break;
        }
        if arg == "--ocr" || arg.starts_with("--ocr=") {
            if ocr.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--ocr is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--ocr")?;
            ocr = Some(WatchOcrMode::parse(&val)?);
        } else if arg == "--transcribe" || arg.starts_with("--transcribe=") {
            if transcribe.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--transcribe is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--transcribe")?;
            transcribe = Some(WatchTranscribeMode::parse(&val)?);
        } else if arg == "--byok-url" || arg.starts_with("--byok-url=") {
            let val = take_opt_value(args, &mut idx, "--byok-url")?;
            set_unique(&mut byok_url, val, "--byok-url")?;
        } else if arg == "--byok-model" || arg.starts_with("--byok-model=") {
            let val = take_opt_value(args, &mut idx, "--byok-model")?;
            set_unique(&mut byok_model, val, "--byok-model")?;
        } else if arg == "--max-frames" || arg.starts_with("--max-frames=") {
            if max_frames.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--max-frames is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--max-frames")?;
            let parsed = val.parse::<usize>().map_err(|_| {
                CliError::bad_request(
                    "bad_request",
                    format!(
                        "--max-frames must be an integer between {} and {}",
                        crate::watch::MIN_WATCH_MAX_FRAMES,
                        crate::watch::MAX_WATCH_MAX_FRAMES
                    ),
                )
            })?;
            crate::watch::validate_watch_max_frames(parsed)?;
            max_frames = Some(parsed);
        } else if arg == "--fps" || arg.starts_with("--fps=") {
            if fps.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--fps is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--fps")?;
            let parsed = val.parse::<f64>().map_err(|_| {
                CliError::bad_request(
                    "bad_request",
                    format!(
                        "--fps must be a finite number between {} and {}",
                        crate::watch::MIN_WATCH_FPS,
                        crate::watch::MAX_WATCH_FPS
                    ),
                )
            })?;
            crate::watch::validate_watch_fps(parsed)?;
            fps = Some(parsed);
        } else if arg == "--loop-threshold" || arg.starts_with("--loop-threshold=") {
            if loop_threshold.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--loop-threshold is given more than once",
                ));
            }
            let val = take_opt_value(args, &mut idx, "--loop-threshold")?;
            let parsed = val.parse::<usize>().map_err(|_| {
                CliError::bad_request(
                    "bad_request",
                    format!(
                        "--loop-threshold must be an integer between {} and {}",
                        crate::watch::MIN_WATCH_LOOP_THRESHOLD,
                        crate::watch::MAX_WATCH_LOOP_THRESHOLD
                    ),
                )
            })?;
            crate::watch::validate_watch_loop_threshold(parsed)?;
            loop_threshold = Some(parsed);
        } else if arg == "--out" || arg.starts_with("--out=") {
            let val = take_opt_value(args, &mut idx, "--out")?;
            crate::watch::validate_watch_out_path(&val)?;
            set_unique(&mut out_path, val, "--out")?;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for watch"),
            ));
        } else {
            positionals.push(args[idx].clone());
            idx += 1;
        }
    }

    if positionals.len() != 1 {
        return Err(CliError::bad_request(
            "bad_request",
            "watch expects a single <recording-dir-or-video> argument",
        ));
    }
    let input = positionals.remove(0);
    crate::watch::validate_watch_input_path(&input)?;

    let effective_ocr = ocr.unwrap_or(WatchOcrMode::Auto);
    if effective_ocr == WatchOcrMode::Byok {
        let Some(url) = byok_url.as_deref() else {
            return Err(CliError::bad_request(
                "bad_request",
                "--ocr byok requires --byok-url <url>",
            ));
        };
        let _ = crate::watch::validate_byok_url(url)?;
        let Some(model) = byok_model.as_deref() else {
            return Err(CliError::bad_request(
                "bad_request",
                "--ocr byok requires --byok-model <name>",
            ));
        };
        crate::watch::validate_byok_model(model)?;
    } else if byok_url.is_some() || byok_model.is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            "--byok-url and --byok-model require --ocr byok",
        ));
    }

    Ok(WatchSpec {
        input,
        ocr: effective_ocr,
        transcribe: transcribe.unwrap_or(WatchTranscribeMode::Auto),
        byok_url,
        byok_model,
        max_frames: max_frames.unwrap_or(crate::watch::DEFAULT_WATCH_MAX_FRAMES),
        fps: fps.unwrap_or(crate::watch::DEFAULT_WATCH_FPS),
        loop_threshold: loop_threshold.unwrap_or(crate::watch::DEFAULT_WATCH_LOOP_THRESHOLD),
        out_path,
    })
}

fn parse_skill(args: &[String]) -> Result<SkillAction, CliError> {
    let mut sub: Option<&str> = None;
    let mut agent: Option<SkillAgent> = None;
    let mut scope = SkillScope::User;
    let mut target: Option<String> = None;
    let mut idx = 0usize;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--agent" || arg.starts_with("--agent=") {
            let val = take_opt_value(args, &mut idx, "--agent")?;
            agent = Some(SkillAgent::parse(&val)?);
        } else if arg == "--scope" || arg.starts_with("--scope=") {
            let val = take_opt_value(args, &mut idx, "--scope")?;
            scope = SkillScope::parse(&val)?;
        } else if arg == "--target" || arg.starts_with("--target=") {
            let val = take_opt_value(args, &mut idx, "--target")?;
            set_unique(&mut target, val, "--target")?;
        } else if arg.starts_with('-') {
            return Err(CliError::bad_request(
                "unsupported_option",
                format!("unknown option \"{arg}\" for skill"),
            ));
        } else if sub.is_none() {
            sub = Some(arg);
            idx += 1;
        } else {
            return Err(CliError::bad_request(
                "bad_request",
                format!("unexpected positional argument \"{arg}\" for skill"),
            ));
        }
    }

    match sub.unwrap_or("show") {
        "show" => {
            if agent.is_some() || target.is_some() {
                return Err(CliError::bad_request(
                    "bad_request",
                    "--agent and --target are only valid with `phone skill install`",
                ));
            }
            Ok(SkillAction::Show)
        }
        "install" => Ok(SkillAction::Install {
            agent,
            scope,
            target,
        }),
        other => Err(CliError::bad_request(
            "bad_request",
            format!("unknown skill subcommand \"{other}\": expected show or install"),
        )),
    }
}

fn validate_ref_syntax(raw: &str, seq: Option<u64>) -> Result<(), CliError> {
    parse_snapshot_ref(raw, seq)
        .map_err(|err| CliError::bad_request("invalid_ref", err.to_string()))?;
    Ok(())
}

fn parse_coord(raw: &str, label: &str) -> Result<i32, CliError> {
    let val = raw.parse::<i32>().map_err(|_| {
        CliError::bad_request(
            "bad_request",
            format!("{label} must be an integer (got \"{raw}\")"),
        )
    })?;
    if val < 0 {
        return Err(CliError::bad_request(
            "bad_request",
            format!("{label} must be non-negative (got {val})"),
        ));
    }
    Ok(val)
}
