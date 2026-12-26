//! Pure-Rust `/state` payload assembly and scroll-area geometry helpers.
//!
//! Mirrors the wire contract produced by the iOS runner's state builder:
//! `{a11y_tree, phone_state, device_context, metrics}`, plus optional
//! `a11y_tree_full`, `scroll_areas`, `scroll_areas_truncated`, and `slow_read`.

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::compressed_tree::{
    compress_tree, Rect, ScrollContainerInfo, SecretRegistry, SnapshotNode,
};

/// Content (in points) past a visible edge up to this tolerance counts as no content.
pub const SCROLL_EDGE_TOLERANCE: f64 = 2.0;

/// UTF-8 byte length above which `XCTest`'s standard snapshot may cut an element's `value`.
pub const SNAPSHOT_VALUE_CUT_BYTES: usize = 508;

/// Last-resort portrait screen width in points when no frame is readable.
pub const FALLBACK_SCREEN_WIDTH: i64 = 430;

/// Last-resort portrait screen height in points when no frame is readable.
pub const FALLBACK_SCREEN_HEIGHT: i64 = 932;

const EDITABLE_ELEMENT_TYPES: &[&str] =
    &["TextField", "SecureTextField", "SearchField", "TextView"];

/// Returns `true` when `(top, bottom)` is a plausible `UIKit` visible vertical scroll span.
#[must_use]
pub fn is_plausible_scroll_span(top: f64, bottom: f64) -> bool {
    top.is_finite()
        && bottom.is_finite()
        && (-1.0..=1.0).contains(&top)
        && (0.0..=2.0).contains(&bottom)
        && bottom > top
}

/// Computes `(above, below)` content points past the visible top and bottom edges of a
/// scroll container whose frame has height `frame_height`.
#[must_use]
pub fn content_past_edges(top: f64, bottom: f64, frame_height: f64) -> Option<(f64, f64)> {
    if !frame_height.is_finite() || frame_height <= 0.0 || !bottom.is_finite() || !top.is_finite() {
        return None;
    }
    let span = bottom - top;
    if span <= 0.0 {
        return None;
    }
    let content_height = frame_height / span;
    let above = top * content_height;
    let below = (1.0 - bottom) * content_height;
    Some((above, below))
}

/// Returns `true` when `below` points past the bottom edge counts as reaching the end.
#[must_use]
pub fn content_ends_at(below: f64) -> bool {
    below <= SCROLL_EDGE_TOLERANCE
}

/// Returns `true` when a scroll span claims to be at its top or its bottom edge, but not both.
#[must_use]
pub fn span_claims_one_edge(top: f64, bottom: f64, frame_height: f64) -> bool {
    let Some((above, below)) = content_past_edges(top, bottom, frame_height) else {
        return false;
    };
    (above <= SCROLL_EDGE_TOLERANCE) != (below <= SCROLL_EDGE_TOLERANCE)
}

/// Returns `true` when a container's scroll span may be borrowed from its nearest collected
/// ancestor rather than coming from the container itself.
#[must_use]
pub fn span_may_be_borrowed(
    element_type: &str,
    span: (f64, f64),
    ancestor_span: Option<(f64, f64)>,
) -> bool {
    let equals_ancestor = ancestor_span.is_some_and(|above| {
        above.0.to_bits() == span.0.to_bits() && above.1.to_bits() == span.1.to_bits()
    });
    if element_type == "WebView" {
        ancestor_span.is_none() || equals_ancestor
    } else {
        equals_ancestor
    }
}

/// Rounded frame dictionary emitted inside a `scroll_areas` entry.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ScrollFrame {
    /// Left origin rounded to 0.1 points.
    pub x: f64,
    /// Top origin rounded to 0.1 points.
    pub y: f64,
    /// Width rounded to 0.1 points.
    pub width: f64,
    /// Height rounded to 0.1 points.
    pub height: f64,
}

