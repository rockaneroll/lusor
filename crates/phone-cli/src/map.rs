//! Canonical `app-map.json` v1 model, SHA-256 screen keys, route resolution, validation,
//! sanitization, rendering, and live screen recording (`phone map`).
//!
//! The JSON format is interoperable with `@lusor/local` (`app-map.ts`) and `browseapps.sh`.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

use lusor_drivers::interact::{InteractBackend, InteractElement, InteractEngine, SnapshotScreen};
use lusor_format::{trim_js_whitespace, Platform};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::backend::{map_interact_error, resolve_app_target, with_local_engine};
use crate::cli::{GlobalOptions, MapAction, MapInput, MapShowFormat, OutputFormat};
use crate::output::{
    is_snapshot_element_interactive, parse_formatted_interactivity, short_role, CliError,
    CommandOutput, EXIT_RUNTIME,
};

/// Canonical `app-map.json` schema version.
pub const APP_MAP_SCHEMA_VERSION: u32 = 1;
/// Maximum screens stored in a recorded `AppMap`.
pub const APP_MAP_SCREENS_MAX: usize = 300;
/// Maximum edges stored in a recorded `AppMap`.
pub const APP_MAP_EDGES_MAX: usize = 1000;
/// Maximum control labels stored per screen.
pub const APP_MAP_CONTROLS_MAX: usize = 40;
/// Maximum label characters before truncation (matches `@lusor/local` `APP_MAP_LABEL_CHARS`).
pub const APP_MAP_LABEL_CHARS: usize = 80;
/// Number of lowercase SHA-256 hex characters after the leading `k` in a screen key.
pub const APP_MAP_KEY_CHARS: usize = 32;
/// Maximum BFS route depth supported by [`resolve_map_route`].
pub const APP_MAP_ROUTE_DEPTH_MAX: usize = 8;
/// Maximum JSON map file size accepted when reading from disk (16 MiB).
pub const MAX_MAP_FILE_BYTES: u64 = 16 * 1024 * 1024;

const ROUTE_VERBS: &[&str] = &["tap", "step"];
const NAMED_KINDS: &[&str] = &["label", "text", "desc"];
const VALID_ACTION_KINDS: &[&str] = &["text", "desc", "res", "describe", "label", "point"];
const BACK_NAMES: &[&str] = &["navigate up", "back"];
const ALLOWED_MAP_KEYS: &[&str] = &[
    "schemaVersion",
    "app",
    "platform",
    "sanitized",
    "session_id",
    "screens",
    "edges",
];
const ALLOWED_SCREEN_KEYS: &[&str] = &["key", "app", "title", "layout", "controls"];
const ALLOWED_EDGE_KEYS: &[&str] = &["from", "app", "action", "to", "count"];
const ALLOWED_ACTION_KEYS: &[&str] = &["verb", "kind", "value"];

static ATOMIC_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

const fn default_schema_version() -> u32 {
    APP_MAP_SCHEMA_VERSION
}

const fn default_edge_count() -> u64 {
    1
}

/// Canonical `app-map.json` v1 payload interoperable with `@lusor/local` and `browseapps.sh`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppMap {
    /// Schema version (defaults to `1` when omitted on read).
    #[serde(rename = "schemaVersion", default = "default_schema_version")]
    pub schema_version: u32,
    /// Optional primary Android package name or iOS bundle identifier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// Target mobile platform (`"android"` or `"ios"`).
    #[serde(default)]
    pub platform: String,
    /// Whether this map has been scrubbed by `phone map sanitize`.
    #[serde(default)]
    pub sanitized: bool,
    /// Optional recording session identifier (accepted from `@lusor/local`, stripped on sanitize).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Unique visited screens.
    #[serde(default)]
    pub screens: Vec<AppMapScreen>,
    /// Directed transitions observed between screens.
    #[serde(default)]
    pub edges: Vec<AppMapEdge>,
}

/// One screen node inside an [`AppMap`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppMapScreen {
    /// Deterministic key (`k` + first 32 lowercase hex chars of SHA-256 of `[app, title, layout]`).
    pub key: String,
    /// Android package name or iOS bundle identifier owning this screen.
    #[serde(default)]
    pub app: String,
    /// Human-readable screen title or heading.
    #[serde(default)]
    pub title: String,
    /// Structural layout fingerprint of the screen.
    #[serde(default)]
    pub layout: String,
    /// Deduplicated interactive control labels visible on this screen.
    #[serde(default)]
    pub controls: Vec<String>,
}

/// Action recorded on an [`AppMapEdge`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppMapAction {
    /// Action verb (`tap`, `step`, `type`, `swipe`, `key`, `back`, `open_app`, ...).
    pub verb: String,
    /// Selector kind (`label`, `text`, `desc`, `res`, `describe`, or `point`).
    pub kind: String,
    /// Semantic label, identifier, or target value.
    #[serde(default)]
    pub value: String,
}

/// One directed transition from `from` to `to` through `action`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppMapEdge {
    /// Source screen key.
    pub from: String,
    /// App identifier in which the action executed.
    #[serde(default)]
    pub app: String,
    /// Action taken to leave `from`.
    pub action: AppMapAction,
    /// Destination screen key.
    pub to: String,
    /// Number of observed traversals of this edge.
    #[serde(default = "default_edge_count")]
    pub count: u64,
}

/// Query passed to [`resolve_map_route`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppMapRouteQuery {
    /// Target step label to end the route on.
    pub target: String,
    /// App package or bundle identifier to scope routing to.
    pub app: String,
    /// Optional starting screen title.
    pub from_title: Option<String>,
    /// Optional extra app names treated as back/title controls.
    pub app_names: Vec<String>,
    /// Optional maximum step depth (clamped to `1..=8`).
    pub max_depth: Option<usize>,
}

/// One validation issue reported by [`validate_app_map`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationIssue {
    /// Stable machine-readable error code.
    pub code: String,
    /// JSON path identifying the offending field.
    pub path: String,
    /// Safe human-readable diagnostic message (never echoes raw secrets or PII).
    pub message: String,
}

/// Result returned by [`validate_app_map`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationReport {
    /// Whether all validation checks passed.
    pub valid: bool,
    /// Whether `--strict` rules were enforced.
    pub strict: bool,
    /// Total screen count in the map.
    pub screen_count: usize,
    /// Total edge count in the map.
    pub edge_count: usize,
    /// Collected validation errors (empty when `valid == true`).
    pub errors: Vec<ValidationIssue>,
}

/// Summary statistics returned by [`sanitize_app_map`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SanitizeStats {
    /// Whether `session_id` was present and stripped.
    pub stripped_session_id: bool,
    /// Number of PII or secret replacements performed across fields.
    pub redactions: usize,
    /// Number of raw `point` edges removed.
    pub dropped_point_edges: usize,
    /// Number of duplicate screens merged after redaction and key recomputation.
    pub merged_screens: usize,
    /// Number of duplicate or self-loop edges collapsed after key remapping.
    pub collapsed_edges: usize,
}

const SHA256_K: [u32; 64] = [
    0x428a_2f98,
    0x7137_4491,
    0xb5c0_fbcf,
    0xe9b5_dba5,
    0x3956_c25b,
    0x59f1_11f1,
    0x923f_82a4,
    0xab1c_5ed5,
    0xd807_aa98,
    0x1283_5b01,
    0x2431_85be,
    0x550c_7dc3,
    0x72be_5d74,
    0x80de_b1fe,
    0x9bdc_06a7,
    0xc19b_f174,
    0xe49b_69c1,
    0xefbe_4786,
    0x0fc1_9dc6,
    0x240c_a1cc,
    0x2de9_2c6f,
    0x4a74_84aa,
    0x5cb0_a9dc,
    0x76f9_88da,
    0x983e_5152,
    0xa831_c66d,
    0xb003_27c8,
    0xbf59_7fc7,
    0xc6e0_0bf3,
    0xd5a7_9147,
    0x06ca_6351,
    0x1429_2967,
    0x27b7_0a85,
    0x2e1b_2138,
    0x4d2c_6dfc,
    0x5338_0d13,
    0x650a_7354,
    0x766a_0abb,
    0x81c2_c92e,
    0x9272_2c85,
    0xa2bf_e8a1,
    0xa81a_664b,
    0xc24b_8b70,
    0xc76c_51a3,
    0xd192_e819,
    0xd699_0624,
    0xf40e_3585,
    0x106a_a070,
    0x19a4_c116,
    0x1e37_6c08,
    0x2748_774c,
    0x34b0_bcb5,
    0x391c_0cb3,
    0x4ed8_aa4a,
    0x5b9c_ca4f,
    0x682e_6ff3,
    0x748f_82ee,
    0x78a5_636f,
    0x84c8_7814,
    0x8cc7_0208,
    0x90be_fffa,
    0xa450_6ceb,
    0xbef9_a3f7,
    0xc671_78f2,
];

