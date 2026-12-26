//! Zero-LLM-key local BFS app walker (`phone walk`) with safety denylist and atomic checkpoints.
//!
//! Explores safe labeled interactive controls over real Android and iOS UI trees using
//! [`InteractEngine`], records a canonical [`AppMap`], and supports `--checkpoint` / `--resume`,
//! `--sanitize`, and read-only `--dry-run`.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::fmt::Write as _;
use std::fs;
use std::hash::BuildHasher;
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::Duration;

use lusor_drivers::interact::{
    InteractBackend, InteractElement, InteractEngine, SnapshotScreen, Target,
};
use lusor_format::Platform;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::backend::{map_interact_error, resolve_app_target, with_local_engine};
use crate::cli::{GlobalOptions, OutputFormat, WalkSpec};
use crate::map::{
    effective_control_label, fingerprint_snapshot, format_map_compact, format_map_markdown,
    frame_contains, is_scroll_or_page_container, map_name, own_element_label, read_safe_json_file,
    sanitize_app_map, write_json_atomic, AppMap, AppMapAction, AppMapEdge, AppMapScreen,
    SanitizeStats, APP_MAP_CONTROLS_MAX, APP_MAP_EDGES_MAX, APP_MAP_SCHEMA_VERSION,
    APP_MAP_SCREENS_MAX,
};
use crate::output::{
    is_snapshot_element_interactive, parse_formatted_interactivity, short_role, CliError,
    CommandOutput,
};

/// Default maximum tap steps for `phone walk`.
pub const DEFAULT_WALK_MAX_STEPS: usize = 20;
/// Default maximum BFS depth for `phone walk`.
pub const DEFAULT_WALK_MAX_DEPTH: usize = 3;
/// Checkpoint file format version.
pub const WALK_CHECKPOINT_VERSION: u32 = 1;

const DEFAULT_SETTLE_DELAY: Duration = Duration::from_millis(350);

/// Normalized destructive, auth, payment, communication, and back control denylist.
pub const WALK_DENYLIST: &[&str] = &[
    "delete",
    "remove",
    "erase",
    "reset",
    "wipe",
    "factory",
    "sign out",
    "log out",
    "logout",
    "uninstall",
    "purchase",
    "buy",
    "pay",
    "checkout",
    "subscribe",
    "order",
    "send",
    "post",
    "publish",
    "call",
    "dial",
    "password",
    "passcode",
    "pin",
    "biometric",
    "face id",
    "touch id",
    "navigate up",
    "back",
];

/// One already-explored `(screen_key, label)` action persisted in a [`WalkCheckpoint`].
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct VisitedAction {
    /// Fingerprint key of the screen on which the action was executed.
    pub screen_key: String,
    /// Normalized label of the tapped control.
    pub label: String,
}

/// One verified step along a BFS replay route from the walk root screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalkRouteStep {
    /// Expected source screen fingerprint key before executing this step.
    pub from_key: String,
    /// Expected source screen app identifier before executing this step.
    pub from_app: String,
    /// Expected source screen title before executing this step.
    pub from_title: String,
    /// Control label to tap on the expected source screen.
    pub label: String,
}

/// Atomic resume checkpoint written after each walk step when `--checkpoint` is provided.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalkCheckpoint {
    /// Checkpoint format version (`1`).
    #[serde(default)]
    pub version: u32,
    /// Target platform (`"android"` or `"ios"`).
    #[serde(default)]
    pub platform: String,
    /// Optional primary app identifier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// Root screen key where the walk began.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_screen_key: Option<String>,
    /// Discovered screens so far.
    #[serde(default)]
    pub screens: Vec<AppMapScreen>,
    /// Discovered edges so far.
    #[serde(default)]
    pub edges: Vec<AppMapEdge>,
    /// Already-visited `(screen_key, label)` actions never re-tapped on resume.
    #[serde(default)]
    pub visited_actions: Vec<VisitedAction>,
    /// Shortest known BFS depth for each discovered screen key.
    #[serde(default)]
    pub screen_depths: BTreeMap<String, usize>,
    /// Persisted BFS replay routes from root screen with source-screen identity per step.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub routes_from_root: BTreeMap<String, Vec<WalkRouteStep>>,
    /// Cumulative tap steps executed across runs.
    #[serde(default)]
    pub steps_taken: usize,
}

/// Safe interactive candidate control discovered on a snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkCandidate {
    /// Snapshot ref token (`e0`, `e1`, ...).
    pub r#ref: String,
    /// Display label recorded on edges.
    pub label: String,
    /// Normalized label used for deduplication and visited tracking.
    pub normalized_label: String,
    /// Short widget role (`button`, `text`, `cell`, ...).
    pub role: &'static str,
}