/// One standing scroll container entry in `/state`'s `scroll_areas` array.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScrollArea {
    /// Short `XCUIElementType` name.
    #[serde(rename = "type")]
    pub element_type: String,
    /// Rounded container frame in points.
    pub frame: ScrollFrame,
    /// Masked identifier, omitted when empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identifier: Option<String>,
    /// 1-based `[N]` index in the full tree.
    pub tree_index: usize,
    /// 1-based `[N]` index in the returned `a11y_tree`, omitted when filtered out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shown_index: Option<usize>,
    /// Visible `[top, bottom]` fraction rounded to 4 decimal places.
    pub visible: [f64; 2],
    /// Whether scrollable content remains past the bottom edge.
    pub can_scroll_forward: bool,
    /// Whether scrollable content remains past the top edge.
    pub can_scroll_backward: bool,
}

/// Measured standing scroll span for one container collected during a tree walk.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ScrollReadMeasurement {
    /// Matches [`ScrollContainerInfo::tree_index`].
    pub tree_index: usize,
    /// Visible top fraction.
    pub top: f64,
    /// Visible bottom fraction.
    pub bottom: f64,
}

/// Builds one [`ScrollArea`] wire entry for a standing `(top, bottom)` span.
#[must_use]
pub fn build_scroll_area(
    container: &ScrollContainerInfo,
    span: (f64, f64),
    secrets: &SecretRegistry,
) -> Option<ScrollArea> {
    let (top, bottom) = span;
    if !is_plausible_scroll_span(top, bottom) {
        return None;
    }
    let (above, below) = content_past_edges(top, bottom, container.frame.height)?;
    let identifier = container
        .identifier
        .as_deref()
        .map(|raw| secrets.mask_typed_secrets(raw))
        .filter(|masked| !masked.is_empty());

    Some(ScrollArea {
        element_type: container.element_type.clone(),
        frame: ScrollFrame {
            x: round_tenths(container.frame.x),
            y: round_tenths(container.frame.y),
            width: round_tenths(container.frame.width),
            height: round_tenths(container.frame.height),
        },
        identifier,
        tree_index: container.tree_index,
        shown_index: (container.shown_index > 0).then_some(container.shown_index),
        visible: [round_ten_thousandths(top), round_ten_thousandths(bottom)],
        can_scroll_forward: below > SCROLL_EDGE_TOLERANCE,
        can_scroll_backward: above > SCROLL_EDGE_TOLERANCE,
    })
}

/// Focused element summary nested under `phone_state.focusedElement`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FocusedElementState {
    /// Reported element value (`[secure]` for tainted/secure fields).
    pub text: String,
    /// UTF-16 code-unit length of `text`, or `None` (JSON `null`) when truncated.
    #[serde(rename = "textLength")]
    pub text_length: Option<usize>,
    /// Fully-qualified element type name (for example `XCUIElementTypeTextField`).
    #[serde(rename = "className")]
    pub class_name: String,
    /// Masked element accessibility identifier.
    #[serde(rename = "resourceId")]
    pub resource_id: String,
    /// Present and `true` only when the snapshot truncated the value and re-read failed.
    #[serde(
        rename = "textTruncated",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub text_truncated: Option<bool>,
}

/// `phone_state` block inside `/state`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PhoneState {
    /// Display name of the foreground application (or bundle ID fallback).
    #[serde(rename = "currentApp")]
    pub current_app: String,
    /// Bundle identifier of the foreground application.
    #[serde(rename = "packageName")]
    pub package_name: String,
    /// Whether a `Keyboard` element is present in the snapshot.
    #[serde(rename = "keyboardVisible")]
    pub keyboard_visible: bool,
    /// Whether the focused element accepts inner text input.
    #[serde(rename = "isEditable")]
    pub is_editable: bool,
    /// Focused element metadata, serialized as JSON `null` when absent.
    #[serde(rename = "focusedElement")]
    pub focused_element: Option<FocusedElementState>,
}

