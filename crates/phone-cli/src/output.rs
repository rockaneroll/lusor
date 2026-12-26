//! Compact text and structured JSON output helpers plus base64 utilities.

use std::fmt::Write as _;
use std::io::{self, Write as _};

use lusor_drivers::interact::{InteractElement, SnapshotScreen, StaleRefError};
use lusor_format::trim_js_whitespace;
use serde::Serialize;
use serde_json::{json, Value};

/// Process exit code for success.
pub const EXIT_OK: u8 = 0;
/// Process exit code for runtime, driver, or check failures.
pub const EXIT_RUNTIME: u8 = 1;
/// Process exit code for invalid CLI arguments or bad requests.
pub const EXIT_BAD_REQUEST: u8 = 2;

/// Structured CLI error surfaced as compact text or `{ ok: false, code, error, screen? }`.
#[derive(Debug, Clone)]
pub struct CliError {
    /// Exit code returned to the OS (`EXIT_BAD_REQUEST` or `EXIT_RUNTIME`).
    pub exit_code: u8,
    /// Stable machine-readable error code (`bad_request`, `stale_ref`, `unauthorized`, ...).
    pub code: String,
    /// Human-readable error message.
    pub message: String,
    /// Optional fresh snapshot carried by `stale_ref`.
    pub screen: Option<Box<SnapshotScreen>>,
    /// Optional actionable hint.
    pub hint: Option<String>,
}

impl CliError {
    /// Constructs an invalid-argument error (exit code 2).
    #[must_use]
    pub fn bad_request(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            exit_code: EXIT_BAD_REQUEST,
            code: code.into(),
            message: message.into(),
            screen: None,
            hint: None,
        }
    }

    /// Constructs a runtime or driver error (exit code 1).
    #[must_use]
    pub fn runtime(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            exit_code: EXIT_RUNTIME,
            code: code.into(),
            message: message.into(),
            screen: None,
            hint: None,
        }
    }

    /// Constructs a `stale_ref` error carrying a fresh snapshot when available.
    #[must_use]
    pub fn from_stale_ref(err: StaleRefError) -> Self {
        Self {
            exit_code: EXIT_RUNTIME,
            code: "stale_ref".to_string(),
            message: err.reason,
            screen: err.screen.map(Box::new),
            hint: Some("reselect a ref from the fresh snapshot and retry".to_string()),
        }
    }

    /// Attaches an optional remediation hint.
    #[must_use]
    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    /// Serializes the error into the canonical `--json` error envelope.
    #[must_use]
    pub fn to_json_value(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("ok".to_string(), json!(false));
        obj.insert("code".to_string(), json!(self.code));
        obj.insert("error".to_string(), json!(self.message));
        if let Some(hint) = &self.hint {
            obj.insert("hint".to_string(), json!(hint));
        }
        if let Some(screen) = &self.screen {
            obj.insert("screen".to_string(), snapshot_to_json(screen, false));
        }
        Value::Object(obj)
    }

    /// Formats the error as compact plain text.
    #[must_use]
    pub fn to_compact_text(&self) -> String {
        let mut out = format!("error [{}]: {}", self.code, self.message);
        if let Some(hint) = &self.hint {
            let _ = write!(out, "\nhint: {hint}");
        }
        if let Some(screen) = &self.screen {
            out.push('\n');
            out.push_str(&format_snapshot_compact(screen, false));
        }
        out
    }
}

/// Command execution payload rendered as compact text, Markdown, or JSON.
#[derive(Debug, Clone)]
pub struct CommandOutput {
    /// Text representation (compact or Markdown).
    pub text: String,
    /// Structured JSON fields merged with `"ok": true`.
    pub json: Value,
    /// Process exit code (defaults to [`EXIT_OK`]).
    pub exit_code: u8,
    /// Suppresses final emission when the command already flushed output (e.g. long-lived bridge).
    pub(crate) emitted: bool,
}

impl CommandOutput {
    /// Creates a successful [`CommandOutput`] with exit code `0`.
    #[must_use]
    pub fn ok(text: impl Into<String>, json: Value) -> Self {
        Self {
            text: text.into(),
            json,
            exit_code: EXIT_OK,
            emitted: false,
        }
    }

    /// Overrides the exit code while keeping structured output.
    #[must_use]
    pub const fn with_exit_code(mut self, exit_code: u8) -> Self {
        self.exit_code = exit_code;
        self
    }

    /// Marks this output as already written and flushed to stdout.
    #[must_use]
    pub const fn mark_emitted(mut self) -> Self {
        self.emitted = true;
        self
    }