/// Control skipped during candidate inspection (surfaced in `--dry-run`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedControl {
    /// Snapshot ref token (`e0`, `e1`, ...).
    pub r#ref: String,
    /// Display label.
    pub label: String,
    /// Short widget role.
    pub role: &'static str,
    /// Why this control was skipped (`denylist:<term>`, `role:<role>`, `disabled`, `already_visited`, ...).
    pub reason: String,
}

/// Execution configuration for [`execute_walk`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalkRunConfig {
    /// Optional app alias or package/bundle ID to launch before walking.
    pub app: Option<String>,
    /// Maximum tap steps to execute in this invocation.
    pub max_steps: usize,
    /// Maximum BFS depth from the starting screen.
    pub max_depth: usize,
    /// Optional path to write the final `app-map.json`.
    pub out_path: Option<PathBuf>,
    /// Optional path to persist atomic checkpoints after each step.
    pub checkpoint_path: Option<PathBuf>,
    /// Optional path to load a prior checkpoint before continuing.
    pub resume_path: Option<PathBuf>,
    /// Run `sanitize_app_map` before saving/returning the final map.
    pub sanitize: bool,
    /// Snapshot the current screen and print candidates + skipped controls without tapping.
    pub dry_run: bool,
    /// Delay after taps or navigation to let UI transitions settle.
    pub settle_delay: Duration,
}

impl WalkRunConfig {
    /// Builds a [`WalkRunConfig`] from parsed CLI flags with the default device settle delay.
    #[must_use]
    pub fn from_spec(spec: &WalkSpec) -> Self {
        Self {
            app: spec.app.clone(),
            max_steps: spec.max_steps,
            max_depth: spec.max_depth,
            out_path: spec.out_path.as_deref().map(PathBuf::from),
            checkpoint_path: spec.checkpoint_path.as_deref().map(PathBuf::from),
            resume_path: spec.resume_path.as_deref().map(PathBuf::from),
            sanitize: spec.sanitize,
            dry_run: spec.dry_run,
            settle_delay: DEFAULT_SETTLE_DELAY,
        }
    }
}

/// Outcome returned by [`execute_walk`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalkOutcome {
    /// Final (optionally sanitized) [`AppMap`].
    pub map: AppMap,
    /// Cumulative steps taken (including resumed steps).
    pub steps_taken: usize,
    /// Steps executed during this invocation.
    pub steps_this_run: usize,
    /// Dry-run candidates (populated when `dry_run == true`).
    pub candidates: Vec<WalkCandidate>,
    /// Dry-run skipped controls (populated when `dry_run == true`).
    pub skipped: Vec<SkippedControl>,
    /// Optional sanitization statistics when `--sanitize` was enabled.
    pub sanitize_stats: Option<SanitizeStats>,
}

/// Returns the matching denylist term if `label` contains any blocked word or phrase.
#[must_use]
pub fn match_denylist_term(label: &str) -> Option<&'static str> {
    let normalized = map_name(label);
    if normalized.is_empty() {
        return None;
    }
    let words: Vec<String> = normalized
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(ToString::to_string)
        .collect();
    if words.is_empty() {
        return None;
    }

    for &term in WALK_DENYLIST {
        let term_words: Vec<&str> = term.split_whitespace().collect();
        if term_words.is_empty() || term_words.len() > words.len() {
            continue;
        }
        for window in words.windows(term_words.len()) {
            if window
                .iter()
                .zip(term_words.iter())
                .all(|(w, tw)| w.as_str() == *tw)
            {
                return Some(term);
            }
        }
    }
    None
}

/// Inspects a [`SnapshotScreen`] and splits interactive labeled controls into safe
/// [`WalkCandidate`] items and [`SkippedControl`] items.
#[must_use]
pub fn inspect_walk_candidates<S: BuildHasher>(
    screen: &SnapshotScreen,
    screen_key: &str,
    visited: &HashSet<VisitedAction, S>,
) -> (Vec<WalkCandidate>, Vec<SkippedControl>) {
    let native_flags = parse_formatted_interactivity(screen);
    let mut candidates: Vec<WalkCandidate> = Vec::new();
    let mut skipped: Vec<SkippedControl> = Vec::new();
    let mut seen_labels: HashSet<String> = HashSet::new();

    for (idx, el) in screen.elements.iter().enumerate() {
        if !is_snapshot_element_interactive(el, idx, native_flags.as_deref()) {
            continue;
        }
        if is_scroll_or_page_container(el, screen) {
            continue;
        }
        let Some(label) = effective_control_label(screen, idx) else {
            continue;
        };
        let norm = map_name(&label);
        if norm.is_empty() || !seen_labels.insert(norm.clone()) {
            continue;
        }

        let ref_tok = el.r#ref.clone().unwrap_or_else(|| format!("e{idx}"));
        let role = short_role(&el.class);

        if let Some(term) = check_element_denylist(el, &label) {
            skipped.push(SkippedControl {
                r#ref: ref_tok,
                label,
                role,
                reason: format!("denylist:{term}"),
            });
            continue;
        }

        if el.disabled == Some(true) {
            skipped.push(SkippedControl {
                r#ref: ref_tok,
                label,
                role,
                reason: "disabled".to_string(),
            });
            continue;
        }

        if el.frame_center(screen.size).is_none() {
            skipped.push(SkippedControl {
                r#ref: ref_tok,
                label,
                role,
                reason: "offscreen".to_string(),
            });
            continue;
        }

        if let Some(skip_reason) = check_mutating_control_role(screen, idx, el, role) {
            skipped.push(SkippedControl {
                r#ref: ref_tok,
                label,
                role,
                reason: skip_reason,
            });
            continue;
        }

        let action_key = VisitedAction {
            screen_key: screen_key.to_string(),
            label: norm.clone(),
        };
        if visited.contains(&action_key) {
            skipped.push(SkippedControl {
                r#ref: ref_tok,
                label,
                role,
                reason: "already_visited".to_string(),
            });
            continue;
        }

        candidates.push(WalkCandidate {
            r#ref: ref_tok,
            label,
            normalized_label: norm,
            role,
        });
    }

    (candidates, skipped)
}