/// Rounded screen dimensions in points.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScreenBounds {
    /// Screen width in points.
    pub width: i64,
    /// Screen height in points.
    pub height: i64,
}

/// `device_context` block inside `/state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceContext {
    /// Screen bounds in points.
    pub screen_bounds: ScreenBounds,
}

/// Per-stage latency breakdown in milliseconds under `metrics.timing`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct StateTiming {
    /// Time spent resolving the active application.
    pub active_app_ms: i64,
    /// Time spent checking app responsiveness.
    pub responsive_ms: i64,
    /// Time spent capturing the accessibility snapshot.
    pub snapshot_ms: i64,
    /// Time spent waiting for a window to appear.
    pub window_wait_ms: i64,
    /// Time spent serializing the compressed tree.
    pub serialise_ms: i64,
    /// Time spent re-reading an uncut focused value.
    pub focus_full_ms: i64,
    /// Time spent reading scroll positions.
    pub scroll_ms: i64,
    /// Total builder wall time in milliseconds.
    pub total_ms: i64,
}

/// `metrics` block inside `/state`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StateMetrics {
    /// Filter mode (`"actionable"` or `"full"`).
    pub filter: String,
    /// Number of accessibility tree fetches performed.
    pub tree_fetches: usize,
    /// Whether the builder waited for a window subtree.
    pub window_wait: bool,
    /// Total snapshot nodes walked.
    pub nodes_walked: usize,
    /// Lines emitted into `a11y_tree`.
    pub nodes_emitted: usize,
    /// UTF-8 byte length of `a11y_tree`.
    pub tree_bytes: usize,
    /// Focused-value re-read status (`"none"`, `"read"`, or `"cut"`).
    pub focus_full: String,
    /// Scroll-read outcome (`"none"`, `"read"`, `"budget"`, or `"off"`).
    pub scroll: String,
    /// Number of on-screen scroll containers collected.
    pub scroll_containers: usize,
    /// Number of `scroll_areas` emitted.
    pub scroll_areas: usize,
    /// Number of containers skipped because they were still moving.
    pub scroll_moving: usize,
    /// Whether the second stillness check ran.
    pub scroll_checked: bool,
    /// Per-stage timing breakdown.
    pub timing: StateTiming,
    /// Set to `true` when `a11y_tree_full` is also attached.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub both: Option<bool>,
    /// Lines emitted into `a11y_tree_full` when `both` is active.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_nodes_emitted: Option<usize>,
    /// UTF-8 byte length of `a11y_tree_full` when `both` is active.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_tree_bytes: Option<usize>,
}

/// Full `/state` response payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StatePayload {
    /// Compressed accessibility tree text.
    pub a11y_tree: String,
    /// Focused element and app state hints.
    pub phone_state: PhoneState,
    /// Screen bounds context.
    pub device_context: DeviceContext,
    /// Instrumentation and counts for this `/state` call.
    pub metrics: StateMetrics,
    /// Unfiltered compressed tree when `both` was requested alongside actionable mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub a11y_tree_full: Option<String>,
    /// Standing on-screen scroll areas, omitted when empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll_areas: Option<Vec<ScrollArea>>,
    /// Present and `true` when some on-screen container was not read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll_areas_truncated: Option<bool>,
    /// Optional slow-read telemetry object attached when no outer read log owns it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slow_read: Option<Value>,
}

/// Degraded `/state` payload returned when no active application is available.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DegradedStatePayload {
    /// Always empty on a degraded payload.
    pub a11y_tree: String,
    /// Best-effort app metadata with empty focus state.
    pub phone_state: PhoneState,
    /// Fallback screen bounds.
    pub device_context: DeviceContext,
}