/// Computes the FIPS 180-4 SHA-256 digest of `data` in pure safe Rust.
#[must_use]
pub fn sha256_digest(data: &[u8]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09_e667,
        0xbb67_ae85,
        0x3c6e_f372,
        0xa54f_f53a,
        0x510e_527f,
        0x9b05_688c,
        0x1f83_d9ab,
        0x5be0_cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.chunks_exact(64) {
        compress_sha256_block(&mut state, block);
    }

    let mut out = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[allow(clippy::many_single_char_names)]
fn compress_sha256_block(state: &mut [u32; 8], block: &[u8]) {
    let mut schedule = [0u32; 64];
    for (i, word) in block.chunks_exact(4).enumerate() {
        schedule[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
    }
    for i in 16..64 {
        let s0 = schedule[i - 15].rotate_right(7)
            ^ schedule[i - 15].rotate_right(18)
            ^ (schedule[i - 15] >> 3);
        let s1 = schedule[i - 2].rotate_right(17)
            ^ schedule[i - 2].rotate_right(19)
            ^ (schedule[i - 2] >> 10);
        schedule[i] = schedule[i - 16]
            .wrapping_add(s0)
            .wrapping_add(schedule[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(schedule[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

/// Computes the canonical screen key (`k` + 32 lowercase SHA-256 hex chars of `[app, title, layout]`).
///
/// Byte-for-byte compatible with `appMapKey` in `public/packages/local/src/app-map.ts`.
#[must_use]
pub fn app_map_key(app: &str, title: &str, layout: &str) -> String {
    let encoded = serde_json::to_string(&[app, title, layout]).unwrap_or_default();
    let digest = sha256_digest(encoded.as_bytes());
    let mut key = String::with_capacity(1 + APP_MAP_KEY_CHARS);
    key.push('k');
    for byte in &digest[..APP_MAP_KEY_CHARS / 2] {
        let _ = write!(key, "{byte:02x}");
    }
    key
}

/// Truncates a control label to `APP_MAP_LABEL_CHARS - 1` characters with a trailing ellipsis.
#[must_use]
pub fn app_map_label(text: &str) -> String {
    let trimmed = trim_js_whitespace(text);
    let max_chars = APP_MAP_LABEL_CHARS - 1;
    let mut chars = trimmed.chars();
    let mut out = String::with_capacity(trimmed.len().min(APP_MAP_LABEL_CHARS));
    for _ in 0..max_chars {
        let Some(ch) = chars.next() else {
            return out;
        };
        out.push(ch);
    }
    if chars.next().is_some() {
        out.push('\u{2026}');
    }
    out
}

/// Normalizes a label or screen title for route matching (NFKC-compatible folds, collapsed
/// whitespace/hyphens/underscores, lowercase), matching `mapName` in `@lusor/local`.
#[must_use]
pub fn map_name(value: &str) -> String {
    let mut folded = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\u{FF01}'..='\u{FF5E}' => {
                if let Some(ascii) = char::from_u32(u32::from(ch) - 0xFEE0) {
                    folded.push(ascii);
                }
            }
            '\u{3000}' | '\u{00A0}' | '\u{2000}'..='\u{200A}' | '\u{202F}' | '\u{205F}' => {
                folded.push(' ');
            }
            '\u{2010}' | '\u{2011}' | '\u{2012}' | '\u{2013}' | '\u{2014}' | '\u{2212}' => {
                folded.push('-');
            }
            '\u{FB00}' => folded.push_str("ff"),
            '\u{FB01}' => folded.push_str("fi"),
            '\u{FB02}' => folded.push_str("fl"),
            '\u{FB03}' => folded.push_str("ffi"),
            '\u{FB04}' => folded.push_str("ffl"),
            other => folded.push(other),
        }
    }

    let mut collapsed = String::with_capacity(folded.len());
    let mut in_sep = false;
    for ch in folded.chars() {
        if ch == '-' || ch == '_' || ch.is_whitespace() {
            if !in_sep && !collapsed.is_empty() {
                collapsed.push(' ');
                in_sep = true;
            }
        } else {
            in_sep = false;
            for lc in ch.to_lowercase() {
                collapsed.push(lc);
            }
        }
    }
    if collapsed.ends_with(' ') {
        collapsed.pop();
    }
    collapsed
}

#[derive(Clone)]
struct RouteStep {
    from: String,
    to: String,
    label: String,
    count: u64,
}

fn bfs_shortest_route(
    out: &BTreeMap<String, Vec<RouteStep>>,
    ends: &[RouteStep],
    sources: &[String],
    depth: usize,
) -> Option<Vec<String>> {
    let mut paths: HashMap<String, Vec<String>> = HashMap::with_capacity(sources.len());
    let mut queue: VecDeque<String> = VecDeque::with_capacity(sources.len());
    for src in sources {
        if !paths.contains_key(src) {
            paths.insert(src.clone(), Vec::new());
            queue.push_back(src.clone());
        }
    }
    while let Some(at) = queue.pop_front() {
        let Some(path) = paths.get(&at).cloned() else {
            continue;
        };
        if path.len() >= depth.saturating_sub(1) {
            continue;
        }
        if let Some(next_steps) = out.get(&at) {
            for step in next_steps {
                if paths.contains_key(&step.to) {
                    continue;
                }
                let mut next_path = Vec::with_capacity(path.len() + 1);
                next_path.extend(path.iter().cloned());
                next_path.push(step.label.clone());
                paths.insert(step.to.clone(), next_path);
                queue.push_back(step.to.clone());
            }
        }
    }

    let mut best: Option<Vec<String>> = None;
    for end in ends {
        if let Some(prefix) = paths.get(&end.from) {
            let candidate_len = prefix.len() + 1;
            if best.as_ref().is_none_or(|b| candidate_len < b.len()) {
                let mut full = Vec::with_capacity(candidate_len);
                full.extend(prefix.iter().cloned());
                full.push(end.label.clone());
                best = Some(full);
            }
        }
    }
    best
}

/// Finds the shortest sequence of named steps ending on `query.target` using BFS up to `max_depth <= 8`.
///
/// Faithfully ports `resolveMapRoute` from `public/packages/local/src/app-map.ts`:
/// - Considers only `tap` / `step` verbs with `label` / `text` / `desc` selector kinds.
/// - Skips back controls (`navigate up`, `back`, app names) and self-loops.
/// - Joins screens by `(app, title)` when titled, else by `key`.
/// - Breaks ties deterministically by `count` descending, then `label` ascending.
#[must_use]
pub fn resolve_map_route(map: &AppMap, query: &AppMapRouteQuery) -> Option<Vec<String>> {
    let target = map_name(&query.target);
    let app = query.app.trim().to_ascii_lowercase();
    if target.is_empty() || app.is_empty() {
        return None;
    }
    let depth = query
        .max_depth
        .unwrap_or(APP_MAP_ROUTE_DEPTH_MAX)
        .clamp(1, APP_MAP_ROUTE_DEPTH_MAX);

    let mut backs: HashSet<String> = BACK_NAMES.iter().map(|s| (*s).to_string()).collect();
    backs.insert(map_name(&app));
    if let Some(tail) = app.rsplit('.').next() {
        backs.insert(map_name(tail));
    }
    for name in &query.app_names {
        let folded = map_name(name);
        if !folded.is_empty() {
            backs.insert(folded);
        }
    }

    let mut node_of: HashMap<&str, String> = HashMap::new();
    for screen in &map.screens {
        if screen.app.trim().to_ascii_lowercase() != app {
            continue;
        }
        let title = map_name(&screen.title);
        let node = if title.is_empty() {
            format!("k:{}", screen.key)
        } else {
            format!("t:{title}")
        };
        node_of.insert(screen.key.as_str(), node);
    }

    let mut step_map: HashMap<(String, String, String), RouteStep> = HashMap::new();
    for edge in &map.edges {
        if !ROUTE_VERBS.contains(&edge.action.verb.as_str())
            || !NAMED_KINDS.contains(&edge.action.kind.as_str())
        {
            continue;
        }
        let label = edge.action.value.trim();
        let name = map_name(label);
        if name.is_empty() || backs.contains(&name) {
            continue;
        }
        let Some(from) = node_of.get(edge.from.as_str()) else {
            continue;
        };
        let Some(to) = node_of.get(edge.to.as_str()) else {
            continue;
        };
        if from == to {
            continue;
        }
        let id = (from.clone(), name, to.clone());
        let entry = step_map.entry(id).or_insert_with(|| RouteStep {
            from: from.clone(),
            to: to.clone(),
            label: label.to_string(),
            count: 0,
        });
        entry.count = entry.count.saturating_add(edge.count);
    }

    let mut ordered: Vec<RouteStep> = step_map.into_values().collect();
    ordered.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.label.cmp(&b.label))
            .then_with(|| a.from.cmp(&b.from))
            .then_with(|| a.to.cmp(&b.to))
    });

    let ends: Vec<RouteStep> = ordered
        .iter()
        .filter(|s| map_name(&s.label) == target)
        .cloned()
        .collect();
    if ends.is_empty() {
        return None;
    }

    let mut out: BTreeMap<String, Vec<RouteStep>> = BTreeMap::new();
    let mut entered: HashSet<String> = HashSet::new();
    for step in ordered {
        entered.insert(step.to.clone());
        out.entry(step.from.clone()).or_default().push(step);
    }

    if let Some(raw_title) = query.from_title.as_deref() {
        let here = map_name(raw_title);
        if !here.is_empty() {
            if let Some(found) = bfs_shortest_route(&out, &ends, &[format!("t:{here}")], depth) {
                return Some(found);
            }
        }
    }

    let roots: Vec<String> = out
        .keys()
        .filter(|k| !entered.contains(k.as_str()))
        .cloned()
        .collect();
    bfs_shortest_route(&out, &ends, &roots, depth)
}

/// Validates an [`AppMap`] for schema integrity, referential consistency, PII/secret leakage,
/// and optional `--strict` contributor rules (including canonical SHA-256 screen keys).
#[must_use]
pub fn validate_app_map(map: &AppMap, strict: bool) -> ValidationReport {
    let mut errors: Vec<ValidationIssue> = Vec::new();
    validate_map_header(map, strict, &mut errors);
    let seen_keys = validate_map_screens(&map.screens, strict, &mut errors);
    validate_map_edges(&map.edges, &seen_keys, strict, &mut errors);

    ValidationReport {
        valid: errors.is_empty(),
        strict,
        screen_count: map.screens.len(),
        edge_count: map.edges.len(),
        errors,
    }
}

/// Validates a raw JSON [`Value`] as an [`AppMap`], enforcing unknown-field rejection on the raw
/// JSON structure when `strict` is enabled.
#[must_use]
pub fn validate_app_map_json(raw_value: &Value, strict: bool) -> ValidationReport {
    if !raw_value.is_object() {
        return ValidationReport {
            valid: false,
            strict,
            screen_count: 0,
            edge_count: 0,
            errors: vec![ValidationIssue {
                code: "invalid_root".to_string(),
                path: "$".to_string(),
                message: "app map JSON root must be an object".to_string(),
            }],
        };
    }

    let mut strict_raw_errors: Vec<ValidationIssue> = Vec::new();
    if strict {
        collect_unknown_json_fields(raw_value, &mut strict_raw_errors);
    }

    let map: AppMap = match serde_json::from_value(raw_value.clone()) {
        Ok(m) => m,
        Err(err) => {
            let mut errors = strict_raw_errors;
            errors.push(ValidationIssue {
                code: "invalid_schema".to_string(),
                path: "$".to_string(),
                message: format!(
                    "invalid app-map JSON structure: {}",
                    sanitize_serde_error(&err)
                ),
            });
            return ValidationReport {
                valid: false,
                strict,
                screen_count: 0,
                edge_count: 0,
                errors,
            };
        }
    };

    let mut report = validate_app_map(&map, strict);
    if !strict_raw_errors.is_empty() {
        report.errors.extend(strict_raw_errors);
        report.valid = false;
    }
    report
}

fn collect_unknown_json_fields(raw_value: &Value, errors: &mut Vec<ValidationIssue>) {
    let Some(root) = raw_value.as_object() else {
        return;
    };
    collect_unknown_object_keys(root, ALLOWED_MAP_KEYS, "$", "top-level", errors);

    if let Some(screens) = root.get("screens").and_then(Value::as_array) {
        for (idx, item) in screens.iter().enumerate() {
            if let Some(obj) = item.as_object() {
                collect_unknown_object_keys(
                    obj,
                    ALLOWED_SCREEN_KEYS,
                    &format!("screens[{idx}]"),
                    "screen",
                    errors,
                );
            }
        }
    }

    if let Some(edges) = root.get("edges").and_then(Value::as_array) {
        for (idx, item) in edges.iter().enumerate() {
            if let Some(obj) = item.as_object() {
                let edge_path = format!("edges[{idx}]");
                collect_unknown_object_keys(obj, ALLOWED_EDGE_KEYS, &edge_path, "edge", errors);
                if let Some(action_obj) = obj.get("action").and_then(Value::as_object) {
                    collect_unknown_object_keys(
                        action_obj,
                        ALLOWED_ACTION_KEYS,
                        &format!("{edge_path}.action"),
                        "action",
                        errors,
                    );
                }
            }
        }
    }
}

fn collect_unknown_object_keys(
    obj: &serde_json::Map<String, Value>,
    allowed: &[&str],
    parent_path: &str,
    scope_label: &str,
    errors: &mut Vec<ValidationIssue>,
) {
    let mut unknown: Vec<&str> = obj
        .keys()
        .map(String::as_str)
        .filter(|k| !allowed.contains(k))
        .collect();
    unknown.sort_unstable();
    for key in unknown {
        let safe_key = sanitize_diagnostic_value(key);
        errors.push(ValidationIssue {
            code: "unknown_field".to_string(),
            path: format!("{parent_path}.{safe_key}"),
            message: format!(
                "unknown {scope_label} field \"{safe_key}\" is not allowed in strict mode"
            ),
        });
    }
}

fn sanitize_diagnostic_value(raw: &str) -> String {
    let (redacted, _) = redact_pii_and_secrets(raw);
    let collapsed: String = redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    app_map_label(&collapsed)
}

fn sanitize_serde_error(err: &serde_json::Error) -> String {
    let raw = err.to_string();
    let (redacted, _) = redact_pii_and_secrets(&raw);
    redact_quoted_serde_strings(&redacted)
}

fn redact_quoted_serde_strings(msg: &str) -> String {
    const MARKER: &str = "string \"";
    let mut out = String::with_capacity(msg.len());
    let mut rest = msg;
    while let Some(pos) = rest.find(MARKER) {
        out.push_str(&rest[..pos + MARKER.len()]);
        out.push_str("<redacted>\"");
        let after = &rest[pos + MARKER.len()..];
        let mut chars = after.char_indices();
        let mut escaped = false;
        let mut end_idx = after.len();
        for (idx, ch) in &mut chars {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                end_idx = idx + 1;
                break;
            }
        }
        rest = &after[end_idx..];
    }
    out.push_str(rest);
    out
}

fn validate_map_header(map: &AppMap, strict: bool, errors: &mut Vec<ValidationIssue>) {
    if map.schema_version != APP_MAP_SCHEMA_VERSION {
        errors.push(ValidationIssue {
            code: "invalid_schema_version".to_string(),
            path: "schemaVersion".to_string(),
            message: format!(
                "schemaVersion must be {APP_MAP_SCHEMA_VERSION} (got {})",
                map.schema_version
            ),
        });
    }

    if !matches!(map.platform.as_str(), "android" | "ios") {
        errors.push(ValidationIssue {
            code: "invalid_platform".to_string(),
            path: "platform".to_string(),
            message: format!(
                "platform must be \"android\" or \"ios\" (got \"{}\")",
                sanitize_diagnostic_value(&map.platform)
            ),
        });
    }

    if let Some(sid) = map.session_id.as_deref() {
        if !sid.trim().is_empty() {
            errors.push(ValidationIssue {
                code: "session_id_present".to_string(),
                path: "session_id".to_string(),
                message: "session_id must be stripped before sharing (run `phone map sanitize`)"
                    .to_string(),
            });
        }
    }

    if strict && !map.sanitized {
        errors.push(ValidationIssue {
            code: "not_sanitized".to_string(),
            path: "sanitized".to_string(),
            message: "strict validation requires sanitized == true (run `phone map sanitize`)"
                .to_string(),
        });
    }

    if let Some(app) = map.app.as_deref() {
        check_field_pii(app, "app", errors);
    }

    if map.screens.is_empty() {
        errors.push(ValidationIssue {
            code: "empty_screens".to_string(),
            path: "screens".to_string(),
            message: "screens must not be empty".to_string(),
        });
    }
}

fn validate_map_screens<'a>(
    screens: &'a [AppMapScreen],
    strict: bool,
    errors: &mut Vec<ValidationIssue>,
) -> HashSet<&'a str> {
    let mut seen_keys: HashSet<&'a str> = HashSet::with_capacity(screens.len());
    for (idx, screen) in screens.iter().enumerate() {
        let base = format!("screens[{idx}]");
        if screen.key.trim().is_empty() {
            errors.push(ValidationIssue {
                code: "empty_screen_key".to_string(),
                path: format!("{base}.key"),
                message: "screen key must not be empty".to_string(),
            });
        } else {
            if !seen_keys.insert(screen.key.as_str()) {
                errors.push(ValidationIssue {
                    code: "duplicate_screen_key".to_string(),
                    path: format!("{base}.key"),
                    message: format!(
                        "duplicate screen key \"{}\"",
                        sanitize_diagnostic_value(&screen.key)
                    ),
                });
            }
            if strict {
                let expected = app_map_key(&screen.app, &screen.title, &screen.layout);
                if screen.key != expected {
                    errors.push(ValidationIssue {
                        code: "non_canonical_screen_key".to_string(),
                        path: format!("{base}.key"),
                        message: "screen key does not match canonical SHA-256 fingerprint (run `phone map sanitize`)"
                            .to_string(),
                    });
                }
            }
        }

        if screen.app.trim().is_empty() {
            errors.push(ValidationIssue {
                code: "empty_screen_app".to_string(),
                path: format!("{base}.app"),
                message: "screen app must not be empty".to_string(),
            });
        } else {
            check_field_pii(&screen.app, &format!("{base}.app"), errors);
        }

        check_field_pii(&screen.title, &format!("{base}.title"), errors);
        check_field_pii(&screen.layout, &format!("{base}.layout"), errors);
        for (c_idx, control) in screen.controls.iter().enumerate() {
            check_field_pii(control, &format!("{base}.controls[{c_idx}]"), errors);
        }
    }
    seen_keys
}