fn check_mutating_control_role(
    screen: &SnapshotScreen,
    idx: usize,
    el: &InteractElement,
    role: &'static str,
) -> Option<String> {
    if el.is_slider()
        || matches!(
            role,
            "password" | "switch" | "checkbox" | "radio" | "slider" | "picker" | "input"
        )
    {
        return Some(format!("role:{role}"));
    }
    if own_element_label(el).is_none() {
        for child in &screen.elements[idx + 1..] {
            if !frame_contains(el.frame, child.frame) {
                break;
            }
            let child_role = short_role(&child.class);
            if child.is_slider()
                || matches!(
                    child_role,
                    "password" | "switch" | "checkbox" | "radio" | "slider" | "picker"
                )
            {
                return Some(format!("contains:{child_role}"));
            }
        }
    }
    None
}

fn check_element_denylist(el: &InteractElement, label: &str) -> Option<&'static str> {
    if let Some(term) = match_denylist_term(label) {
        return Some(term);
    }
    if let Some(desc) = el.desc.as_deref() {
        if let Some(term) = match_denylist_term(desc) {
            return Some(term);
        }
    }
    if let Some(text) = el.text.as_deref() {
        if let Some(term) = match_denylist_term(text) {
            return Some(term);
        }
    }
    None
}

/// Loads a [`WalkCheckpoint`] from disk, refusing symlinks, non-regular files, unsupported
/// checkpoint versions, and invalid platforms.
///
/// # Errors
///
/// Returns [`CliError`] on disallowed path, read failure, malformed JSON, or unsupported version/platform.
pub fn load_walk_checkpoint(path: &Path) -> Result<WalkCheckpoint, CliError> {
    let raw = read_safe_json_file(path, false)?;
    let cp: WalkCheckpoint = serde_json::from_str(&raw).map_err(|err| {
        CliError::bad_request(
            "invalid_checkpoint",
            format!("invalid walk checkpoint in {}: {err}", path.display()),
        )
    })?;
    if cp.version != WALK_CHECKPOINT_VERSION {
        return Err(CliError::bad_request(
            "unsupported_checkpoint_version",
            format!(
                "unsupported walk checkpoint version {} in {} (expected {})",
                cp.version,
                path.display(),
                WALK_CHECKPOINT_VERSION
            ),
        ));
    }
    let plat = cp.platform.trim().to_ascii_lowercase();
    if !matches!(plat.as_str(), "android" | "ios") {
        return Err(CliError::bad_request(
            "invalid_checkpoint",
            format!(
                "invalid walk checkpoint platform \"{}\" in {} (expected \"android\" or \"ios\")",
                cp.platform,
                path.display()
            ),
        ));
    }
    Ok(cp)
}