/// Input parameters for [`build_state_payload`].
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StatePayloadInput {
    /// Foreground application snapshot, or `None` if unavailable.
    #[serde(default)]
    pub snapshot: Option<SnapshotNode>,
    /// Foreground application bundle identifier.
    #[serde(default)]
    pub bundle_id: String,
    /// `true` for full compressed tree, `false` for actionable filter.
    #[serde(default)]
    pub full_tree: bool,
    /// When `true` and `full_tree` is `false`, also emits `a11y_tree_full`.
    #[serde(default)]
    pub both: bool,
    /// Whether the snapshot contained a `Window` child.
    #[serde(default = "default_true")]
    pub window_ready: bool,
    /// Number of tree fetches executed.
    #[serde(default = "default_one")]
    pub tree_fetches: usize,
    /// Whether the builder waited for a window to appear.
    #[serde(default)]
    pub waited_for_window: bool,
    /// Uncut focused value from a secondary custom snapshot, if read.
    #[serde(default)]
    pub uncut_focused_value: Option<String>,
    /// `true` when the focused value was cut and could not be re-read.
    #[serde(default)]
    pub focused_value_cut: bool,
    /// Fallback screen bounds used when the snapshot frame has non-positive size.
    #[serde(default)]
    pub fallback_screen: Option<Rect>,
    /// Standing scroll span measurements keyed by `tree_index`.
    #[serde(default)]
    pub scroll_measurements: Vec<ScrollReadMeasurement>,
    /// Scroll-read status (`"none"`, `"read"`, `"budget"`, or `"off"`).
    #[serde(default)]
    pub scroll_status: Option<String>,
    /// Count of moving containers skipped during stillness checks.
    #[serde(default)]
    pub scroll_moving: usize,
    /// Whether the second stillness pass ran.
    #[serde(default)]
    pub scroll_checked: bool,
    /// Whether any on-screen scroll container was skipped due to cap or budget.
    #[serde(default)]
    pub scroll_truncated: bool,
    /// Per-stage timing breakdown.
    #[serde(default)]
    pub timing: StateTiming,
    /// Optional `slow_read` JSON object to attach to the payload.
    #[serde(default)]
    pub slow_read: Option<Value>,
}

const fn default_true() -> bool {
    true
}

const fn default_one() -> usize {
    1
}

impl Default for StatePayloadInput {
    fn default() -> Self {
        Self {
            snapshot: None,
            bundle_id: String::new(),
            full_tree: false,
            both: false,
            window_ready: default_true(),
            tree_fetches: default_one(),
            waited_for_window: false,
            uncut_focused_value: None,
            focused_value_cut: false,
            fallback_screen: None,
            scroll_measurements: Vec::new(),
            scroll_status: None,
            scroll_moving: 0,
            scroll_checked: false,
            scroll_truncated: false,
            timing: StateTiming::default(),
            slow_read: None,
        }
    }
}