fn validate_map_edges(
    edges: &[AppMapEdge],
    seen_keys: &HashSet<&str>,
    strict: bool,
    errors: &mut Vec<ValidationIssue>,
) {
    for (idx, edge) in edges.iter().enumerate() {
        let base = format!("edges[{idx}]");
        if !seen_keys.contains(edge.from.as_str()) {
            errors.push(ValidationIssue {
                code: "dangling_edge_from".to_string(),
                path: format!("{base}.from"),
                message: format!(
                    "edge source \"{}\" does not exist in screens",
                    sanitize_diagnostic_value(&edge.from)
                ),
            });
        }
        if !seen_keys.contains(edge.to.as_str()) {
            errors.push(ValidationIssue {
                code: "dangling_edge_to".to_string(),
                path: format!("{base}.to"),
                message: format!(
                    "edge target \"{}\" does not exist in screens",
                    sanitize_diagnostic_value(&edge.to)
                ),
            });
        }
        if edge.action.verb.trim().is_empty() {
            errors.push(ValidationIssue {
                code: "empty_action_verb".to_string(),
                path: format!("{base}.action.verb"),
                message: "edge action verb must not be empty".to_string(),
            });
        }
        if !VALID_ACTION_KINDS.contains(&edge.action.kind.as_str()) {
            errors.push(ValidationIssue {
                code: "invalid_action_kind".to_string(),
                path: format!("{base}.action.kind"),
                message: format!(
                    "unknown edge action kind \"{}\" (expected one of: {})",
                    sanitize_diagnostic_value(&edge.action.kind),
                    VALID_ACTION_KINDS.join(", ")
                ),
            });
        }
        if strict && edge.action.kind == "point" {
            errors.push(ValidationIssue {
                code: "raw_point_edge".to_string(),
                path: format!("{base}.action.kind"),
                message: "strict validation rejects raw coordinate-only point edges (run `phone map sanitize`)".to_string(),
            });
        }
        check_field_pii(&edge.app, &format!("{base}.app"), errors);
        check_field_pii(&edge.action.value, &format!("{base}.action.value"), errors);
    }
}

/// Scrubs PII, secrets, `session_id`, and raw `point` edges from `map`, recomputes deterministic
/// screen keys while remapping all edges, and sets `sanitized = true`.
#[must_use]
pub fn sanitize_app_map(map: &mut AppMap, drop_points: bool) -> SanitizeStats {
    let mut stats = SanitizeStats::default();

    if map.session_id.take().is_some() {
        stats.stripped_session_id = true;
    }
    if let Some(app) = &mut map.app {
        let (clean, count) = redact_pii_and_secrets(app);
        *app = clean;
        stats.redactions += count;
    }

    let (new_screens, key_remap) = sanitize_screens(map.screens.drain(..), &mut stats);
    let new_edges = sanitize_edges(map.edges.drain(..), &key_remap, drop_points, &mut stats);

    map.schema_version = APP_MAP_SCHEMA_VERSION;
    map.sanitized = true;
    map.screens = new_screens;
    map.edges = new_edges;

    if map.app.as_deref().is_none_or(|a| a.trim().is_empty()) {
        map.app = infer_unique_app(map);
    }

    stats
}