    /// Renders the final `--json` payload with `"ok": true` (or `false` when `exit_code != 0`).
    #[must_use]
    pub fn to_json_envelope(&self) -> Value {
        let ok = self.exit_code == EXIT_OK;
        match &self.json {
            Value::Object(map) => {
                let mut merged = serde_json::Map::with_capacity(map.len() + 1);
                if !map.contains_key("ok") {
                    merged.insert("ok".to_string(), json!(ok));
                }
                for (k, v) in map {
                    merged.insert(k.clone(), v.clone());
                }
                Value::Object(merged)
            }
            other => json!({ "ok": ok, "data": other }),
        }
    }
}

/// Writes plain text to stdout, appending a trailing newline when absent, and flushes.
#[must_use]
pub fn write_stdout_line(text: &str) -> u8 {
    let mut stdout = io::stdout().lock();
    let res = if text.is_empty() {
        Ok(())
    } else if text.ends_with('\n') {
        stdout
            .write_all(text.as_bytes())
            .and_then(|()| stdout.flush())
    } else {
        writeln!(stdout, "{text}").and_then(|()| stdout.flush())
    };
    if res.is_err() {
        EXIT_RUNTIME
    } else {
        EXIT_OK
    }
}

/// Writes plain text to stderr, appending a trailing newline when absent.
pub fn write_stderr_line(text: &str) {
    let mut stderr = io::stderr().lock();
    if text.ends_with('\n') {
        let _ = stderr.write_all(text.as_bytes());
    } else {
        let _ = writeln!(stderr, "{text}");
    }
}

/// Writes a serializable value as pretty JSON to stdout.
#[must_use]
pub fn write_json_stdout<T: Serialize>(value: &T, exit_code: u8) -> u8 {
    match serde_json::to_string_pretty(value) {
        Ok(encoded) => {
            if write_stdout_line(&encoded) == EXIT_OK {
                exit_code
            } else {
                EXIT_RUNTIME
            }
        }
        Err(err) => {
            write_stderr_line(&format!("error [serialize_error]: {err}"));
            EXIT_RUNTIME
        }
    }
}

/// Emits a [`CommandOutput`] in either text or `--json` mode.
#[must_use]
pub fn emit_output(output: &CommandOutput, json_mode: bool) -> u8 {
    if output.emitted {
        return output.exit_code;
    }
    if json_mode {
        write_json_stdout(&output.to_json_envelope(), output.exit_code)
    } else if output.exit_code == EXIT_OK {
        write_stdout_line(&output.text)
    } else {
        let _ = write_stdout_line(&output.text);
        output.exit_code
    }
}

/// Emits a [`CliError`] in either compact text (to stderr) or `--json` (to stdout).
#[must_use]
pub fn emit_error(err: &CliError, json_mode: bool) -> u8 {
    if json_mode {
        write_json_stdout(&err.to_json_value(), err.exit_code)
    } else {
        write_stderr_line(&err.to_compact_text());
        err.exit_code
    }
}

/// Returns `true` when an element is likely interactive based on its class and state alone.
#[must_use]
pub fn is_element_interactive(el: &InteractElement) -> bool {
    let lower = el.class.to_ascii_lowercase();
    if lower.contains("button")
        || lower.contains("edittext")
        || lower.contains("textfield")
        || lower.contains("securetextfield")
        || lower.contains("searchfield")
        || lower.contains("textinput")
        || lower.contains("autocompletetextview")
        || lower.contains("checkedtextview")
        || lower.contains("xcuielementtypetextview")
        || lower == "uitextview"
        || lower.contains("switch")
        || lower.contains("checkbox")
        || lower.contains("radiobutton")
        || lower.contains("toggle")
        || lower.contains("slider")
        || lower.contains("seekbar")
        || lower.contains("picker")
        || lower.contains("link")
        || lower.contains("tab")
        || lower.contains("menuitem")
        || lower.contains("cell")
    {
        return true;
    }
    el.checked == Some(true) || el.selected == Some(true) || el.range.is_some()
}