/// Assembles a complete `/state` wire payload from a snapshot and measurements.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn build_state_payload(input: &StatePayloadInput, secrets: &SecretRegistry) -> StatePayload {
    let both = input.both && !input.full_tree;

    let mut tree = String::new();
    let mut whole_tree = String::new();
    let mut whole_emitted = 0usize;
    let mut nodes_walked = 0usize;
    let mut nodes_emitted = 0usize;
    let mut keyboard_visible = false;
    let mut is_editable = false;
    let mut focused_element: Option<FocusedElementState> = None;
    let mut current_app = input.bundle_id.clone();
    let mut screen_width = 0.0f64;
    let mut screen_height = 0.0f64;
    let mut scroll_containers: Vec<ScrollContainerInfo> = Vec::new();
    let mut focus_full = "none".to_owned();

    if let Some(snapshot) = &input.snapshot {
        let walk = compress_tree(snapshot, input.full_tree, secrets);
        let whole = both.then(|| compress_tree(snapshot, true, secrets));
        nodes_walked = walk.nodes_walked;
        keyboard_visible = walk.keyboard_visible;

        if let Some(focused) = &walk.focused_node {
            focus_full = if input.uncut_focused_value.is_some() {
                "read".to_owned()
            } else if input.focused_value_cut {
                "cut".to_owned()
            } else {
                "none".to_owned()
            };

            let uid = if secrets.has_secret_targets() {
                focused.uid.as_deref()
            } else {
                None
            };
            let secure = focused.element_type == "SecureTextField";
            let raw_text = input
                .uncut_focused_value
                .as_deref()
                .unwrap_or(focused.value.as_str());
            let masked_text = secrets.mask_typed_secrets(raw_text);
            let masked_placeholder = secrets.mask_typed_secrets(&focused.placeholder_value);
            let reported = secrets.reported_value(uid, secure, &masked_text, &masked_placeholder);

            is_editable = EDITABLE_ELEMENT_TYPES.contains(&focused.element_type.as_str());
            focused_element = Some(FocusedElementState {
                text_length: if input.focused_value_cut {
                    None
                } else {
                    Some(reported.encode_utf16().count())
                },
                text: reported,
                class_name: format!("XCUIElementType{}", focused.element_type),
                resource_id: secrets.mask_typed_secrets(&focused.identifier),
                text_truncated: input.focused_value_cut.then_some(true),
            });
        }

        if input.window_ready {
            scroll_containers = walk.scroll_containers;
            tree = walk.text;
            nodes_emitted = walk.nodes_emitted;

            if let (Some(full_value), Some(range), Some(focused)) = (
                input.uncut_focused_value.as_deref(),
                walk.focused_value_range,
                walk.focused_node.as_ref(),
            ) {
                let uid = if secrets.has_secret_targets() {
                    focused.uid.as_deref()
                } else {
                    None
                };
                let secure = focused.element_type == "SecureTextField";
                let placeholder =
                    secrets.tree_line_value(None, false, Some(&focused.placeholder_value), "");
                let replacement =
                    secrets.tree_line_value(uid, secure, Some(full_value), &placeholder);
                if range.start + range.len <= tree.len() {
                    tree.replace_range(range.start..range.start + range.len, &replacement);
                }
            }

            if let Some(whole) = whole {
                whole_tree = whole.text;
                whole_emitted = whole.nodes_emitted;
                if let (Some(full_value), Some(range), Some(focused)) = (
                    input.uncut_focused_value.as_deref(),
                    whole.focused_value_range,
                    whole.focused_node.as_ref(),
                ) {
                    let uid = if secrets.has_secret_targets() {
                        focused.uid.as_deref()
                    } else {
                        None
                    };
                    let secure = focused.element_type == "SecureTextField";
                    let placeholder =
                        secrets.tree_line_value(None, false, Some(&focused.placeholder_value), "");
                    let replacement =
                        secrets.tree_line_value(uid, secure, Some(full_value), &placeholder);
                    if range.start + range.len <= whole_tree.len() {
                        whole_tree
                            .replace_range(range.start..range.start + range.len, &replacement);
                    }
                }
            }
        }

        screen_width = snapshot.frame.width;
        screen_height = snapshot.frame.height;
        if let Some(app_label) = snapshot.label.as_deref().filter(|s| !s.is_empty()) {
            current_app = secrets.mask_typed_secrets(app_label);
        }
    }

    if tree.is_empty() {
        scroll_containers.clear();
    }

    let screen_bounds = resolve_screen_bounds(screen_width, screen_height, input.fallback_screen);

    let scroll_areas =
        resolve_scroll_areas(&scroll_containers, &input.scroll_measurements, secrets);
    let scroll_status = input.scroll_status.clone().unwrap_or_else(|| {
        if scroll_containers.is_empty() {
            "none".to_owned()
        } else {
            "read".to_owned()
        }
    });

    let metrics = StateMetrics {
        filter: if input.full_tree {
            "full".to_owned()
        } else {
            "actionable".to_owned()
        },
        tree_fetches: input.tree_fetches,
        window_wait: input.waited_for_window,
        nodes_walked,
        nodes_emitted,
        tree_bytes: tree.len(),
        focus_full,
        scroll: scroll_status,
        scroll_containers: scroll_containers.len(),
        scroll_areas: scroll_areas.len(),
        scroll_moving: input.scroll_moving,
        scroll_checked: input.scroll_checked,
        timing: input.timing,
        both: both.then_some(true),
        full_nodes_emitted: both.then_some(whole_emitted),
        full_tree_bytes: both.then_some(whole_tree.len()),
    };

    StatePayload {
        a11y_tree: tree,
        phone_state: PhoneState {
            current_app,
            package_name: input.bundle_id.clone(),
            keyboard_visible,
            is_editable,
            focused_element,
        },
        device_context: DeviceContext { screen_bounds },
        metrics,
        a11y_tree_full: both.then_some(whole_tree),
        scroll_areas: (!scroll_areas.is_empty()).then_some(scroll_areas),
        scroll_areas_truncated: input.scroll_truncated.then_some(true),
        slow_read: input.slow_read.clone(),
    }
}