fn sanitize_screens<I>(
    screens: I,
    stats: &mut SanitizeStats,
) -> (Vec<AppMapScreen>, HashMap<String, String>)
where
    I: IntoIterator<Item = AppMapScreen>,
{
    let mut key_remap: HashMap<String, String> = HashMap::new();
    let mut new_screens: Vec<AppMapScreen> = Vec::new();
    let mut index_by_new_key: HashMap<String, usize> = HashMap::new();

    for screen in screens {
        let old_key = screen.key;
        let (app, c0) = redact_pii_and_secrets(&screen.app);
        let (title, c1) = redact_pii_and_secrets(&screen.title);
        let (layout, c2) = redact_pii_and_secrets(&screen.layout);
        stats.redactions += c0 + c1 + c2;

        let mut clean_controls: Vec<String> = Vec::with_capacity(screen.controls.len());
        for ctrl in screen.controls {
            let (clean, c) = redact_pii_and_secrets(&ctrl);
            stats.redactions += c;
            let trimmed = app_map_label(&clean);
            if !trimmed.is_empty() && !clean_controls.contains(&trimmed) {
                clean_controls.push(trimmed);
            }
        }

        let new_key = app_map_key(&app, &title, &layout);
        key_remap.insert(old_key, new_key.clone());

        if let Some(&existing_idx) = index_by_new_key.get(&new_key) {
            stats.merged_screens += 1;
            let existing = &mut new_screens[existing_idx];
            for ctrl in clean_controls {
                if existing.controls.len() >= APP_MAP_CONTROLS_MAX {
                    break;
                }
                if !existing.controls.contains(&ctrl) {
                    existing.controls.push(ctrl);
                }
            }
        } else {
            clean_controls.truncate(APP_MAP_CONTROLS_MAX);
            index_by_new_key.insert(new_key.clone(), new_screens.len());
            new_screens.push(AppMapScreen {
                key: new_key,
                app,
                title,
                layout,
                controls: clean_controls,
            });
        }
    }

    (new_screens, key_remap)
}

fn sanitize_edges<I>(
    edges: I,
    key_remap: &HashMap<String, String>,
    drop_points: bool,
    stats: &mut SanitizeStats,
) -> Vec<AppMapEdge>
where
    I: IntoIterator<Item = AppMapEdge>,
{
    let mut new_edges: Vec<AppMapEdge> = Vec::new();
    let mut edge_index: HashMap<(String, String, String, String, String, String), usize> =
        HashMap::new();

    for edge in edges {
        if drop_points && edge.action.kind == "point" {
            stats.dropped_point_edges += 1;
            continue;
        }
        let Some(new_from) = key_remap.get(&edge.from).cloned() else {
            stats.collapsed_edges += 1;
            continue;
        };
        let Some(new_to) = key_remap.get(&edge.to).cloned() else {
            stats.collapsed_edges += 1;
            continue;
        };
        if new_from == new_to {
            stats.collapsed_edges += 1;
            continue;
        }
        let (clean_app, c0) = redact_pii_and_secrets(&edge.app);
        let (clean_val, c1) = redact_pii_and_secrets(&edge.action.value);
        stats.redactions += c0 + c1;

        let dedup_key = (
            new_from.clone(),
            clean_app.clone(),
            edge.action.verb.clone(),
            edge.action.kind.clone(),
            clean_val.clone(),
            new_to.clone(),
        );
        if let Some(&idx) = edge_index.get(&dedup_key) {
            stats.collapsed_edges += 1;
            new_edges[idx].count = new_edges[idx].count.saturating_add(edge.count);
        } else {
            edge_index.insert(dedup_key, new_edges.len());
            new_edges.push(AppMapEdge {
                from: new_from,
                app: clean_app,
                action: AppMapAction {
                    verb: edge.action.verb,
                    kind: edge.action.kind,
                    value: clean_val,
                },
                to: new_to,
                count: edge.count.max(1),
            });
        }
    }

    new_edges
}

/// Renders an [`AppMap`] as compact plain text.
#[must_use]
pub fn format_map_compact(map: &AppMap) -> String {
    let mut out = String::new();
    let app_label = map.app.as_deref().unwrap_or("-");
    let _ = writeln!(
        out,
        "app={app_label} platform={} sanitized={} screens={} edges={}",
        map.platform,
        map.sanitized,
        map.screens.len(),
        map.edges.len()
    );

    let title_by_key: HashMap<&str, &str> = map
        .screens
        .iter()
        .map(|s| {
            let label = if s.title.trim().is_empty() {
                s.key.as_str()
            } else {
                s.title.as_str()
            };
            (s.key.as_str(), label)
        })
        .collect();

    out.push_str("\nScreens:\n");
    for screen in &map.screens {
        let preview: Vec<&str> = screen.controls.iter().take(6).map(String::as_str).collect();
        let extra = screen.controls.len().saturating_sub(preview.len());
        let suffix = if extra > 0 {
            format!(" (+{extra} more)")
        } else {
            String::new()
        };
        let _ = writeln!(
            out,
            "  {}  \"{}\"  app={}  controls=[{}]{}",
            screen.key,
            screen.title,
            screen.app,
            preview.join(", "),
            suffix
        );
    }

    out.push_str("\nEdges:\n");
    if map.edges.is_empty() {
        out.push_str("  (none)\n");
    } else {
        for edge in &map.edges {
            let from_t = title_by_key
                .get(edge.from.as_str())
                .copied()
                .unwrap_or(edge.from.as_str());
            let to_t = title_by_key
                .get(edge.to.as_str())
                .copied()
                .unwrap_or(edge.to.as_str());
            let val = if edge.action.value.is_empty() {
                edge.action.kind.as_str()
            } else {
                edge.action.value.as_str()
            };
            let _ = writeln!(
                out,
                "  \"{from_t}\" --[{} {} x{}]--> \"{to_t}\"",
                edge.action.verb, val, edge.count
            );
        }
    }

    out.trim_end().to_string()
}

/// Renders an [`AppMap`] as clean Markdown.
#[must_use]
pub fn format_map_markdown(map: &AppMap) -> String {
    let mut out = String::new();
    let heading = map
        .app
        .as_deref()
        .filter(|a| !a.trim().is_empty())
        .unwrap_or("App Map");
    let _ = writeln!(out, "# {heading}\n");
    let _ = writeln!(
        out,
        "> platform: `{}` | sanitized: `{}` | screens: {} | edges: {}\n",
        map.platform,
        map.sanitized,
        map.screens.len(),
        map.edges.len()
    );

    let title_by_key: HashMap<&str, &str> = map
        .screens
        .iter()
        .map(|s| {
            let label = if s.title.trim().is_empty() {
                s.key.as_str()
            } else {
                s.title.as_str()
            };
            (s.key.as_str(), label)
        })
        .collect();

    out.push_str("## Screens\n\n");
    for screen in &map.screens {
        let _ = writeln!(
            out,
            "- **{}** (`{}`) in `{}` (layout: `{}`)",
            screen.title, screen.key, screen.app, screen.layout
        );
        if !screen.controls.is_empty() {
            let _ = writeln!(out, "  Controls: {}", screen.controls.join(", "));
        }
    }

    out.push_str("\n## Edges\n\n");
    if map.edges.is_empty() {
        out.push_str("_(no edges)_\n");
    } else {
        for edge in &map.edges {
            let from_t = title_by_key
                .get(edge.from.as_str())
                .copied()
                .unwrap_or(edge.from.as_str());
            let to_t = title_by_key
                .get(edge.to.as_str())
                .copied()
                .unwrap_or(edge.to.as_str());
            let val = if edge.action.value.is_empty() {
                edge.action.kind.as_str()
            } else {
                edge.action.value.as_str()
            };
            let _ = writeln!(
                out,
                "- `{from_t}` -> `{to_t}` via `{}` (`{}`: \"{}\", x{})",
                edge.action.verb, edge.action.kind, val, edge.count
            );
        }
    }

    out.trim_end().to_string()
}

/// Renders an [`AppMap`] as a clean `flowchart LR` Mermaid diagram with quoted labels,
/// collision-free safe node IDs, and deduplicated edges.
#[must_use]
pub fn format_map_mermaid(map: &AppMap) -> String {
    let mut out = String::from("flowchart LR\n");
    let mut id_by_key: HashMap<&str, String> = HashMap::with_capacity(map.screens.len());

    for (idx, screen) in map.screens.iter().enumerate() {
        let node_id = format!("s{idx}");
        let raw_label = if screen.title.trim().is_empty() {
            screen.key.as_str()
        } else {
            screen.title.as_str()
        };
        let safe_label = escape_mermaid_label(raw_label);
        let _ = writeln!(out, "  {node_id}[\"{safe_label}\"]");
        id_by_key.insert(screen.key.as_str(), node_id);
    }

    let mut seen_edges: HashSet<(String, String, String)> = HashSet::new();
    for edge in &map.edges {
        let Some(from_id) = id_by_key.get(edge.from.as_str()) else {
            continue;
        };
        let Some(to_id) = id_by_key.get(edge.to.as_str()) else {
            continue;
        };
        let raw_label = if edge.action.value.trim().is_empty() {
            format!("{} ({})", edge.action.verb, edge.action.kind)
        } else {
            edge.action.value.trim().to_string()
        };
        let safe_label = escape_mermaid_label(&raw_label);
        if seen_edges.insert((from_id.clone(), to_id.clone(), safe_label.clone())) {
            let _ = writeln!(out, "  {from_id} -->|\"{safe_label}\"| {to_id}");
        }
    }

    out.trim_end().to_string()
}