/// Extracts per-element native interactivity flags when `screen.formatted` carries a 1-to-1
/// `lusor-format` default tree (where interactive Android nodes carry a `[N]<Class ...` prefix).
pub(crate) fn parse_formatted_interactivity(screen: &SnapshotScreen) -> Option<Vec<bool>> {
    let formatted = screen.formatted.as_deref()?;
    let mut lines = formatted.lines();
    let first = lines.next()?;
    let mut node_lines: Vec<&str> = Vec::with_capacity(screen.elements.len());
    if !first.starts_with("Text escapes: ") {
        node_lines.push(first);
    }
    node_lines.extend(lines);
    if node_lines.len() != screen.elements.len() {
        return None;
    }

    let mut flags = Vec::with_capacity(node_lines.len());
    for line in node_lines {
        let trimmed = line.trim_start();
        if trimmed.starts_with('<') {
            flags.push(false);
        } else if let Some(rest) = trimmed.strip_prefix('[') {
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            if digits > 0 && rest[digits..].starts_with("]<") {
                flags.push(true);
            } else {
                return None;
            }
        } else {
            return None;
        }
    }
    Some(flags)
}

pub(crate) fn is_snapshot_element_interactive(
    el: &InteractElement,
    idx: usize,
    native_flags: Option<&[bool]>,
) -> bool {
    native_flags
        .and_then(|flags| flags.get(idx).copied())
        .unwrap_or(false)
        || is_element_interactive(el)
}

/// Maps a native widget class name to a short, token-efficient role label.
#[must_use]
pub fn short_role(class: &str) -> &'static str {
    let lower = class.to_ascii_lowercase();
    if lower.contains("securetextfield") || lower.contains("password") {
        "password"
    } else if lower.contains("searchfield") || lower.contains("searchbar") {
        "search"
    } else if lower.contains("edittext")
        || lower.contains("textfield")
        || lower.contains("textinput")
        || lower.contains("autocompletetextview")
        || lower.contains("xcuielementtypetextview")
        || lower == "uitextview"
    {
        "input"
    } else if lower.contains("checkbox") {
        "checkbox"
    } else if lower.contains("switch") || lower.contains("toggle") {
        "switch"
    } else if lower.contains("radiobutton") {
        "radio"
    } else if lower.contains("slider") || lower.contains("seekbar") {
        "slider"
    } else if lower.contains("picker") {
        "picker"
    } else if lower.contains("button") {
        "button"
    } else if lower.contains("link") {
        "link"
    } else if lower.contains("tab") {
        "tab"
    } else if lower.contains("image") || lower.contains("icon") {
        "image"
    } else if lower.contains("statictext") || lower.contains("textview") {
        "text"
    } else if lower.contains("cell") {
        "cell"
    } else {
        "view"
    }
}

/// Formats a [`SnapshotScreen`] into compact, token-efficient lines (`[e0] button "Settings"`).
#[must_use]
pub fn format_snapshot_compact(screen: &SnapshotScreen, interactive_only: bool) -> String {
    let mut out = String::new();
    let _ = write!(out, "seq={}", screen.seq);
    if let Some(app) = &screen.app {
        let trimmed = trim_js_whitespace(app);
        if !trimmed.is_empty() {
            let _ = write!(out, " app={trimmed}");
        }
    }
    if let Some(size) = screen.size {
        let _ = write!(out, " screen={}x{}", size.width, size.height);
    }

    let native_flags = interactive_only
        .then(|| parse_formatted_interactivity(screen))
        .flatten();

    let mut shown = 0usize;
    for (idx, el) in screen.elements.iter().enumerate() {
        if interactive_only && !is_snapshot_element_interactive(el, idx, native_flags.as_deref()) {
            continue;
        }
        let ref_tok = el.r#ref.as_deref().unwrap_or("");
        let fallback_ref;
        let ref_label = if ref_tok.is_empty() {
            fallback_ref = format!("e{idx}");
            fallback_ref.as_str()
        } else {
            ref_tok
        };
        let role = short_role(&el.class);
        let label = el.semantic_label();

        out.push('\n');
        let _ = write!(out, "[{ref_label}] {role}");
        if let Some(text) = label {
            let escaped = escape_inline(&text);
            let _ = write!(out, " \"{escaped}\"");
        }
        if let Some(val) = &el.value {
            let trimmed = trim_js_whitespace(val);
            if !trimmed.is_empty() {
                let escaped = escape_inline(trimmed);
                let _ = write!(out, " value=\"{escaped}\"");
            }
        }
        if el.checked == Some(true) {
            out.push_str(" checked");
        }
        if el.selected == Some(true) {
            out.push_str(" selected");
        }
        if el.disabled == Some(true) {
            out.push_str(" disabled");
        }
        shown += 1;
    }

    if shown == 0 {
        out.push_str("\n(no elements)");
    }
    out
}