/// Builds a degraded `/state` payload with an empty tree and fallback screen bounds.
#[must_use]
pub fn build_degraded_state_payload(
    app_name: &str,
    package_name: &str,
    screen_width: f64,
    screen_height: f64,
) -> DegradedStatePayload {
    let screen_bounds = resolve_screen_bounds(screen_width, screen_height, None);
    DegradedStatePayload {
        a11y_tree: String::new(),
        phone_state: PhoneState {
            current_app: app_name.to_owned(),
            package_name: package_name.to_owned(),
            keyboard_visible: false,
            is_editable: false,
            focused_element: None,
        },
        device_context: DeviceContext { screen_bounds },
    }
}

fn resolve_scroll_areas(
    containers: &[ScrollContainerInfo],
    measurements: &[ScrollReadMeasurement],
    secrets: &SecretRegistry,
) -> Vec<ScrollArea> {
    let mut out = Vec::new();
    for container in containers {
        let Some(m) = measurements
            .iter()
            .find(|item| item.tree_index == container.tree_index)
        else {
            continue;
        };
        let span = (m.top, m.bottom);
        let ancestor_span = container
            .scroll_ancestor_tree_index
            .and_then(|anc| measurements.iter().find(|item| item.tree_index == anc))
            .map(|anc| (anc.top, anc.bottom));
        if span_may_be_borrowed(&container.element_type, span, ancestor_span) {
            continue;
        }
        if let Some(area) = build_scroll_area(container, span, secrets) {
            out.push(area);
        }
    }
    out
}

#[allow(clippy::cast_possible_truncation)]
fn resolve_screen_bounds(width: f64, height: f64, fallback: Option<Rect>) -> ScreenBounds {
    if width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0 {
        return ScreenBounds {
            width: width.round() as i64,
            height: height.round() as i64,
        };
    }
    if let Some(fb) = fallback {
        if fb.width.is_finite() && fb.height.is_finite() && fb.width > 0.0 && fb.height > 0.0 {
            return ScreenBounds {
                width: fb.width.round() as i64,
                height: fb.height.round() as i64,
            };
        }
    }
    ScreenBounds {
        width: FALLBACK_SCREEN_WIDTH,
        height: FALLBACK_SCREEN_HEIGHT,
    }
}