fn escape_mermaid_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for ch in raw.chars() {
        match ch {
            '"' => {
                out.push('\'');
                prev_space = false;
            }
            '|' => {
                out.push('/');
                prev_space = false;
            }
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
    let trimmed = out.trim();
    if trimmed.is_empty() {
        "screen".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Fingerprints a live [`SnapshotScreen`] into an [`AppMapScreen`] node.
#[must_use]
pub fn fingerprint_snapshot(screen: &SnapshotScreen) -> AppMapScreen {
    let app = screen
        .app
        .as_deref()
        .map(trim_js_whitespace)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();

    let title = extract_screen_title(screen, &app);
    let layout = extract_screen_layout(screen);
    let controls = extract_screen_controls(screen);
    let key = app_map_key(&app, &title, &layout);

    AppMapScreen {
        key,
        app,
        title,
        layout,
        controls,
    }
}

fn extract_screen_title(screen: &SnapshotScreen, app: &str) -> String {
    let screen_height = i64::from(screen.size.map_or(2400, |s| s.height.max(1)));
    let header_cutoff = screen_height / 4;

    // 1. Prefer explicit title/toolbar/header elements near the top of the screen.
    for el in &screen.elements {
        let Some(label) = clean_heading_candidate(el) else {
            continue;
        };
        let id_hint = el.id.as_deref().unwrap_or("").to_ascii_lowercase();
        let class_hint = el.class.to_ascii_lowercase();
        let is_header = id_hint.contains("title")
            || id_hint.contains("toolbar")
            || id_hint.contains("header")
            || id_hint.contains("action_bar")
            || id_hint.contains("navigation_bar")
            || class_hint.contains("navigationbar");
        if is_header && i64::from(el.frame[1]) <= header_cutoff * 2 {
            return app_map_label(&label);
        }
    }

    // 2. Otherwise take the first non-back static text or heading near the top band.
    for el in &screen.elements {
        if i64::from(el.frame[1]) > header_cutoff {
            continue;
        }
        let role = short_role(&el.class);
        if !matches!(role, "text" | "view") {
            continue;
        }
        if let Some(label) = clean_heading_candidate(el) {
            return app_map_label(&label);
        }
    }

    // 3. Fall back to any first readable text label on screen.
    for el in &screen.elements {
        if let Some(label) = clean_heading_candidate(el) {
            return app_map_label(&label);
        }
    }

    // 4. Fall back to the trailing app segment.
    let fallback = app.rsplit('.').next().unwrap_or(app);
    app_map_label(fallback)
}

fn clean_heading_candidate(el: &InteractElement) -> Option<String> {
    let raw = el
        .text
        .as_deref()
        .map(trim_js_whitespace)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            el.desc
                .as_deref()
                .map(trim_js_whitespace)
                .filter(|s| !s.is_empty())
        })?;
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    let lowered = map_name(&collapsed);
    if BACK_NAMES.contains(&lowered.as_str())
        || matches!(
            lowered.as_str(),
            "more options" | "search" | "close" | "dismiss"
        )
    {
        return None;
    }
    if looks_like_status_bar_text(&collapsed) {
        return None;
    }
    Some(collapsed)
}

fn looks_like_status_bar_text(s: &str) -> bool {
    let trimmed = s.trim();
    // Skip clocks like "12:34" or "9:41 AM" and battery percentages like "100%".
    if trimmed.ends_with('%')
        && trimmed[..trimmed.len() - 1]
            .bytes()
            .all(|b| b.is_ascii_digit())
    {
        return true;
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    if parts.len() == 2
        && (1..=2).contains(&parts[0].len())
        && parts[0].bytes().all(|b| b.is_ascii_digit())
        && parts[1]
            .as_bytes()
            .get(..2)
            .is_some_and(|b| b.iter().all(u8::is_ascii_digit))
    {
        return true;
    }
    false
}

fn extract_screen_layout(screen: &SnapshotScreen) -> String {
    let mut roles: Vec<&'static str> = Vec::new();
    for el in &screen.elements {
        let role = short_role(&el.class);
        if role != "view" && !roles.contains(&role) {
            roles.push(role);
        }
    }
    roles.sort_unstable();

    let mut stable_ids: Vec<String> = Vec::new();
    for el in &screen.elements {
        let Some(raw_id) = el.id.as_deref() else {
            continue;
        };
        let tail = raw_id.rsplit_once(":id/").map_or(raw_id, |(_, t)| t);
        let tail = tail.rsplit_once('/').map_or(tail, |(_, t)| t).trim();
        if tail.is_empty() || tail.len() > 32 || tail.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let lowered = tail.to_ascii_lowercase();
        if !stable_ids.contains(&lowered) {
            stable_ids.push(lowered);
            if stable_ids.len() >= 6 {
                break;
            }
        }
    }
    stable_ids.sort();

    if roles.is_empty() && stable_ids.is_empty() {
        return "empty".to_string();
    }
    if stable_ids.is_empty() {
        roles.join(",")
    } else {
        format!("{}|{}", roles.join(","), stable_ids.join(","))
    }
}

pub(crate) fn is_scroll_or_page_container(el: &InteractElement, screen: &SnapshotScreen) -> bool {
    let lower = el.class.to_ascii_lowercase();
    if lower.contains("scrollview")
        || lower.contains("recyclerview")
        || lower.contains("listview")
        || lower.contains("gridview")
        || lower.contains("viewpager")
        || lower.contains("webview")
    {
        return true;
    }
    let has_own_label = el
        .text
        .as_deref()
        .is_some_and(|t| !trim_js_whitespace(t).is_empty())
        || el
            .desc
            .as_deref()
            .is_some_and(|d| !trim_js_whitespace(d).is_empty());
    if !has_own_label {
        if let Some(size) = screen.size {
            let max_h = i64::from(size.height.max(1));
            if i64::from(el.frame[3]) * 100 >= max_h * 55 {
                return true;
            }
        }
    }
    false
}

pub(crate) fn frame_contains(outer: [i32; 4], inner: [i32; 4]) -> bool {
    if outer[2] <= 0 || outer[3] <= 0 || inner[2] <= 0 || inner[3] <= 0 {
        return false;
    }
    let ox1 = i64::from(outer[0]);
    let oy1 = i64::from(outer[1]);
    let ox2 = ox1 + i64::from(outer[2]);
    let oy2 = oy1 + i64::from(outer[3]);
    let ix1 = i64::from(inner[0]);
    let iy1 = i64::from(inner[1]);
    let ix2 = ix1 + i64::from(inner[2]);
    let iy2 = iy1 + i64::from(inner[3]);
    ix1 >= ox1 - 2 && iy1 >= oy1 - 2 && ix2 <= ox2 + 2 && iy2 <= oy2 + 2
}

pub(crate) fn own_element_label(el: &InteractElement) -> Option<String> {
    let raw = el
        .text
        .as_deref()
        .map(trim_js_whitespace)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            el.desc
                .as_deref()
                .map(trim_js_whitespace)
                .filter(|s| !s.is_empty())
        })?;
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut = app_map_label(&collapsed);
    if cut.is_empty() {
        None
    } else {
        Some(cut)
    }
}

/// Resolves a semantic control label for element `idx`: uses the element's own `text`/`desc`
/// when present, or falls back to the primary title/text child contained inside a clickable
/// row container (the standard Android `RecyclerView` / `LinearLayout` row pattern).
pub(crate) fn effective_control_label(screen: &SnapshotScreen, idx: usize) -> Option<String> {
    let el = screen.elements.get(idx)?;
    if let Some(own) = own_element_label(el) {
        return Some(own);
    }
    if is_scroll_or_page_container(el, screen) {
        return None;
    }

    let mut fallback: Option<String> = None;
    for child in &screen.elements[idx + 1..] {
        if !frame_contains(el.frame, child.frame) {
            break;
        }
        let Some(lbl) = own_element_label(child) else {
            continue;
        };
        let is_title_id = child.id.as_deref().is_some_and(|raw| {
            let lower = raw.to_ascii_lowercase();
            lower.ends_with(":id/title") || lower.ends_with("_title") || lower.ends_with("/title")
        });
        if is_title_id {
            return Some(lbl);
        }
        if fallback.is_none() {
            fallback = Some(lbl);
        }
    }
    fallback
}

fn extract_screen_controls(screen: &SnapshotScreen) -> Vec<String> {
    let native_flags = parse_formatted_interactivity(screen);
    let mut controls: Vec<String> = Vec::new();
    for (idx, el) in screen.elements.iter().enumerate() {
        if !is_snapshot_element_interactive(el, idx, native_flags.as_deref()) {
            continue;
        }
        if is_scroll_or_page_container(el, screen) {
            continue;
        }
        let Some(cut) = effective_control_label(screen, idx) else {
            continue;
        };
        if !cut.is_empty() && !controls.contains(&cut) {
            controls.push(cut);
            if controls.len() >= APP_MAP_CONTROLS_MAX {
                break;
            }
        }
    }
    controls
}

/// Executes a parsed [`MapAction`] subcommand (`show`, `route`, `validate`, `sanitize`, `record`).
///
/// # Errors
///
/// Returns [`CliError`] on I/O, JSON parsing, validation setup, or live device errors.
pub fn run_map(global: &GlobalOptions, action: &MapAction) -> Result<CommandOutput, CliError> {
    match action {
        MapAction::Show { input, format } => run_map_show(global, input, *format),
        MapAction::Route {
            input,
            to,
            app,
            from_title,
            max_depth,
        } => run_map_route(input, to, app.as_deref(), from_title.as_deref(), *max_depth),
        MapAction::Validate { input, strict } => run_map_validate(input, *strict),
        MapAction::Sanitize {
            in_path,
            out_path,
            in_place,
            drop_points,
        } => run_map_sanitize(
            in_path,
            out_path.as_deref(),
            *in_place,
            *drop_points,
            global.output_format() == OutputFormat::Json,
        ),
        MapAction::Record {
            out_path,
            steps,
            interval_ms,
            sanitize,
        } => run_map_record(global, out_path.as_deref(), *steps, *interval_ms, *sanitize),
    }
}

fn run_map_show(
    global: &GlobalOptions,
    input: &MapInput,
    format_override: Option<MapShowFormat>,
) -> Result<CommandOutput, CliError> {
    let map = load_map_input(input)?;
    let fmt = format_override.unwrap_or(match global.output_format() {
        OutputFormat::Compact => MapShowFormat::Compact,
        OutputFormat::Markdown => MapShowFormat::Markdown,
        OutputFormat::Json => MapShowFormat::Json,
    });

    let text = match fmt {
        MapShowFormat::Compact => format_map_compact(&map),
        MapShowFormat::Markdown => format_map_markdown(&map),
        MapShowFormat::Mermaid => format_map_mermaid(&map),
        MapShowFormat::Json => serde_json::to_string_pretty(&map).unwrap_or_default(),
    };

    let mut payload = serde_json::Map::new();
    payload.insert("format".to_string(), json!(fmt.as_str()));
    payload.insert("screenCount".to_string(), json!(map.screens.len()));
    payload.insert("edgeCount".to_string(), json!(map.edges.len()));
    if fmt == MapShowFormat::Mermaid {
        payload.insert("mermaid".to_string(), json!(text));
    }
    payload.insert(
        "map".to_string(),
        serde_json::to_value(&map).unwrap_or(Value::Null),
    );
    Ok(CommandOutput::ok(text, Value::Object(payload)))
}

fn run_map_route(
    input: &MapInput,
    to: &str,
    app_arg: Option<&str>,
    from_title: Option<&str>,
    max_depth: Option<usize>,
) -> Result<CommandOutput, CliError> {
    let map = load_map_input(input)?;
    let resolved_app = resolve_route_app(&map, app_arg)?;

    let query = AppMapRouteQuery {
        target: to.to_string(),
        app: resolved_app.clone(),
        from_title: from_title.map(ToString::to_string),
        app_names: Vec::new(),
        max_depth,
    };

    if let Some(steps) = resolve_map_route(&map, &query) {
        let text = steps.join(" -> ");
        Ok(CommandOutput::ok(
            text,
            json!({
                "found": true,
                "app": resolved_app,
                "target": to,
                "fromTitle": from_title,
                "length": steps.len(),
                "steps": steps,
            }),
        ))
    } else {
        Ok(CommandOutput::ok(
            format!("no route found to \"{to}\" in {resolved_app}"),
            json!({
                "found": false,
                "app": resolved_app,
                "target": to,
                "fromTitle": from_title,
                "length": 0,
                "steps": [],
            }),
        )
        .with_exit_code(EXIT_RUNTIME))
    }
}