/// Formats a [`SnapshotScreen`] into clean, deterministic, zero-LLM-key Markdown.
///
/// Emits a `# <app>` header, `seq` and screen dimensions metadata, and readable text and
/// interactive elements in reading order with `[eN]` refs, values, and state badges
/// (`checked`, `selected`, `disabled`), deduplicating identical `text`/`desc` labels and
/// skipping empty layout wrappers.
#[must_use]
pub fn format_snapshot_markdown(screen: &SnapshotScreen, interactive_only: bool) -> String {
    let mut out = String::new();
    let header = screen
        .app
        .as_deref()
        .map(trim_js_whitespace)
        .filter(|s| !s.is_empty())
        .unwrap_or("Screen");
    let _ = writeln!(out, "# {}", escape_markdown_inline(header));
    out.push('\n');

    let _ = write!(out, "> seq: {}", screen.seq);
    if let Some(size) = screen.size {
        let _ = write!(out, " | screen: {}x{}", size.width, size.height);
    }

    let native_flags = parse_formatted_interactivity(screen);
    let mut shown = 0usize;
    let mut last_static_key: Option<String> = None;

    for (idx, el) in screen.elements.iter().enumerate() {
        let interactive = is_snapshot_element_interactive(el, idx, native_flags.as_deref());
        if interactive_only && !interactive {
            continue;
        }
        if append_markdown_element(
            &mut out,
            el,
            idx,
            interactive,
            shown == 0,
            &mut last_static_key,
        ) {
            shown += 1;
        }
    }

    if shown == 0 {
        out.push_str("\n\n_(no elements)_");
    }
    out
}

fn append_markdown_element(
    out: &mut String,
    el: &InteractElement,
    idx: usize,
    interactive: bool,
    first_item: bool,
    last_static_key: &mut Option<String>,
) -> bool {
    let text = el
        .text
        .as_deref()
        .map(trim_js_whitespace)
        .filter(|s| !s.is_empty());
    let desc = el
        .desc
        .as_deref()
        .map(trim_js_whitespace)
        .filter(|s| !s.is_empty());
    let val = el
        .value
        .as_deref()
        .map(trim_js_whitespace)
        .filter(|s| !s.is_empty());
    let has_state =
        el.checked == Some(true) || el.selected == Some(true) || el.disabled == Some(true);

    if !interactive && text.is_none() && desc.is_none() && val.is_none() && !has_state {
        return false;
    }

    let (primary_label, secondary_desc) = match (text, desc) {
        (Some(t), Some(d)) if t.eq_ignore_ascii_case(d) => (Some(t), None),
        (Some(t), Some(d)) => (Some(t), Some(d)),
        (Some(t), None) => (Some(t), None),
        (None, Some(d)) => (Some(d), None),
        (None, None) => (
            el.id
                .as_deref()
                .map(trim_js_whitespace)
                .filter(|s| !s.is_empty() && interactive),
            None,
        ),
    };

    if interactive {
        *last_static_key = None;
    } else {
        let dedup_key = format!(
            "{}|{}|{}",
            primary_label.unwrap_or("").to_ascii_lowercase(),
            secondary_desc.unwrap_or("").to_ascii_lowercase(),
            val.unwrap_or("").to_ascii_lowercase()
        );
        if last_static_key.as_deref() == Some(dedup_key.as_str()) {
            return false;
        }
        *last_static_key = Some(dedup_key);
    }

    let ref_tok = el.r#ref.as_deref().unwrap_or("");
    let fallback_ref;
    let ref_label = if ref_tok.is_empty() {
        fallback_ref = format!("e{idx}");
        fallback_ref.as_str()
    } else {
        ref_tok
    };
    let role = short_role(&el.class);

    if first_item {
        out.push('\n');
    }
    out.push('\n');

    if interactive {
        let _ = write!(out, "- **[{ref_label}]** `{role}`");
    } else if role == "text" || role == "view" {
        let _ = write!(out, "- [{ref_label}]");
    } else {
        let _ = write!(out, "- [{ref_label}] `{role}`");
    }

    if let Some(lbl) = primary_label {
        let _ = write!(out, " {}", escape_markdown_inline(lbl));
    }
    if let Some(extra_desc) = secondary_desc {
        let _ = write!(out, " ({})", escape_markdown_inline(extra_desc));
    }
    if let Some(v) = val {
        let dup_of_label = primary_label.is_some_and(|lbl| lbl.eq_ignore_ascii_case(v));
        if !dup_of_label {
            let _ = write!(out, " = \"{}\"", escape_inline(v));
        }
    }
    if el.checked == Some(true) {
        out.push_str(" `[checked]`");
    }
    if el.selected == Some(true) {
        out.push_str(" `[selected]`");
    }
    if el.disabled == Some(true) {
        out.push_str(" `[disabled]`");
    }
    true
}