pub(crate) fn validate_walk_output_paths(
    out_path: Option<&Path>,
    checkpoint_path: Option<&Path>,
    resume_path: Option<&Path>,
) -> Result<(), CliError> {
    let Some(out) = out_path else {
        return Ok(());
    };
    let norm_out = normalize_path_for_comparison(out);
    if let Some(cp) = checkpoint_path {
        if norm_out == normalize_path_for_comparison(cp) {
            return Err(CliError::bad_request(
                "overlapping_paths",
                "--out must not resolve to the same path as --checkpoint",
            ));
        }
    }
    if let Some(res) = resume_path {
        if norm_out == normalize_path_for_comparison(res) {
            return Err(CliError::bad_request(
                "overlapping_paths",
                "--out must not resolve to the same path as --resume",
            ));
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

/// Executes `phone walk` against a local device.
///
/// # Errors
///
/// Returns [`CliError`] if `--cloud` is passed or if device/filesystem operations fail.
pub fn run_walk(global: &GlobalOptions, spec: &WalkSpec) -> Result<CommandOutput, CliError> {
    if global.cloud {
        return Err(CliError::bad_request(
            "unsupported",
            "`phone walk` runs locally against a connected iPhone or Android device (omit --cloud)",
        ));
    }

    let config = WalkRunConfig::from_spec(spec);
    validate_walk_output_paths(
        config.out_path.as_deref(),
        config.checkpoint_path.as_deref(),
        config.resume_path.as_deref(),
    )?;
    with_local_engine(global, |engine, _| {
        let outcome = execute_walk(engine, &config)?;
        Ok(format_walk_output(
            &outcome,
            &config,
            global.output_format(),
        ))
    })
}

/// Runs the zero-LLM-key BFS walker on `engine` using `config`.
///
/// # Errors
///
/// Returns [`CliError`] on overlapping paths, checkpoint load/validation/save failure, output write
/// failure, or driver read failure.
#[allow(clippy::too_many_lines)]
pub fn execute_walk<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    config: &WalkRunConfig,
) -> Result<WalkOutcome, CliError> {
    validate_walk_output_paths(
        config.out_path.as_deref(),
        config.checkpoint_path.as_deref(),
        config.resume_path.as_deref(),
    )?;

    let platform = engine.platform();
    let platform_str = match platform {
        Platform::Android => "android",
        Platform::Ios => "ios",
    };

    let mut state = WalkState::new(platform_str);
    if let Some(resume_path) = &config.resume_path {
        let cp = load_walk_checkpoint(resume_path)?;
        if !cp.platform.trim().eq_ignore_ascii_case(platform_str) {
            return Err(CliError::bad_request(
                "checkpoint_platform_mismatch",
                format!(
                    "walk checkpoint platform \"{}\" does not match connected device platform \"{platform_str}\"",
                    cp.platform
                ),
            ));
        }
        state.restore_checkpoint(cp);
    }

    if config.dry_run {
        let snap = engine.state().map_err(map_interact_error)?;
        let fp = fingerprint_snapshot(&snap);
        state.record_screen(&fp);
        let (candidates, skipped) = inspect_walk_candidates(&snap, &fp.key, &state.visited_set);
        let mut map = state.to_app_map();
        let sanitize_stats = if config.sanitize {
            Some(sanitize_app_map(&mut map, true))
        } else {
            None
        };
        return Ok(WalkOutcome {
            map,
            steps_taken: state.steps_taken,
            steps_this_run: 0,
            candidates,
            skipped,
            sanitize_stats,
        });
    }

    let resolved_launch_app = config
        .app
        .as_deref()
        .map(|raw| resolve_app_target(raw, platform));
    if let Some(app_id) = resolved_launch_app.as_deref() {
        engine.open_app(app_id, None).map_err(map_interact_error)?;
        sleep_if_nonzero(config.settle_delay);
    }

    let mut current_snap = engine.state().map_err(map_interact_error)?;
    let mut current_fp = fingerprint_snapshot(&current_snap);
    state.record_screen(&current_fp);

    let target_app = resolved_launch_app
        .clone()
        .or_else(|| state.app.clone())
        .or_else(|| (current_fp.app != "unknown").then(|| current_fp.app.clone()));
    if state.app.is_none() {
        state.app.clone_from(&target_app);
    }
    if state.root_screen_key.is_none() {
        state.root_screen_key = Some(current_fp.key.clone());
    }
    state
        .screen_depths
        .entry(current_fp.key.clone())
        .or_insert(0);
    state
        .route_from_root
        .entry(current_fp.key.clone())
        .or_default();

    // Seed BFS frontier from known screens (ordered by depth) plus the current screen.
    let mut frontier: VecDeque<String> = VecDeque::new();
    let mut enqueued: HashSet<String> = HashSet::new();
    let mut seeded: Vec<(usize, String)> = state
        .screen_depths
        .iter()
        .filter(|(_, &d)| d < config.max_depth)
        .map(|(k, &d)| (d, k.clone()))
        .collect();
    seeded.sort();
    for (_, key) in seeded {
        if enqueued.insert(key.clone()) {
            frontier.push_back(key);
        }
    }
    if enqueued.insert(current_fp.key.clone()) {
        frontier.push_front(current_fp.key.clone());
    }

    let mut steps_this_run = 0usize;
    let mut unreachable: HashSet<String> = HashSet::new();

    while steps_this_run < config.max_steps {
        let Some(focus_key) = pick_next_frontier_key(
            &mut frontier,
            &current_fp.key,
            &state,
            &unreachable,
            config.max_depth,
        ) else {
            break;
        };
        let focus_depth = state.screen_depths.get(&focus_key).copied().unwrap_or(0);
        if focus_depth >= config.max_depth {
            continue;
        }

        // Navigate back to `focus_key` if the device is on another screen.
        if current_fp.key != focus_key {
            let reached = navigate_to_screen(
                engine,
                &focus_key,
                &state,
                target_app.as_deref(),
                config.settle_delay,
                &mut current_snap,
                &mut current_fp,
            )?;
            state.record_screen(&current_fp);
            if !reached {
                unreachable.insert(focus_key);
                continue;
            }
        }

        let (candidates, _) =
            inspect_walk_candidates(&current_snap, &focus_key, &state.visited_set);
        let Some(cand) = candidates.into_iter().next() else {
            continue;
        };

        // Keep `focus_key` in the frontier so remaining controls on it are explored next.
        if enqueued.insert(focus_key.clone()) || !frontier.iter().any(|k| k == &focus_key) {
            frontier.push_front(focus_key.clone());
        }

        let visited_entry = VisitedAction {
            screen_key: focus_key.clone(),
            label: cand.normalized_label.clone(),
        };
        state.mark_visited(visited_entry);

        let tap_target = Target::Ref {
            r#ref: cand.r#ref.clone(),
            seq: Some(current_snap.seq),
        };
        if engine.tap(&tap_target).is_err() {
            // Refresh after a stale or missing element and persist checkpoint before continuing.
            current_snap = engine.state().map_err(map_interact_error)?;
            current_fp = fingerprint_snapshot(&current_snap);
            state.record_screen(&current_fp);
            if let Some(cp_path) = &config.checkpoint_path {
                write_json_atomic(cp_path, &state.to_checkpoint())?;
            }
            continue;
        }

        steps_this_run += 1;
        state.steps_taken += 1;
        sleep_if_nonzero(config.settle_delay);

        let after_snap = engine.state().map_err(map_interact_error)?;
        let after_fp = fingerprint_snapshot(&after_snap);
        state.record_screen(&after_fp);

        if after_fp.key != focus_key {
            state.record_edge(
                &focus_key,
                &current_fp.app,
                AppMapAction {
                    verb: "tap".to_string(),
                    kind: "label".to_string(),
                    value: cand.label.clone(),
                },
                &after_fp.key,
            );

            let same_app = target_app
                .as_deref()
                .is_none_or(|a| after_fp.app.eq_ignore_ascii_case(a));
            if same_app {
                let next_depth = focus_depth + 1;
                let improved = state
                    .screen_depths
                    .get(&after_fp.key)
                    .is_none_or(|&prev_d| next_depth < prev_d);
                if improved {
                    state.screen_depths.insert(after_fp.key.clone(), next_depth);
                    let mut route = state
                        .route_from_root
                        .get(&focus_key)
                        .cloned()
                        .unwrap_or_default();
                    route.push(WalkRouteStep {
                        from_key: current_fp.key.clone(),
                        from_app: current_fp.app.clone(),
                        from_title: current_fp.title.clone(),
                        label: cand.label.clone(),
                    });
                    state.route_from_root.insert(after_fp.key.clone(), route);
                }
                if next_depth < config.max_depth && enqueued.insert(after_fp.key.clone()) {
                    frontier.push_back(after_fp.key.clone());
                }
            }
        }

        current_snap = after_snap;
        current_fp = after_fp;

        if let Some(cp_path) = &config.checkpoint_path {
            write_json_atomic(cp_path, &state.to_checkpoint())?;
        }

        // If we moved away from `focus_key` and still have budget, step back once to finish sibling
        // controls at `focus_depth` before descending deeper.
        if steps_this_run < config.max_steps
            && current_fp.key != focus_key
            && step_back_once(engine, &current_snap, target_app.as_deref()).is_ok()
        {
            sleep_if_nonzero(config.settle_delay);
            if let Ok(back_snap) = engine.state() {
                current_fp = fingerprint_snapshot(&back_snap);
                current_snap = back_snap;
                state.record_screen(&current_fp);
            }
        }
    }

    let mut map = state.to_app_map();
    let sanitize_stats = if config.sanitize {
        Some(sanitize_app_map(&mut map, true))
    } else {
        None
    };

    if let Some(out_path) = &config.out_path {
        write_json_atomic(out_path, &map)?;
    }

    Ok(WalkOutcome {
        map,
        steps_taken: state.steps_taken,
        steps_this_run,
        candidates: Vec::new(),
        skipped: Vec::new(),
        sanitize_stats,
    })
}

fn pick_next_frontier_key(
    frontier: &mut VecDeque<String>,
    current_key: &str,
    state: &WalkState,
    unreachable: &HashSet<String>,
    max_depth: usize,
) -> Option<String> {
    // Prefer the current screen if it is already queued at an eligible depth.
    if !unreachable.contains(current_key)
        && state
            .screen_depths
            .get(current_key)
            .is_some_and(|&d| d < max_depth)
    {
        if let Some(pos) = frontier.iter().position(|k| k == current_key) {
            return frontier.remove(pos);
        }
    }

    while let Some(key) = frontier.pop_front() {
        if unreachable.contains(&key) {
            continue;
        }
        if state
            .screen_depths
            .get(&key)
            .is_some_and(|&d| d < max_depth)
        {
            return Some(key);
        }
    }
    None
}

fn navigate_to_screen<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    target_key: &str,
    state: &WalkState,
    target_app: Option<&str>,
    settle_delay: Duration,
    current_snap: &mut SnapshotScreen,
    current_fp: &mut AppMapScreen,
) -> Result<bool, CliError> {
    if current_fp.key == target_key {
        return Ok(true);
    }

    // Attempt 1: press Back up to twice to return to an ancestor screen.
    for _ in 0..2 {
        if step_back_once(engine, current_snap, target_app).is_err() {
            break;
        }
        sleep_if_nonzero(settle_delay);
        *current_snap = engine.state().map_err(map_interact_error)?;
        *current_fp = fingerprint_snapshot(current_snap);
        if current_fp.key == target_key {
            return Ok(true);
        }
    }

    // Attempt 2: reopen the app (if known) and replay the known BFS route from root.
    let Some(route) = state.route_from_root.get(target_key) else {
        return Ok(false);
    };
    if let Some(app_id) = target_app {
        if engine.open_app(app_id, None).is_ok() {
            sleep_if_nonzero(settle_delay);
            *current_snap = engine.state().map_err(map_interact_error)?;
            *current_fp = fingerprint_snapshot(current_snap);
            if current_fp.key == target_key {
                return Ok(true);
            }
        }
    }

    for step in route {
        if !matches_expected_replay_screen(current_fp, step, target_app) {
            return Ok(false);
        }
        let Some(ref_tok) = find_safe_replay_target(current_snap, &step.label) else {
            return Ok(false);
        };
        let tap = Target::Ref {
            r#ref: ref_tok,
            seq: Some(current_snap.seq),
        };
        if engine.tap(&tap).is_err() {
            return Ok(false);
        }
        sleep_if_nonzero(settle_delay);
        *current_snap = engine.state().map_err(map_interact_error)?;
        *current_fp = fingerprint_snapshot(current_snap);
        if current_fp.key == target_key {
            return Ok(true);
        }
    }

    Ok(current_fp.key == target_key)
}

fn matches_expected_replay_screen(
    current: &AppMapScreen,
    step: &WalkRouteStep,
    target_app: Option<&str>,
) -> bool {
    let curr_app = current.app.trim();
    let step_app = step.from_app.trim();
    if curr_app.is_empty() || step_app.is_empty() || !curr_app.eq_ignore_ascii_case(step_app) {
        return false;
    }
    if let Some(expected_app) = target_app {
        if !curr_app.eq_ignore_ascii_case(expected_app.trim()) {
            return false;
        }
    }
    if !step.from_key.trim().is_empty() && current.key == step.from_key {
        return true;
    }
    let want_title = map_name(&step.from_title);
    let curr_title = map_name(&current.title);
    !want_title.is_empty() && curr_title == want_title
}

fn find_safe_replay_target(screen: &SnapshotScreen, step_label: &str) -> Option<String> {
    let want = map_name(step_label);
    if want.is_empty() || match_denylist_term(step_label).is_some() {
        return None;
    }
    let native_flags = parse_formatted_interactivity(screen);
    for (idx, el) in screen.elements.iter().enumerate() {
        if !is_snapshot_element_interactive(el, idx, native_flags.as_deref()) {
            continue;
        }
        if is_scroll_or_page_container(el, screen) {
            continue;
        }
        let Some(label) = effective_control_label(screen, idx) else {
            continue;
        };
        if map_name(&label) != want {
            continue;
        }
        if check_element_denylist(el, &label).is_some() {
            return None;
        }
        if el.disabled == Some(true) || el.frame_center(screen.size).is_none() {
            return None;
        }
        let role = short_role(&el.class);
        if check_mutating_control_role(screen, idx, el, role).is_some() {
            return None;
        }
        return Some(el.r#ref.clone().unwrap_or_else(|| format!("e{idx}")));
    }
    None
}

fn step_back_once<B: InteractBackend>(
    engine: &mut InteractEngine<B>,
    current_snap: &SnapshotScreen,
    target_app: Option<&str>,
) -> Result<(), String> {
    if engine.platform() == Platform::Android {
        return engine.back().map_err(|e| e.to_string());
    }
    // On iOS, look for a visible Back / Navigate up button in the current snapshot first.
    let back_ref = current_snap
        .elements
        .iter()
        .enumerate()
        .find_map(|(idx, el)| {
            let lbl = own_element_label(el)?;
            let norm = map_name(&lbl);
            (norm == "back" || norm == "navigate up")
                .then(|| el.r#ref.clone().unwrap_or_else(|| format!("e{idx}")))
        });
    if let Some(ref_tok) = back_ref {
        return engine
            .tap(&Target::Ref {
                r#ref: ref_tok,
                seq: Some(current_snap.seq),
            })
            .map(|_| ())
            .map_err(|e| e.to_string());
    }
    if let Some(app_id) = target_app {
        return engine.open_app(app_id, None).map_err(|e| e.to_string());
    }
    Err("no iOS back control found".to_string())
}

fn sleep_if_nonzero(delay: Duration) {
    if !delay.is_zero() {
        thread::sleep(delay);
    }
}

struct WalkState {
    platform: String,
    app: Option<String>,
    root_screen_key: Option<String>,
    screens: Vec<AppMapScreen>,
    screen_idx: HashMap<String, usize>,
    edges: Vec<AppMapEdge>,
    edge_idx: HashMap<(String, String, String, String, String), usize>,
    visited_list: Vec<VisitedAction>,
    visited_set: HashSet<VisitedAction>,
    screen_depths: BTreeMap<String, usize>,
    route_from_root: HashMap<String, Vec<WalkRouteStep>>,
    steps_taken: usize,
}

impl WalkState {
    fn new(platform: &str) -> Self {
        Self {
            platform: platform.to_string(),
            app: None,
            root_screen_key: None,
            screens: Vec::new(),
            screen_idx: HashMap::new(),
            edges: Vec::new(),
            edge_idx: HashMap::new(),
            visited_list: Vec::new(),
            visited_set: HashSet::new(),
            screen_depths: BTreeMap::new(),
            route_from_root: HashMap::new(),
            steps_taken: 0,
        }
    }

    fn restore_checkpoint(&mut self, cp: WalkCheckpoint) {
        self.app = cp.app;
        self.root_screen_key = cp.root_screen_key;
        for screen in cp.screens {
            self.record_screen(&screen);
        }
        for edge in cp.edges {
            let dedup = (
                edge.from.clone(),
                edge.action.verb.clone(),
                edge.action.kind.clone(),
                edge.action.value.clone(),
                edge.to.clone(),
            );
            if let Some(&idx) = self.edge_idx.get(&dedup) {
                self.edges[idx].count = self.edges[idx].count.saturating_add(edge.count);
            } else if self.edges.len() < APP_MAP_EDGES_MAX {
                self.edge_idx.insert(dedup, self.edges.len());
                self.edges.push(edge);
            }
        }
        for action in cp.visited_actions {
            self.mark_visited(action);
        }
        self.screen_depths = cp.screen_depths;
        self.steps_taken = cp.steps_taken;
        self.rebuild_routes_from_root();
        for (target_key, steps) in cp.routes_from_root {
            let non_empty_or_root =
                !steps.is_empty() || self.root_screen_key.as_deref() == Some(target_key.as_str());
            let valid = non_empty_or_root
                && steps.iter().all(|s| {
                    !s.from_key.trim().is_empty()
                        && !s.from_app.trim().is_empty()
                        && !s.label.trim().is_empty()
                });
            if valid {
                self.route_from_root.insert(target_key, steps);
            }
        }
    }

    fn rebuild_routes_from_root(&mut self) {
        let Some(root) = self.root_screen_key.clone() else {
            return;
        };
        let mut adj: HashMap<&str, Vec<(&str, WalkRouteStep)>> = HashMap::new();
        for edge in &self.edges {
            if edge.action.verb != "tap" || edge.action.kind != "label" {
                continue;
            }
            let Some(&src_idx) = self.screen_idx.get(&edge.from) else {
                continue;
            };
            let src = &self.screens[src_idx];
            let from_app = if src.app.trim().is_empty() {
                edge.app.clone()
            } else {
                src.app.clone()
            };
            adj.entry(edge.from.as_str()).or_default().push((
                edge.to.as_str(),
                WalkRouteStep {
                    from_key: src.key.clone(),
                    from_app,
                    from_title: src.title.clone(),
                    label: edge.action.value.clone(),
                },
            ));
        }
        let mut routes: HashMap<String, Vec<WalkRouteStep>> = HashMap::new();
        let mut queue: VecDeque<String> = VecDeque::new();
        routes.insert(root.clone(), Vec::new());
        queue.push_back(root);
        while let Some(at) = queue.pop_front() {
            let Some(path) = routes.get(&at).cloned() else {
                continue;
            };
            if let Some(neighbors) = adj.get(at.as_str()) {
                for (next_key, step) in neighbors {
                    if !routes.contains_key(*next_key) {
                        let mut next_path = path.clone();
                        next_path.push(step.clone());
                        routes.insert((*next_key).to_string(), next_path);
                        queue.push_back((*next_key).to_string());
                    }
                }
            }
        }
        self.route_from_root = routes;
    }

    fn record_screen(&mut self, fp: &AppMapScreen) {
        if let Some(&idx) = self.screen_idx.get(&fp.key) {
            let existing = &mut self.screens[idx];
            for ctrl in &fp.controls {
                if existing.controls.len() >= APP_MAP_CONTROLS_MAX {
                    break;
                }
                if !existing.controls.contains(ctrl) {
                    existing.controls.push(ctrl.clone());
                }
            }
        } else if self.screens.len() < APP_MAP_SCREENS_MAX {
            self.screen_idx.insert(fp.key.clone(), self.screens.len());
            self.screens.push(fp.clone());
        }
    }

    fn record_edge(&mut self, from: &str, app: &str, action: AppMapAction, to: &str) {
        if from == to {
            return;
        }
        let dedup = (
            from.to_string(),
            action.verb.clone(),
            action.kind.clone(),
            action.value.clone(),
            to.to_string(),
        );
        if let Some(&idx) = self.edge_idx.get(&dedup) {
            self.edges[idx].count = self.edges[idx].count.saturating_add(1);
        } else if self.edges.len() < APP_MAP_EDGES_MAX {
            self.edge_idx.insert(dedup, self.edges.len());
            self.edges.push(AppMapEdge {
                from: from.to_string(),
                app: app.to_string(),
                action,
                to: to.to_string(),
                count: 1,
            });
        }
    }

    fn mark_visited(&mut self, action: VisitedAction) {
        if self.visited_set.insert(action.clone()) {
            self.visited_list.push(action);
        }
    }

    fn to_checkpoint(&self) -> WalkCheckpoint {
        WalkCheckpoint {
            version: WALK_CHECKPOINT_VERSION,
            platform: self.platform.clone(),
            app: self.app.clone(),
            root_screen_key: self.root_screen_key.clone(),
            screens: self.screens.clone(),
            edges: self.edges.clone(),
            visited_actions: self.visited_list.clone(),
            screen_depths: self.screen_depths.clone(),
            routes_from_root: self
                .route_from_root
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
            steps_taken: self.steps_taken,
        }
    }

    fn to_app_map(&self) -> AppMap {
        AppMap {
            schema_version: APP_MAP_SCHEMA_VERSION,
            app: self.app.clone(),
            platform: self.platform.clone(),
            sanitized: false,
            session_id: None,
            screens: self.screens.clone(),
            edges: self.edges.clone(),
        }
    }
}

fn format_walk_output(
    outcome: &WalkOutcome,
    config: &WalkRunConfig,
    format: OutputFormat,
) -> CommandOutput {
    if config.dry_run {
        let mut text = String::new();
        let screen_title = outcome
            .map
            .screens
            .first()
            .map_or("unknown", |s| s.title.as_str());
        let screen_key = outcome.map.screens.first().map_or("", |s| s.key.as_str());
        let _ = writeln!(
            text,
            "dry-run: screen=\"{screen_title}\" key={screen_key} candidates={} skipped={}",
            outcome.candidates.len(),
            outcome.skipped.len()
        );
        text.push_str("\nCandidates:\n");
        if outcome.candidates.is_empty() {
            text.push_str("  (none)\n");
        } else {
            for cand in &outcome.candidates {
                let _ = writeln!(text, "  [{}] {} \"{}\"", cand.r#ref, cand.role, cand.label);
            }
        }
        text.push_str("\nSkipped:\n");
        if outcome.skipped.is_empty() {
            text.push_str("  (none)\n");
        } else {
            for skip in &outcome.skipped {
                let _ = writeln!(
                    text,
                    "  [{}] {} \"{}\" ({})",
                    skip.r#ref, skip.role, skip.label, skip.reason
                );
            }
        }
        return CommandOutput::ok(
            text.trim_end().to_string(),
            json!({
                "dryRun": true,
                "screen": outcome.map.screens.first(),
                "candidates": outcome.candidates,
                "skipped": outcome.skipped,
            }),
        );
    }

    let out_str = config.out_path.as_deref().map(|p| p.display().to_string());
    let cp_str = config
        .checkpoint_path
        .as_deref()
        .map(|p| p.display().to_string());

    let text = match (out_str.as_deref(), format) {
        (Some(dest), OutputFormat::Compact) => format!(
            "ok: walked {} step(s) (total {}), {} screen(s), {} edge(s) -> {dest}",
            outcome.steps_this_run,
            outcome.steps_taken,
            outcome.map.screens.len(),
            outcome.map.edges.len()
        ),
        (_, OutputFormat::Markdown) => format_map_markdown(&outcome.map),
        (_, OutputFormat::Compact | OutputFormat::Json) => format_map_compact(&outcome.map),
    };

    CommandOutput::ok(
        text,
        json!({
            "dryRun": false,
            "stepsThisRun": outcome.steps_this_run,
            "stepsTaken": outcome.steps_taken,
            "screenCount": outcome.map.screens.len(),
            "edgeCount": outcome.map.edges.len(),
            "sanitized": outcome.map.sanitized,
            "sanitizeStats": outcome.sanitize_stats,
            "outPath": out_str,
            "checkpointPath": cp_str,
            "map": outcome.map,
        }),
    )
}