fn resolve_route_app(map: &AppMap, explicit: Option<&str>) -> Result<String, CliError> {
    if let Some(raw) = explicit {
        let trimmed = raw.trim();
        let lower = trimmed.to_ascii_lowercase();
        let has_exact = map
            .screens
            .iter()
            .any(|s| s.app.trim().to_ascii_lowercase() == lower);
        if has_exact {
            return Ok(trimmed.to_string());
        }
        let platform = if map.platform.eq_ignore_ascii_case("ios") {
            Platform::Ios
        } else {
            Platform::Android
        };
        let aliased = resolve_app_target(trimmed, platform);
        if map
            .screens
            .iter()
            .any(|s| s.app.trim().eq_ignore_ascii_case(&aliased))
        {
            return Ok(aliased);
        }
        return Ok(trimmed.to_string());
    }

    if let Some(primary) = map.app.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(primary.to_string());
    }
    if let Some(unique) = infer_unique_app(map) {
        return Ok(unique);
    }
    Err(CliError::bad_request(
        "bad_request",
        "map has zero or multiple apps; pass --app <app>",
    ))
}

fn infer_unique_app(map: &AppMap) -> Option<String> {
    let mut found: Option<String> = None;
    for screen in &map.screens {
        let trimmed = screen.app.trim();
        if trimmed.is_empty() {
            continue;
        }
        match &found {
            None => found = Some(trimmed.to_string()),
            Some(existing) if existing.eq_ignore_ascii_case(trimmed) => {}
            Some(_) => return None,
        }
    }
    found
}

fn run_map_validate(input: &MapInput, strict: bool) -> Result<CommandOutput, CliError> {
    let raw_value = load_raw_json_input(input)?;
    let report = validate_app_map_json(&raw_value, strict);
    Ok(validation_report_output(&report))
}

fn validation_report_output(report: &ValidationReport) -> CommandOutput {
    if report.valid {
        let mode = if report.strict { "strict" } else { "standard" };
        CommandOutput::ok(
            format!(
                "ok: valid app map ({mode}, {} screens, {} edges)",
                report.screen_count, report.edge_count
            ),
            serde_json::to_value(report).unwrap_or_else(|_| json!({ "valid": true })),
        )
    } else {
        let mut text = String::new();
        for (idx, err) in report.errors.iter().enumerate() {
            if idx > 0 {
                text.push('\n');
            }
            let _ = write!(text, "error [{}] {}: {}", err.code, err.path, err.message);
        }
        CommandOutput::ok(
            text,
            serde_json::to_value(report).unwrap_or_else(|_| json!({ "valid": false })),
        )
        .with_exit_code(EXIT_RUNTIME)
    }
}

fn run_map_sanitize(
    in_path: &str,
    out_path: Option<&str>,
    in_place: bool,
    drop_points: bool,
    json_mode: bool,
) -> Result<CommandOutput, CliError> {
    let mut map = load_map_from_path(Path::new(in_path), false)?;
    let stats = sanitize_app_map(&mut map, drop_points);
    let target = if in_place { Some(in_path) } else { out_path };

    if let Some(dest) = target {
        write_json_atomic(Path::new(dest), &map)?;
        let text = format!(
            "ok: sanitized app map -> {dest} ({} screens, {} edges, {} redactions, {} dropped point edges)",
            map.screens.len(),
            map.edges.len(),
            stats.redactions,
            stats.dropped_point_edges
        );
        Ok(CommandOutput::ok(
            text,
            json!({
                "path": dest,
                "sanitized": true,
                "screenCount": map.screens.len(),
                "edgeCount": map.edges.len(),
                "stats": stats,
                "map": map,
            }),
        ))
    } else {
        let pretty = serde_json::to_string_pretty(&map).map_err(|err| {
            CliError::runtime(
                "serialize_error",
                format!("failed to encode app map: {err}"),
            )
        })?;
        let payload = if json_mode {
            json!({
                "sanitized": true,
                "screenCount": map.screens.len(),
                "edgeCount": map.edges.len(),
                "stats": stats,
                "map": map,
            })
        } else {
            serde_json::to_value(&map).unwrap_or(Value::Null)
        };
        Ok(CommandOutput::ok(pretty, payload))
    }
}

fn run_map_record(
    global: &GlobalOptions,
    out_path: Option<&str>,
    steps: usize,
    interval_ms: u64,
    sanitize: bool,
) -> Result<CommandOutput, CliError> {
    if global.cloud {
        return Err(CliError::bad_request(
            "unsupported",
            "`phone map record` runs locally against a connected iPhone or Android device (omit --cloud)",
        ));
    }

    with_local_engine(global, |engine, _| {
        let mut map = record_live_map(
            engine,
            steps,
            Duration::from_millis(interval_ms),
            out_path.map(Path::new),
            sanitize,
        )?;
        let sanitize_stats = if sanitize {
            Some(sanitize_app_map(&mut map, true))
        } else {
            None
        };
        if let Some(dest) = out_path {
            write_json_atomic(Path::new(dest), &map)?;
        }

        let text = match (out_path, global.output_format()) {
            (Some(dest), OutputFormat::Compact) => format!(
                "ok: recorded {} screens and {} edges -> {dest}",
                map.screens.len(),
                map.edges.len()
            ),
            (_, OutputFormat::Markdown) => format_map_markdown(&map),
            (_, OutputFormat::Compact | OutputFormat::Json) => format_map_compact(&map),
        };

        Ok(CommandOutput::ok(
            text,
            json!({
                "path": out_path,
                "steps": steps,
                "intervalMs": interval_ms,
                "sanitized": map.sanitized,
                "sanitizeStats": sanitize_stats,
                "screenCount": map.screens.len(),
                "edgeCount": map.edges.len(),
                "map": map,
            }),
        ))
    })
}

/// Polls `engine` for `steps` snapshots separated by `interval`, recording unique screens and
/// inferred transitions into an [`AppMap`].
///
/// When `flush_out` is provided, writes an atomic checkpoint to that path whenever a new screen
/// or transition is recorded so interrupting early leaves a valid `app-map.json` on disk.
///
/// # Errors
///
/// Returns [`CliError`] on driver snapshot or filesystem write errors.
pub fn record_live_map<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    steps: usize,
    interval: Duration,
    flush_out: Option<&Path>,
    sanitize_on_flush: bool,
) -> Result<AppMap, CliError> {
    let platform = match engine.platform() {
        Platform::Android => "android",
        Platform::Ios => "ios",
    };
    let mut map = AppMap {
        schema_version: APP_MAP_SCHEMA_VERSION,
        app: None,
        platform: platform.to_string(),
        sanitized: false,
        session_id: None,
        screens: Vec::new(),
        edges: Vec::new(),
    };
    let mut screen_idx: HashMap<String, usize> = HashMap::new();
    let mut edge_idx: HashMap<(String, String, String, String, String), usize> = HashMap::new();
    let mut prev_screen: Option<AppMapScreen> = None;

    for step in 0..steps {
        if step > 0 && !interval.is_zero() {
            thread::sleep(interval);
        }
        let snap = engine.state().map_err(map_interact_error)?;
        let fp = fingerprint_snapshot(&snap);
        let mut changed = false;

        if map.app.is_none() && fp.app != "unknown" {
            map.app = Some(fp.app.clone());
        }

        if let Some(&idx) = screen_idx.get(&fp.key) {
            let existing = &mut map.screens[idx];
            for ctrl in &fp.controls {
                if existing.controls.len() >= APP_MAP_CONTROLS_MAX {
                    break;
                }
                if !existing.controls.contains(ctrl) {
                    existing.controls.push(ctrl.clone());
                    changed = true;
                }
            }
        } else if map.screens.len() < APP_MAP_SCREENS_MAX {
            screen_idx.insert(fp.key.clone(), map.screens.len());
            map.screens.push(fp.clone());
            changed = true;
        }

        if let Some(prev) = &prev_screen {
            if prev.key != fp.key
                && screen_idx.contains_key(&prev.key)
                && screen_idx.contains_key(&fp.key)
            {
                let action = infer_transition_action(prev, &fp);
                let dedup = (
                    prev.key.clone(),
                    action.verb.clone(),
                    action.kind.clone(),
                    action.value.clone(),
                    fp.key.clone(),
                );
                if let Some(&idx) = edge_idx.get(&dedup) {
                    map.edges[idx].count = map.edges[idx].count.saturating_add(1);
                    changed = true;
                } else if map.edges.len() < APP_MAP_EDGES_MAX {
                    edge_idx.insert(dedup, map.edges.len());
                    map.edges.push(AppMapEdge {
                        from: prev.key.clone(),
                        app: prev.app.clone(),
                        action,
                        to: fp.key.clone(),
                        count: 1,
                    });
                    changed = true;
                }
            }
        }

        prev_screen = Some(fp);

        if changed {
            if let Some(path) = flush_out {
                let mut to_write = map.clone();
                if sanitize_on_flush {
                    let _ = sanitize_app_map(&mut to_write, true);
                }
                write_json_atomic(path, &to_write)?;
            }
        }
    }

    Ok(map)
}

fn infer_transition_action(prev: &AppMapScreen, curr: &AppMapScreen) -> AppMapAction {
    let curr_title_norm = map_name(&curr.title);
    if !curr_title_norm.is_empty() {
        if let Some(matched) = prev
            .controls
            .iter()
            .find(|c| map_name(c) == curr_title_norm)
        {
            return AppMapAction {
                verb: "step".to_string(),
                kind: "label".to_string(),
                value: matched.clone(),
            };
        }
    }
    if !curr.app.eq_ignore_ascii_case(&prev.app) && !curr.app.trim().is_empty() {
        return AppMapAction {
            verb: "open_app".to_string(),
            kind: "res".to_string(),
            value: app_map_label(&curr.app),
        };
    }
    if !curr.title.trim().is_empty() {
        return AppMapAction {
            verb: "step".to_string(),
            kind: "label".to_string(),
            value: app_map_label(&curr.title),
        };
    }
    AppMapAction {
        verb: "step".to_string(),
        kind: "point".to_string(),
        value: String::new(),
    }
}