fn escape_markdown_inline(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for ch in raw.chars() {
        match ch {
            '\n' | '\r' | '\t' => {
                if !prev_space {
                    out.push(' ');
                    prev_space = true;
                }
            }
            c if c.is_control() => {}
            c => {
                prev_space = c == ' ';
                out.push(c);
            }
        }
    }
    out.trim().to_string()
}

/// Serializes a [`SnapshotScreen`] into structured JSON, optionally filtering to interactive elements.
#[must_use]
pub fn snapshot_to_json(screen: &SnapshotScreen, interactive_only: bool) -> Value {
    let native_flags = interactive_only
        .then(|| parse_formatted_interactivity(screen))
        .flatten();
    let elements: Vec<Value> = screen
        .elements
        .iter()
        .enumerate()
        .filter(|(idx, el)| {
            !interactive_only || is_snapshot_element_interactive(el, *idx, native_flags.as_deref())
        })
        .map(|(idx, el)| element_to_json(el, idx))
        .collect();

    let mut obj = serde_json::Map::new();
    obj.insert("seq".to_string(), json!(screen.seq));
    if let Some(app) = &screen.app {
        obj.insert("app".to_string(), json!(app));
    }
    if let Some(size) = screen.size {
        obj.insert(
            "screen".to_string(),
            json!({ "width": size.width, "height": size.height }),
        );
    }
    obj.insert("elements".to_string(), Value::Array(elements));
    Value::Object(obj)
}

fn element_to_json(el: &InteractElement, idx: usize) -> Value {
    let ref_str = el.r#ref.clone().unwrap_or_else(|| format!("e{idx}"));
    let mut obj = serde_json::Map::new();
    obj.insert("ref".to_string(), json!(ref_str));
    obj.insert("role".to_string(), json!(short_role(&el.class)));
    obj.insert("class".to_string(), json!(el.class));
    obj.insert("frame".to_string(), json!(el.frame));
    if let Some(t) = &el.text {
        obj.insert("text".to_string(), json!(t));
    }
    if let Some(d) = &el.desc {
        obj.insert("desc".to_string(), json!(d));
    }
    if let Some(id) = &el.id {
        obj.insert("res".to_string(), json!(id));
    }
    if let Some(v) = &el.value {
        obj.insert("value".to_string(), json!(v));
    }
    if let Some(c) = el.checked {
        obj.insert("checked".to_string(), json!(c));
    }
    if let Some(s) = el.selected {
        obj.insert("selected".to_string(), json!(s));
    }
    if let Some(d) = el.disabled {
        obj.insert("disabled".to_string(), json!(d));
    }
    Value::Object(obj)
}

fn escape_inline(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push(' '),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Encodes raw bytes as standard RFC 4648 base64.
#[must_use]
pub fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(char::from(B64_TABLE[((triple >> 18) & 0x3f) as usize]));
        out.push(char::from(B64_TABLE[((triple >> 12) & 0x3f) as usize]));
        if chunk.len() > 1 {
            out.push(char::from(B64_TABLE[((triple >> 6) & 0x3f) as usize]));
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(char::from(B64_TABLE[(triple & 0x3f) as usize]));
        } else {
            out.push('=');
        }
    }
    out
}

/// Decodes standard RFC 4648 base64 (ignoring ASCII whitespace).
///
/// # Errors
///
/// Returns an error description if the input contains invalid characters or invalid padding.
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if !cleaned.len().is_multiple_of(4) {
        return Err("invalid base64 length".to_string());
    }
    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for chunk in cleaned.chunks_exact(4) {
        let v0 = decode_b64_byte(chunk[0])?;
        let v1 = decode_b64_byte(chunk[1])?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        if pad2 && !pad3 {
            return Err("invalid base64 padding".to_string());
        }
        let v2 = if pad2 { 0 } else { decode_b64_byte(chunk[2])? };
        let v3 = if pad3 { 0 } else { decode_b64_byte(chunk[3])? };
        let triple =
            (u32::from(v0) << 18) | (u32::from(v1) << 12) | (u32::from(v2) << 6) | u32::from(v3);
        out.push(((triple >> 16) & 0xff) as u8);
        if !pad2 {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if !pad3 {
            out.push((triple & 0xff) as u8);
        }
    }
    Ok(out)
}

fn decode_b64_byte(b: u8) -> Result<u8, String> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(format!("invalid base64 character: 0x{b:02x}")),
    }
}