fn round_tenths(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn round_ten_thousandths(value: f64) -> f64 {
    (value * 10_000.0).round() / 10_000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scroll_geometry_and_borrowed_span_rules_match_runner_contract() {
        assert!(is_plausible_scroll_span(0.0, 0.5));
        assert!(!is_plausible_scroll_span(2_147_483_647.0, 0.0));
        assert!(!is_plausible_scroll_span(0.5, 0.5));

        let (above, below) = content_past_edges(0.0, 0.5, 500.0).expect("valid span");
        assert!((above - 0.0).abs() < 1e-6);
        assert!((below - 500.0).abs() < 1e-6);
        assert!(span_claims_one_edge(0.0, 0.5, 500.0));
        assert!(!span_claims_one_edge(0.25, 0.75, 500.0));
        assert!(!span_claims_one_edge(0.0, 1.0, 500.0));
        assert!(content_ends_at(1.5));
        assert!(!content_ends_at(2.5));

        // WebView requires a standing ancestor with a differing span.
        assert!(span_may_be_borrowed("WebView", (0.0, 1.0), None));
        assert!(span_may_be_borrowed(
            "WebView",
            (0.0, 1.0),
            Some((0.0, 1.0))
        ));
        assert!(!span_may_be_borrowed(
            "WebView",
            (0.1, 0.5),
            Some((0.0, 1.0))
        ));
        assert!(!span_may_be_borrowed("ScrollView", (0.0, 0.5), None));
        assert!(span_may_be_borrowed(
            "ScrollView",
            (0.0, 0.5),
            Some((0.0, 0.5))
        ));
    }

    #[test]
    fn build_state_payload_handles_both_scroll_areas_and_focus() {
        let snapshot = SnapshotNode {
            element_type: "Application".to_owned(),
            label: Some("Notes".to_owned()),
            frame: Rect {
                x: 0.0,
                y: 0.0,
                width: 393.0,
                height: 852.0,
            },
            is_enabled: true,
            children: vec![SnapshotNode {
                element_type: "ScrollView".to_owned(),
                identifier: Some("notes-list".to_owned()),
                frame: Rect {
                    x: 0.0,
                    y: 100.0,
                    width: 393.0,
                    height: 700.0,
                },
                is_enabled: true,
                children: vec![SnapshotNode {
                    element_type: "TextField".to_owned(),
                    identifier: Some("title-input".to_owned()),
                    value: Some("Hello 😀".to_owned()),
                    frame: Rect {
                        x: 16.0,
                        y: 120.0,
                        width: 361.0,
                        height: 40.0,
                    },
                    is_enabled: true,
                    has_keyboard_focus: true,
                    ..SnapshotNode::default()
                }],
                ..SnapshotNode::default()
            }],
            ..SnapshotNode::default()
        };

        let input = StatePayloadInput {
            snapshot: Some(snapshot),
            bundle_id: "com.apple.mobilenotes".to_owned(),
            full_tree: false,
            both: true,
            window_ready: true,
            tree_fetches: 1,
            scroll_measurements: vec![ScrollReadMeasurement {
                tree_index: 1,
                top: 0.0,
                bottom: 0.5,
            }],
            ..StatePayloadInput::default()
        };

        let payload = build_state_payload(&input, &SecretRegistry::new());
        assert_eq!(payload.phone_state.current_app, "Notes");
        assert_eq!(payload.phone_state.package_name, "com.apple.mobilenotes");
        assert!(payload.phone_state.is_editable);
        let focused = payload
            .phone_state
            .focused_element
            .as_ref()
            .expect("focused element");
        // "Hello 😀" is 6 UTF-16 code units + 2 surrogate units = 8.
        assert_eq!(focused.text_length, Some(8));
        assert_eq!(focused.class_name, "XCUIElementTypeTextField");
        assert!(payload.a11y_tree_full.is_some());
        assert_eq!(payload.metrics.both, Some(true));
        let areas = payload.scroll_areas.as_ref().expect("scroll areas");
        assert_eq!(areas.len(), 1);
        assert!(areas[0].can_scroll_forward);
        assert!(!areas[0].can_scroll_backward);
    }

    #[test]
    fn degraded_payload_falls_back_to_default_bounds() {
        let degraded = build_degraded_state_payload("", "", 0.0, 0.0);
        assert!(degraded.a11y_tree.is_empty());
        assert_eq!(degraded.device_context.screen_bounds.width, 430);
        assert_eq!(degraded.device_context.screen_bounds.height, 932);
        assert!(degraded.phone_state.focused_element.is_none());
    }

    #[test]
    fn focused_secure_text_field_stays_masked_after_uncut_reread() {
        let snapshot = SnapshotNode {
            element_type: "Application".to_owned(),
            label: Some("Login".to_owned()),
            frame: Rect {
                x: 0.0,
                y: 0.0,
                width: 393.0,
                height: 852.0,
            },
            is_enabled: true,
            children: vec![SnapshotNode {
                element_type: "SecureTextField".to_owned(),
                identifier: Some("password-input".to_owned()),
                placeholder_value: Some("Password".to_owned()),
                value: Some("••••".to_owned()),
                frame: Rect {
                    x: 16.0,
                    y: 200.0,
                    width: 361.0,
                    height: 44.0,
                },
                is_enabled: true,
                has_keyboard_focus: true,
                ..SnapshotNode::default()
            }],
            ..SnapshotNode::default()
        };

        let input = StatePayloadInput {
            snapshot: Some(snapshot),
            bundle_id: "com.example.login".to_owned(),
            full_tree: false,
            both: true,
            window_ready: true,
            tree_fetches: 1,
            uncut_focused_value: Some("s3cr3t-password-value".to_owned()),
            ..StatePayloadInput::default()
        };

        let payload = build_state_payload(&input, &SecretRegistry::new());
        let focused = payload
            .phone_state
            .focused_element
            .as_ref()
            .expect("focused element");
        assert_eq!(focused.class_name, "XCUIElementTypeSecureTextField");
        assert_eq!(focused.text, "[secure]");
        assert!(!focused.text.contains("s3cr3t-password-value"));
        assert!(!payload.a11y_tree.contains("s3cr3t-password-value"));
        assert!(payload.a11y_tree.contains("[secure]"));

        let full = payload.a11y_tree_full.as_deref().expect("full tree");
        assert!(!full.contains("s3cr3t-password-value"));
        assert!(full.contains("[secure]"));
    }

    #[test]
    fn application_label_echoing_registered_secret_is_masked_in_current_app() {
        let mut secrets = SecretRegistry::new();
        assert!(secrets.record_secret_write("pw-field", "caf\u{00E9}-secret"));

        let snapshot = SnapshotNode {
            element_type: "Application".to_owned(),
            label: Some("Notes - cafe\u{0301}-secret".to_owned()),
            frame: Rect {
                x: 0.0,
                y: 0.0,
                width: 393.0,
                height: 852.0,
            },
            ..SnapshotNode::default()
        };

        let input = StatePayloadInput {
            snapshot: Some(snapshot),
            bundle_id: "com.apple.mobilenotes".to_owned(),
            ..StatePayloadInput::default()
        };

        let payload = build_state_payload(&input, &secrets);
        assert_eq!(payload.phone_state.current_app, "Notes - [secret]");
        assert!(!payload.phone_state.current_app.contains("caf"));
    }

    #[test]
    fn state_payload_input_default_matches_serde_default() {
        let from_rust = StatePayloadInput::default();
        let from_json: StatePayloadInput =
            serde_json::from_str("{}").expect("empty object deserializes with defaults");
        assert_eq!(from_rust, from_json);
        assert!(from_rust.window_ready);
        assert_eq!(from_rust.tree_fetches, 1);

        let snapshot = SnapshotNode {
            element_type: "Application".to_owned(),
            label: Some("Settings".to_owned()),
            frame: Rect {
                x: 0.0,
                y: 0.0,
                width: 390.0,
                height: 844.0,
            },
            ..SnapshotNode::default()
        };
        let input = StatePayloadInput {
            snapshot: Some(snapshot),
            bundle_id: "com.apple.Preferences".to_owned(),
            ..StatePayloadInput::default()
        };
        let payload = build_state_payload(&input, &SecretRegistry::new());
        assert!(!payload.a11y_tree.is_empty());
        assert_eq!(payload.metrics.tree_fetches, 1);
    }
}