/// Loads an [`AppMap`] from a [`MapInput`] (either a regular JSON file or an inline JSON value).
///
/// # Errors
///
/// Returns [`CliError`] if the path is disallowed, unreadable, too large, or malformed JSON.
pub fn load_map_input(input: &MapInput) -> Result<AppMap, CliError> {
    match input {
        MapInput::Path {
            path,
            require_json_ext,
        } => load_map_from_path(Path::new(path), *require_json_ext),
        MapInput::Inline(val) => serde_json::from_value(val.clone()).map_err(|err| {
            CliError::bad_request(
                "invalid_map",
                format!(
                    "invalid inline app-map JSON: {}",
                    sanitize_serde_error(&err)
                ),
            )
        }),
    }
}

fn load_raw_json_input(input: &MapInput) -> Result<Value, CliError> {
    match input {
        MapInput::Path {
            path,
            require_json_ext,
        } => {
            let raw = read_safe_json_file(Path::new(path), *require_json_ext)?;
            serde_json::from_str(&raw).map_err(|err| {
                CliError::runtime(
                    "invalid_json",
                    format!(
                        "failed to parse JSON {path}: {}",
                        sanitize_serde_error(&err)
                    ),
                )
            })
        }
        MapInput::Inline(val) => Ok(val.clone()),
    }
}

/// Reads and deserializes an [`AppMap`] from `path`, refusing symlinks and non-regular files.
///
/// # Errors
///
/// Returns [`CliError`] on disallowed path, size limit violation, I/O error, or invalid JSON.
pub fn load_map_from_path(path: &Path, require_json_ext: bool) -> Result<AppMap, CliError> {
    let raw = read_safe_json_file(path, require_json_ext)?;
    serde_json::from_str(&raw).map_err(|err| {
        CliError::bad_request(
            "invalid_map",
            format!(
                "invalid app-map JSON in {}: {}",
                path.display(),
                sanitize_serde_error(&err)
            ),
        )
    })
}

/// Reads UTF-8 text from a regular, non-symlink file capped at [`MAX_MAP_FILE_BYTES`].
///
/// # Errors
///
/// Returns [`CliError`] on invalid extension, symlink, non-regular file, size cap, or I/O error.
pub fn read_safe_json_file(path: &Path, require_json_ext: bool) -> Result<String, CliError> {
    if require_json_ext {
        let is_json = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"));
        if !is_json {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!("path must end with .json: {}", path.display()),
            ));
        }
    }

    let meta = fs::symlink_metadata(path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to read {}: {err}", path.display()),
        )
    })?;
    if meta.file_type().is_symlink() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("refusing symbolic link: {}", path.display()),
        ));
    }
    if !meta.is_file() {
        return Err(CliError::bad_request(
            "unsafe_path",
            format!("path is not a regular file: {}", path.display()),
        ));
    }
    if meta.len() > MAX_MAP_FILE_BYTES {
        return Err(CliError::bad_request(
            "file_too_large",
            format!(
                "file exceeds {} byte limit: {}",
                MAX_MAP_FILE_BYTES,
                path.display()
            ),
        ));
    }

    fs::read_to_string(path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to read {}: {err}", path.display()),
        )
    })
}

/// Atomically writes `value` as pretty JSON to `path` via an owner-only (`0o600` on Unix)
/// sibling temp file + rename.
///
/// Refuses symlinks and non-regular destinations.
///
/// # Errors
///
/// Returns [`CliError`] on symlink violation, serialization error, or filesystem failure.
pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), CliError> {
    let mut encoded = serde_json::to_string_pretty(value).map_err(|err| {
        CliError::runtime(
            "serialize_error",
            format!("failed to serialize JSON: {err}"),
        )
    })?;
    encoded.push('\n');
    write_bytes_atomic(path, encoded.as_bytes(), 0o600)
}

/// Atomically writes `bytes` to `path` via a sibling `create_new` temp file + rename with
/// explicit Unix permissions (`unix_mode`, e.g. `0o600` or `0o700`).
///
/// Refuses symlinks and non-regular destinations as well as symlink parent directories.
///
/// # Errors
///
/// Returns [`CliError`] on symlink violation or filesystem failure.
pub(crate) fn write_bytes_atomic(
    path: &Path,
    bytes: &[u8],
    unix_mode: u32,
) -> Result<(), CliError> {
    check_safe_write_destination(path)?;

    let parent: PathBuf = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    if let Ok(meta) = fs::symlink_metadata(&parent) {
        if meta.file_type().is_symlink() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!(
                    "refusing to write inside symbolic link directory: {}",
                    parent.display()
                ),
            ));
        }
        if !meta.is_dir() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!("parent path is not a directory: {}", parent.display()),
            ));
        }
    } else {
        fs::create_dir_all(&parent).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to create directory {}: {err}", parent.display()),
            )
        })?;
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("phone-cli.tmp");
    let seq = ATOMIC_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp_path).map_err(|err| {
        CliError::runtime(
            "io_error",
            format!("failed to create temp file {}: {err}", tmp_path.display()),
        )
    })?;

    #[cfg(not(unix))]
    let _ = unix_mode;

    if let Err(err) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
        return Err(CliError::runtime(
            "io_error",
            format!("failed to write temp file {}: {err}", tmp_path.display()),
        ));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        if let Err(err) = file.set_permissions(fs::Permissions::from_mode(unix_mode)) {
            drop(file);
            let _ = fs::remove_file(&tmp_path);
            return Err(CliError::runtime(
                "io_error",
                format!(
                    "failed to set permissions on temp file {}: {err}",
                    tmp_path.display()
                ),
            ));
        }
    }
    drop(file);

    if let Err(err) = check_safe_write_destination(path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(CliError::runtime(
            "io_error",
            format!("failed to replace {}: {err}", path.display()),
        ));
    }
    Ok(())
}

pub(crate) fn check_safe_write_destination(path: &Path) -> Result<(), CliError> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!("refusing to overwrite symbolic link: {}", path.display()),
            ));
        }
        if !meta.is_file() {
            return Err(CliError::bad_request(
                "unsafe_path",
                format!("target path is not a regular file: {}", path.display()),
            ));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// PII & secret detection / redaction (pure Rust, zero external regex crates)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SensitiveKind {
    Secret,
    Email,
    CardNumber,
    Phone,
    Ssn,
}

impl SensitiveKind {
    const fn placeholder(self) -> &'static str {
        match self {
            Self::Secret => "[redacted-secret]",
            Self::Email => "[redacted-email]",
            Self::CardNumber => "[redacted-number]",
            Self::Phone => "[redacted-phone]",
            Self::Ssn => "[redacted-ssn]",
        }
    }

    const fn code(self) -> &'static str {
        match self {
            Self::Secret => "pii_secret",
            Self::Email => "pii_email",
            Self::CardNumber => "pii_number",
            Self::Phone => "pii_phone",
            Self::Ssn => "pii_ssn",
        }
    }

    const fn label(self) -> &'static str {
        match self {
            Self::Secret => "secret or token",
            Self::Email => "email address",
            Self::CardNumber => "13-19 digit card-like number",
            Self::Phone => "phone number",
            Self::Ssn => "social security number",
        }
    }
}

fn check_field_pii(text: &str, field_path: &str, errors: &mut Vec<ValidationIssue>) {
    let mut reported: Vec<SensitiveKind> = Vec::new();
    for (_, _, kind) in find_sensitive_spans(text) {
        if !reported.contains(&kind) {
            reported.push(kind);
            errors.push(ValidationIssue {
                code: kind.code().to_string(),
                path: field_path.to_string(),
                message: format!(
                    "detected potential {} (run `phone map sanitize`)",
                    kind.label()
                ),
            });
        }
    }
}

/// Redacts secrets, emails, 13-19 digit card-like numbers, and phone numbers from `input`.
///
/// Returns `(redacted_text, replacement_count)`.
#[must_use]
pub fn redact_pii_and_secrets(input: &str) -> (String, usize) {
    let spans = find_sensitive_spans(input);
    if spans.is_empty() {
        return (input.to_string(), 0);
    }
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let mut count = 0usize;
    for (start, end, kind) in spans {
        if start < cursor || end > input.len() {
            continue;
        }
        out.push_str(&input[cursor..start]);
        out.push_str(kind.placeholder());
        cursor = end;
        count += 1;
    }
    out.push_str(&input[cursor..]);
    (out, count)
}

/// Finds non-overlapping `(start_byte, end_byte, SensitiveKind)` spans in `text` in priority order:
/// secrets first, then emails, then 13-19 digit card runs, then phone numbers.
fn find_sensitive_spans(text: &str) -> Vec<(usize, usize, SensitiveKind)> {
    let mut spans: Vec<(usize, usize, SensitiveKind)> = Vec::new();
    let bytes = text.as_bytes();
    let len = bytes.len();

    let overlaps = |existing: &[(usize, usize, SensitiveKind)], s: usize, e: usize| -> bool {
        existing.iter().any(|&(es, ee, _)| s < ee && e > es)
    };

    // 1. Secrets: Bearer tokens, JWTs (`eyJ...`), and known API key prefixes.
    let mut i = 0usize;
    while i < len {
        if is_token_boundary_before(bytes, i) {
            if let Some(end) = match_bearer_token(text, i)
                .or_else(|| match_jwt(bytes, i))
                .or_else(|| match_prefixed_secret(bytes, i))
            {
                spans.push((i, end, SensitiveKind::Secret));
                i = end;
                continue;
            }
        }
        i += 1;
    }

    // 2. Email addresses (`local@domain.tld`).
    let mut at_pos = 0usize;
    while at_pos < len {
        if bytes[at_pos] == b'@' {
            if let Some((start, end)) = match_email_at(bytes, at_pos) {
                if !overlaps(&spans, start, end) {
                    spans.push((start, end, SensitiveKind::Email));
                    at_pos = end;
                    continue;
                }
            }
        }
        at_pos += 1;
    }

    // 3. 13-19 digit card-like runs (plain or space/hyphen separated).
    let mut pos = 0usize;
    while pos < len {
        if bytes[pos].is_ascii_digit() && is_digit_boundary_before(bytes, pos) {
            if let Some(end) = match_card_number(bytes, pos) {
                if !overlaps(&spans, pos, end) {
                    spans.push((pos, end, SensitiveKind::CardNumber));
                    pos = end;
                    continue;
                }
            }
        }
        pos += 1;
    }

    // 4. Phone numbers (`+CC ...`, `(555) 123-4567`, `555-123-4567`, `010-1234-5678`).
    let mut pos = 0usize;
    while pos < len {
        if (bytes[pos] == b'+' || bytes[pos] == b'(' || bytes[pos].is_ascii_digit())
            && is_phone_boundary_before(bytes, pos)
        {
            if let Some(end) = match_phone_number(bytes, pos) {
                if !overlaps(&spans, pos, end) {
                    spans.push((pos, end, SensitiveKind::Phone));
                    pos = end;
                    continue;
                }
            }
        }
        pos += 1;
    }

    // 5. US Social Security numbers (`DDD-DD-DDDD`).
    let mut pos = 0usize;
    while pos + 11 <= len {
        if bytes[pos].is_ascii_digit() && is_ssn_boundary_before(bytes, pos) {
            if let Some(end) = match_ssn(bytes, pos) {
                if !overlaps(&spans, pos, end) {
                    spans.push((pos, end, SensitiveKind::Ssn));
                    pos = end;
                    continue;
                }
            }
        }
        pos += 1;
    }

    spans.sort_by_key(|&(start, _, _)| start);
    spans
}

fn is_ssn_boundary_before(bytes: &[u8], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = bytes[idx - 1];
    !(prev.is_ascii_alphanumeric() || matches!(prev, b'_' | b'.' | b'-'))
}

fn is_ssn_boundary_after(bytes: &[u8], idx: usize) -> bool {
    if idx >= bytes.len() {
        return true;
    }
    let next = bytes[idx];
    !(next.is_ascii_alphanumeric() || matches!(next, b'_' | b'.' | b'-'))
}

fn match_ssn(bytes: &[u8], start: usize) -> Option<usize> {
    let slice = bytes.get(start..start + 11)?;
    let valid = slice[0].is_ascii_digit()
        && slice[1].is_ascii_digit()
        && slice[2].is_ascii_digit()
        && slice[3] == b'-'
        && slice[4].is_ascii_digit()
        && slice[5].is_ascii_digit()
        && slice[6] == b'-'
        && slice[7].is_ascii_digit()
        && slice[8].is_ascii_digit()
        && slice[9].is_ascii_digit()
        && slice[10].is_ascii_digit();
    if valid && is_ssn_boundary_after(bytes, start + 11) {
        Some(start + 11)
    } else {
        None
    }
}

fn is_token_boundary_before(bytes: &[u8], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = bytes[idx - 1];
    !(prev.is_ascii_alphanumeric() || prev == b'_')
}

fn is_digit_boundary_before(bytes: &[u8], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = bytes[idx - 1];
    !(prev.is_ascii_alphanumeric() || prev == b'_' || prev == b'.')
}

fn is_digit_boundary_after(bytes: &[u8], idx: usize) -> bool {
    if idx >= bytes.len() {
        return true;
    }
    let next = bytes[idx];
    !(next.is_ascii_alphanumeric() || next == b'_' || next == b'.')
}

fn is_phone_boundary_before(bytes: &[u8], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = bytes[idx - 1];
    !(prev.is_ascii_alphanumeric() || prev == b'_' || prev == b'.' || prev == b'/')
}

fn match_bearer_token(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if !bytes
        .get(start..start + 7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"bearer "))
    {
        return None;
    }
    let mut cur = start + 7;
    while cur < bytes.len() && bytes[cur] == b' ' {
        cur += 1;
    }
    let tok_start = cur;
    while cur < bytes.len() && is_secret_token_char(bytes[cur]) {
        cur += 1;
    }
    if cur - tok_start >= 12 {
        Some(cur)
    } else {
        None
    }
}

fn match_jwt(bytes: &[u8], start: usize) -> Option<usize> {
    if !bytes[start..].starts_with(b"eyJ") {
        return None;
    }
    let mut cur = start + 3;
    while cur < bytes.len() && is_b64url_byte(bytes[cur]) {
        cur += 1;
    }
    if cur - start < 8 || cur >= bytes.len() || bytes[cur] != b'.' {
        return None;
    }
    cur += 1;
    let seg2_start = cur;
    while cur < bytes.len() && is_b64url_byte(bytes[cur]) {
        cur += 1;
    }
    if cur - seg2_start < 8 {
        return None;
    }
    if cur < bytes.len() && bytes[cur] == b'.' {
        cur += 1;
        let seg3_start = cur;
        while cur < bytes.len() && is_b64url_byte(bytes[cur]) {
            cur += 1;
        }
        if cur - seg3_start >= 4 {
            return Some(cur);
        }
    }
    if bytes[seg2_start..].starts_with(b"eyJ") {
        Some(cur)
    } else {
        None
    }
}

fn match_prefixed_secret(bytes: &[u8], start: usize) -> Option<usize> {
    const PREFIXES: &[(&[u8], usize)] = &[
        (b"sk-", 8),
        (b"ghp_", 8),
        (b"gho_", 8),
        (b"ghu_", 8),
        (b"ghs_", 8),
        (b"ghr_", 8),
        (b"xoxb-", 8),
        (b"xoxp-", 8),
        (b"xoxa-", 8),
        (b"xoxr-", 8),
        (b"AIza", 12),
        (b"lusor_", 8),
    ];
    let rest = &bytes[start..];
    for &(prefix, min_tail) in PREFIXES {
        if rest.starts_with(prefix) {
            let mut cur = start + prefix.len();
            while cur < bytes.len() && is_api_key_char(bytes[cur]) {
                cur += 1;
            }
            if cur - (start + prefix.len()) >= min_tail {
                return Some(cur);
            }
        }
    }
    None
}

fn is_b64url_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'=')
}

fn is_api_key_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')
}

fn is_secret_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+' | b'/' | b'=' | b'~')
}

fn match_email_at(bytes: &[u8], at: usize) -> Option<(usize, usize)> {
    let mut start = at;
    while start > 0 && is_email_local_byte(bytes[start - 1]) {
        start -= 1;
    }
    while start < at && bytes[start] == b'.' {
        start += 1;
    }
    if start == at || !bytes[start..at].iter().any(u8::is_ascii_alphanumeric) {
        return None;
    }

    let mut end = at + 1;
    while end < bytes.len() && is_email_domain_byte(bytes[end]) {
        end += 1;
    }
    while end > at + 1 && matches!(bytes[end - 1], b'.' | b'-') {
        end -= 1;
    }
    let mut domain = &bytes[at + 1..end];
    if let Some(last_dot) = domain.iter().rposition(|&b| b == b'.') {
        let tld = &domain[last_dot + 1..];
        if let Some(hyphen_pos) = tld.iter().position(|&b| b == b'-') {
            if hyphen_pos >= 2 && tld[..hyphen_pos].iter().all(u8::is_ascii_alphabetic) {
                end = at + 1 + last_dot + 1 + hyphen_pos;
                domain = &bytes[at + 1..end];
            }
        }
    }
    if domain.len() < 4 || !domain.contains(&b'.') {
        return None;
    }
    let mut labels = domain.split(|&b| b == b'.');
    let mut count = 0usize;
    let mut last_label: &[u8] = &[];
    for lbl in &mut labels {
        if lbl.is_empty() || lbl.starts_with(b"-") || lbl.ends_with(b"-") {
            return None;
        }
        count += 1;
        last_label = lbl;
    }
    if count < 2 || last_label.len() < 2 || !last_label.iter().all(u8::is_ascii_alphabetic) {
        return None;
    }
    Some((start, end))
}

fn is_email_local_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'%' | b'+' | b'-')
}

fn is_email_domain_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')
}

fn match_card_number(bytes: &[u8], start: usize) -> Option<usize> {
    let mut cur = start;
    let mut digits = 0usize;
    let mut last_was_sep = false;

    while cur < bytes.len() {
        let b = bytes[cur];
        if b.is_ascii_digit() {
            digits += 1;
            last_was_sep = false;
            cur += 1;
        } else if matches!(b, b' ' | b'-') && !last_was_sep {
            if cur + 1 < bytes.len() && bytes[cur + 1].is_ascii_digit() {
                last_was_sep = true;
                cur += 1;
            } else {
                break;
            }
        } else {
            break;
        }
    }

    if (13..=19).contains(&digits) && is_digit_boundary_after(bytes, cur) {
        Some(cur)
    } else {
        None
    }
}

fn match_phone_number(bytes: &[u8], start: usize) -> Option<usize> {
    let has_plus = bytes[start] == b'+';
    let mut cur = start;
    let mut digits = 0usize;
    let mut separators = 0usize;
    let mut group_lens: Vec<usize> = Vec::new();
    let mut cur_group = 0usize;
    let mut open_parens = 0usize;

    if has_plus {
        cur += 1;
        if cur >= bytes.len() || !bytes[cur].is_ascii_digit() {
            return None;
        }
    }

    while cur < bytes.len() {
        let b = bytes[cur];
        if b.is_ascii_digit() {
            digits += 1;
            cur_group += 1;
            cur += 1;
        } else if b == b'(' && open_parens == 0 && cur_group == 0 {
            open_parens += 1;
            separators += 1;
            cur += 1;
        } else if b == b')' && open_parens == 1 && (2..=4).contains(&cur_group) {
            open_parens = 0;
            group_lens.push(cur_group);
            cur_group = 0;
            separators += 1;
            cur += 1;
        } else if matches!(b, b' ' | b'-' | b'.') {
            let next = bytes.get(cur + 1).copied();
            if next.is_some_and(|n| n.is_ascii_digit() || (n == b'(' && open_parens == 0)) {
                if cur_group > 0 {
                    group_lens.push(cur_group);
                    cur_group = 0;
                }
                separators += 1;
                cur += 1;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    if cur_group > 0 {
        group_lens.push(cur_group);
    }

    if open_parens != 0 || !is_digit_boundary_after(bytes, cur) {
        return None;
    }

    // International `+` numbers: 10..=15 digits (with or without separators).
    if has_plus {
        if (10..=15).contains(&digits) {
            return Some(cur);
        }
        return None;
    }

    // Domestic separated phone numbers (e.g. `555-123-4567`, `(555) 123-4567`, `010-1234-5678`):
    // require at least 2 separators and 10..=12 digits with realistic 3-4 digit tail group so
    // dates (`2026-12-26`) and versions (`15.0.1`) never trigger false positives.
    if separators >= 2
        && (10..=12).contains(&digits)
        && group_lens.len() >= 3
        && group_lens
            .last()
            .is_some_and(|&last| (3..=4).contains(&last))
    {
        return Some(cur);
    }

    None
}
