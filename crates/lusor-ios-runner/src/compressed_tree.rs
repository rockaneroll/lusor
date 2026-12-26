//! Compressed accessibility-tree serialization, typed-secret masking, and
//! `lusor-format` structured-node formatting helpers for the iOS runner.

#![forbid(unsafe_code)]

use std::collections::HashSet;
use std::fmt::Write as _;

use lusor_format::{format_elements, FormatOptions, FormatResult, StructuredNode};
use serde::{Deserialize, Serialize};
use unicode_normalization::char::canonical_combining_class;
use unicode_normalization::UnicodeNormalization;

/// Maximum number of on-screen scroll containers collected in one walk.
pub const SCROLL_CONTAINER_COLLECT_MAX: usize = 64;

/// Maximum number of tainted element UIDs or secret values stored per process.
pub const SECRET_REGISTRY_MAX: usize = 256;

const INTERACTIVE_TYPES: &[&str] = &[
    "Button",
    "RadioButton",
    "CheckBox",
    "DisclosureTriangle",
    "PopUpButton",
    "ComboBox",
    "MenuButton",
    "ToolbarButton",
    "Key",
    "Link",
    "Icon",
    "SearchField",
    "TextField",
    "SecureTextField",
    "TextView",
    "DatePicker",
    "Slider",
    "Switch",
    "Toggle",
    "Picker",
    "PickerWheel",
    "SegmentedControl",
    "Stepper",
    "IncrementArrow",
    "DecrementArrow",
    "MenuItem",
    "Cell",
    "Tab",
    "PageIndicator",
];

const SCROLL_CONTAINER_TYPES: &[&str] = &["ScrollView", "Table", "CollectionView", "WebView"];

/// Axis-aligned rectangle in iOS points.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Rect {
    /// Left origin in points.
    pub x: f64,
    /// Top origin in points.
    pub y: f64,
    /// Width in points.
    pub width: f64,
    /// Height in points.
    pub height: f64,
}

impl Rect {
    /// Returns `true` when all four components are finite numbers.
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
    }

    /// Returns `true` when width or height is non-positive or non-finite.
    #[must_use]
    pub fn is_empty(self) -> bool {
        !self.is_finite() || self.width <= 0.0 || self.height <= 0.0
    }

    /// Computes the intersection rectangle with `other`, or `None` if disjoint or empty.
    #[must_use]
    pub fn intersection(self, other: Self) -> Option<Self> {
        if self.is_empty() || other.is_empty() {
            return None;
        }
        let left = self.x.max(other.x);
        let top = self.y.max(other.y);
        let right = (self.x + self.width).min(other.x + other.width);
        let bottom = (self.y + self.height).min(other.y + other.height);
        let width = right - left;
        let height = bottom - top;
        if width <= 0.0 || height <= 0.0 {
            return None;
        }
        Some(Self {
            x: left,
            y: top,
            width,
            height,
        })
    }

    /// Returns `true` when `self` and `other` share a non-empty area.
    #[must_use]
    pub fn intersects(self, other: Self) -> bool {
        self.intersection(other).is_some()
    }
}

#[derive(Debug, Clone)]
struct SecretEntry {
    raw: String,
    nfd: Vec<char>,
}

/// Process-lifetime typed-secret registry for `/inputs/secret` masking.
///
/// Tracks tainted element UIDs (rendered as `[secure]`) and typed secret values
/// (matched by exact literal substring and canonical Unicode equivalence, and
/// replaced longest-first with `[secret]`). Entries are never cleared or evicted.
#[derive(Debug, Clone, Default)]
pub struct SecretRegistry {
    targets: HashSet<String>,
    values: Vec<SecretEntry>,
}

impl SecretRegistry {
    /// Creates an empty secret registry.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Records a write of `value` into element `uid`.
    ///
    /// Returns `false` (recording nothing) when adding the entry would exceed
    /// [`SECRET_REGISTRY_MAX`] targets or values, or when `uid` is empty.
    pub fn record_secret_write(&mut self, uid: &str, value: &str) -> bool {
        if uid.is_empty() {
            return false;
        }
        let new_target = !self.targets.contains(uid);
        let new_value =
            !value.is_empty() && !self.values.iter().any(|existing| existing.raw == value);
        if (new_target && self.targets.len() >= SECRET_REGISTRY_MAX)
            || (new_value && self.values.len() >= SECRET_REGISTRY_MAX)
        {
            return false;
        }
        if new_target {
            self.targets.insert(uid.to_owned());
        }
        if new_value {
            let nfd: Vec<char> = value.nfd().collect();
            self.values.push(SecretEntry {
                raw: value.to_owned(),
                nfd,
            });
            self.values
                .sort_by_key(|entry| std::cmp::Reverse((entry.nfd.len(), entry.raw.len())));
        }
        true
    }

    /// Returns `true` when at least one element UID is tainted.
    #[must_use]
    pub fn has_secret_targets(&self) -> bool {
        !self.targets.is_empty()
    }

    /// Returns `true` when `uid` has been recorded as a secret target.
    #[must_use]
    pub fn is_tainted(&self, uid: &str) -> bool {
        self.targets.contains(uid)
    }

    /// Replaces every recorded secret value (and canonically equivalent Unicode
    /// NFC/NFD forms) in `raw` with `[secret]`, preserving non-matching text
    /// verbatim without re-normalizing unrelated characters.
    #[must_use]
    pub fn mask_typed_secrets(&self, raw: &str) -> String {
        if raw.is_empty() || self.values.is_empty() {
            return raw.to_owned();
        }

        // INVARIANT: Splitting at NFD starter boundaries (ccc == 0) preserves full-string NFD equality while mapping each segment to an exact UTF-8 byte range in `raw`.
        let mut nfd_chars: Vec<char> = Vec::with_capacity(raw.len());
        let mut seg_starts: Vec<Option<usize>> = Vec::with_capacity(raw.len());
        let mut seg_ends: Vec<Option<usize>> = Vec::with_capacity(raw.len());

        let mut seg_start = 0usize;
        let mut iter = raw.char_indices().peekable();
        while let Some((idx, ch)) = iter.next() {
            let mut seg_end = idx + ch.len_utf8();
            while let Some(&(_, next_ch)) = iter.peek() {
                let starts_new = next_ch
                    .nfd()
                    .next()
                    .is_none_or(|first| canonical_combining_class(first) == 0);
                if starts_new {
                    break;
                }
                if let Some((next_idx, consumed)) = iter.next() {
                    seg_end = next_idx + consumed.len_utf8();
                }
            }
            let first_pos = nfd_chars.len();
            for nc in raw[seg_start..seg_end].nfd() {
                nfd_chars.push(nc);
                seg_starts.push(None);
                seg_ends.push(None);
            }
            if let Some(last_pos) = nfd_chars.len().checked_sub(1) {
                if last_pos >= first_pos {
                    seg_starts[first_pos] = Some(seg_start);
                    seg_ends[last_pos] = Some(seg_end);
                }
            }
            seg_start = seg_end;
        }

        let mut spans: Vec<(usize, usize)> = Vec::new();
        for secret in &self.values {
            if secret.raw.len() <= raw.len() {
                for (start, matched) in raw.match_indices(&secret.raw) {
                    spans.push((start, start + matched.len()));
                }
            }
            let slen = secret.nfd.len();
            if slen == 0 || slen > nfd_chars.len() {
                continue;
            }
            let mut i = 0usize;
            while i + slen <= nfd_chars.len() {
                if let (Some(raw_start), Some(raw_end)) = (seg_starts[i], seg_ends[i + slen - 1]) {
                    if nfd_chars[i..i + slen] == secret.nfd[..] {
                        spans.push((raw_start, raw_end));
                        i += slen;
                        continue;
                    }
                }
                i += 1;
            }
        }

        if spans.is_empty() {
            return raw.to_owned();
        }

        spans.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(&a.1)));
        let mut merged: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
        for (start, end) in spans {
            if let Some(last) = merged.last_mut() {
                if start < last.1 {
                    last.1 = last.1.max(end);
                    continue;
                }
            }
            merged.push((start, end));
        }

        let mut out = String::with_capacity(raw.len());
        let mut cursor = 0usize;
        for (start, end) in merged {
            out.push_str(&raw[cursor..start]);
            out.push_str("[secret]");
            cursor = end;
        }
        out.push_str(&raw[cursor..]);
        out
    }

    /// Computes the value `/state` reports for an element, returning `[secure]` for
    /// tainted elements or non-empty secure text fields.
    #[must_use]
    pub fn reported_value(
        &self,
        uid: Option<&str>,
        secure_field: bool,
        value: &str,
        placeholder: &str,
    ) -> String {
        if let Some(uid) = uid {
            if self.targets.contains(uid) {
                return "[secure]".to_owned();
            }
        }
        let empty = value.is_empty() || value == placeholder;
        if secure_field && !empty {
            "[secure]".to_owned()
        } else {
            value.to_owned()
        }
    }

    /// Formats an element's raw attribute value for a compressed tree line:
    /// masks typed secrets, folds newlines to spaces, and applies [`Self::reported_value`].
    #[must_use]
    pub fn tree_line_value(
        &self,
        uid: Option<&str>,
        secure_field: bool,
        raw: Option<&str>,
        placeholder: &str,
    ) -> String {
        let masked = raw.map_or_else(String::new, |text| self.mask_typed_secrets(text));
        let folded = single_line(&masked);
        self.reported_value(uid, secure_field, &folded, placeholder)
    }
}

/// Folds Unicode line-break characters to single spaces so one element stays on one line.
#[must_use]
pub fn single_line(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    if !raw.chars().any(is_newline_char) {
        return raw.to_owned();
    }
    raw.chars()
        .map(|ch| if is_newline_char(ch) { ' ' } else { ch })
        .collect()
}

fn is_newline_char(ch: char) -> bool {
    matches!(
        ch,
        '\n' | '\r' | '\u{000B}' | '\u{000C}' | '\u{0085}' | '\u{2028}' | '\u{2029}'
    )
}

/// Returns `true` when `element_type` is an interactive `XCUIElementType` short name.
#[must_use]
pub fn is_interactive_type(element_type: &str) -> bool {
    INTERACTIVE_TYPES.contains(&element_type)
}

/// Returns `true` when `element_type` is a scrollable container type (`ScrollView`,
/// `Table`, `CollectionView`, or `WebView`).
#[must_use]
pub fn is_scroll_container_type(element_type: &str) -> bool {
    SCROLL_CONTAINER_TYPES.contains(&element_type)
}

/// Snapshot node input mirroring `FBXCElementSnapshot` properties read during tree compression.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SnapshotNode {
    /// Short `XCUIElementType` name (for example `"Application"`, `"Button"`, `"Other"`).
    pub element_type: String,
    /// Optional accessibility UID used for secret-taint lookup.
    #[serde(default)]
    pub uid: Option<String>,
    /// Accessibility identifier attribute.
    #[serde(default)]
    pub identifier: Option<String>,
    /// Accessibility label attribute.
    #[serde(default)]
    pub label: Option<String>,
    /// Placeholder value attribute.
    #[serde(default)]
    pub placeholder_value: Option<String>,
    /// Current element value serialized as text.
    #[serde(default)]
    pub value: Option<String>,
    /// Element frame in points.
    #[serde(default)]
    pub frame: Rect,
    /// Whether the element is selected.
    #[serde(default)]
    pub is_selected: bool,
    /// Whether the element is enabled (defaults to `true`).
    #[serde(default = "default_true")]
    pub is_enabled: bool,
    /// Whether the element has accessibility focus.
    #[serde(default)]
    pub has_focus: bool,
    /// Whether the element has keyboard focus.
    #[serde(default)]
    pub has_keyboard_focus: bool,
    /// Child snapshots in tree order.
    #[serde(default)]
    pub children: Vec<SnapshotNode>,
}

const fn default_true() -> bool {
    true
}

impl Default for SnapshotNode {
    fn default() -> Self {
        Self {
            element_type: String::new(),
            uid: None,
            identifier: None,
            label: None,
            placeholder_value: None,
            value: None,
            frame: Rect::default(),
            is_selected: false,
            is_enabled: default_true(),
            has_focus: false,
            has_keyboard_focus: false,
            children: Vec::new(),
        }
    }
}

/// Focused-node metadata captured during a compressed tree walk (already secret-masked).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FocusedNodeInfo {
    /// Short `XCUIElementType` name.
    pub element_type: String,
    /// Optional accessibility UID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uid: Option<String>,
    /// Secret-masked identifier attribute.
    #[serde(default)]
    pub identifier: String,
    /// Secret-masked placeholder attribute.
    #[serde(default)]
    pub placeholder_value: String,
    /// Reported element value (`[secure]` for tainted/secure fields, secret-masked otherwise).
    #[serde(default)]
    pub value: String,
}

/// On-screen scroll container collected during a compressed tree walk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScrollContainerInfo {
    /// Short `XCUIElementType` name (`ScrollView`, `Table`, `CollectionView`, or `WebView`).
    pub element_type: String,
    /// Element frame in points.
    pub frame: Rect,
    /// Secret-masked accessibility identifier, if present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identifier: Option<String>,
    /// 1-based `[N]` index in the full compressed tree.
    pub tree_index: usize,
    /// 1-based `[N]` index in this walk's emitted tree, or `0` if filtered out.
    pub shown_index: usize,
    /// Intersection area with the application frame in square points.
    pub on_screen_area: f64,
    /// `tree_index` of the nearest collected scroll container ancestor, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll_ancestor_tree_index: Option<usize>,
}

/// Byte span inside [`CompressedTreeResult::text`] for replacing a cut focused value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ByteRange {
    /// Inclusive start byte offset.
    pub start: usize,
    /// Byte length.
    pub len: usize,
}

/// Output of one compressed tree walk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompressedTreeResult {
    /// Newline-separated compressed accessibility tree text (`a11y_tree`).
    pub text: String,
    /// Total snapshot nodes visited.
    pub nodes_walked: usize,
    /// Total lines emitted into `text`.
    pub nodes_emitted: usize,
    /// Whether any `Keyboard` node appeared in the snapshot.
    pub keyboard_visible: bool,
    /// First focused node encountered in depth-first tree order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focused_node: Option<FocusedNodeInfo>,
    /// Byte span of the focused node's rendered value inside `text`, if emitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focused_value_range: Option<ByteRange>,
    /// On-screen scroll containers collected in tree order (up to [`SCROLL_CONTAINER_COLLECT_MAX`]).
    pub scroll_containers: Vec<ScrollContainerInfo>,
}

struct WalkState<'a> {
    out: String,
    full_tree: bool,
    screen: Option<Rect>,
    secrets: &'a SecretRegistry,
    nodes_walked: usize,
    nodes_emitted: usize,
    keyboard_visible: bool,
    focused_node: Option<FocusedNodeInfo>,
    focused_value_range: Option<ByteRange>,
    scroll_containers: Vec<ScrollContainerInfo>,
    full_tree_index: usize,
    shown_tree_index: usize,
    scroll_ancestor_tree_index: Option<usize>,
}

/// Serializes `root` into the compressed accessibility-tree wire format.
///
/// When `full_tree` is `false`, keeps the root plus every on-screen node that is
/// interactive or carries non-duplicate visible text, indented by emitted depth.
/// When `full_tree` is `true`, keeps every node except bare `Other` containers with
/// no identifier, label, or placeholder, indented by snapshot depth.
#[must_use]
pub fn compress_tree(
    root: &SnapshotNode,
    full_tree: bool,
    secrets: &SecretRegistry,
) -> CompressedTreeResult {
    let screen = if root.frame.is_empty() {
        None
    } else {
        Some(root.frame)
    };
    let mut walk = WalkState {
        out: String::new(),
        full_tree,
        screen,
        secrets,
        nodes_walked: 0,
        nodes_emitted: 0,
        keyboard_visible: false,
        focused_node: None,
        focused_value_range: None,
        scroll_containers: Vec::new(),
        full_tree_index: 0,
        shown_tree_index: 0,
        scroll_ancestor_tree_index: None,
    };

    visit(root, 0, 0, "", false, &mut walk);

    CompressedTreeResult {
        text: walk.out,
        nodes_walked: walk.nodes_walked,
        nodes_emitted: walk.nodes_emitted,
        keyboard_visible: walk.keyboard_visible,
        focused_node: walk.focused_node,
        focused_value_range: walk.focused_value_range,
        scroll_containers: walk.scroll_containers,
    }
}

#[allow(clippy::too_many_arguments)]
fn keep_actionable(
    element_type: &str,
    frame: Rect,
    screen: Option<Rect>,
    label: &str,
    placeholder: &str,
    value: &str,
    ancestor_label: &str,
    ancestor_interactive: bool,
) -> bool {
    if frame.is_empty() {
        return false;
    }
    if let Some(screen) = screen {
        if !frame.intersects(screen) {
            return false;
        }
    }
    if is_interactive_type(element_type) || !value.is_empty() || !placeholder.is_empty() {
        return true;
    }
    if label.is_empty() {
        return false;
    }
    if ancestor_label.is_empty() {
        return true;
    }
    let duplicate = if ancestor_interactive {
        ancestor_label.contains(label)
    } else {
        ancestor_label == label
    };
    !duplicate
}

#[allow(clippy::too_many_lines)]
fn visit(
    node: &SnapshotNode,
    depth: usize,
    emitted_depth: usize,
    ancestor_label: &str,
    ancestor_interactive: bool,
    walk: &mut WalkState<'_>,
) {
    walk.nodes_walked += 1;

    if node.element_type == "Keyboard" {
        walk.keyboard_visible = true;
    }
    let focused = node.has_keyboard_focus || node.has_focus;
    let first_focused = focused && walk.focused_node.is_none();

    let masked_identifier = node
        .identifier
        .as_deref()
        .map_or_else(String::new, |s| walk.secrets.mask_typed_secrets(s));
    let masked_label = node
        .label
        .as_deref()
        .map_or_else(String::new, |s| walk.secrets.mask_typed_secrets(s));
    let masked_placeholder = node
        .placeholder_value
        .as_deref()
        .map_or_else(String::new, |s| walk.secrets.mask_typed_secrets(s));
    let identifier = single_line(&masked_identifier);
    let label = single_line(&masked_label);
    let placeholder = single_line(&masked_placeholder);
    let uid = if walk.secrets.has_secret_targets() {
        node.uid.as_deref()
    } else {
        None
    };
    let secure_field = node.element_type == "SecureTextField";
    let value =
        walk.secrets
            .tree_line_value(uid, secure_field, node.value.as_deref(), &placeholder);

    if first_focused {
        let masked_raw_value = node
            .value
            .as_deref()
            .map_or_else(String::new, |s| walk.secrets.mask_typed_secrets(s));
        let reported_focused_value =
            walk.secrets
                .reported_value(uid, secure_field, &masked_raw_value, &masked_placeholder);
        walk.focused_node = Some(FocusedNodeInfo {
            element_type: node.element_type.clone(),
            uid: node.uid.clone(),
            identifier: masked_identifier.clone(),
            placeholder_value: masked_placeholder,
            value: reported_focused_value,
        });
    }

    let frame = node.frame;
    let is_root = depth == 0;
    let interactive = is_interactive_type(&node.element_type);

    let full_emit = is_root
        || node.element_type != "Other"
        || !identifier.is_empty()
        || !label.is_empty()
        || !placeholder.is_empty();

    if full_emit && !is_root && frame.is_finite() {
        walk.full_tree_index += 1;
    }

    let mut collected_idx: Option<usize> = None;
    let mut collected_tree_index: Option<usize> = None;
    if is_scroll_container_type(&node.element_type)
        && !is_root
        && walk.scroll_containers.len() < SCROLL_CONTAINER_COLLECT_MAX
        && !frame.is_empty()
    {
        let shown = match walk.screen {
            Some(screen) => frame.intersection(screen),
            None => Some(frame),
        };
        if let Some(shown) = shown {
            let tree_index = walk.full_tree_index;
            walk.scroll_containers.push(ScrollContainerInfo {
                element_type: node.element_type.clone(),
                frame,
                identifier: (!masked_identifier.is_empty()).then_some(masked_identifier),
                tree_index,
                shown_index: 0,
                on_screen_area: shown.width * shown.height,
                scroll_ancestor_tree_index: walk.scroll_ancestor_tree_index,
            });
            collected_idx = Some(walk.scroll_containers.len() - 1);
            collected_tree_index = Some(tree_index);
        }
    }

    let emit = if is_root {
        true
    } else if walk.full_tree {
        full_emit
    } else {
        keep_actionable(
            &node.element_type,
            frame,
            walk.screen,
            &label,
            &placeholder,
            &value,
            ancestor_label,
            ancestor_interactive,
        )
    };

    if emit && !is_root && frame.is_finite() {
        walk.shown_tree_index += 1;
        if let Some(idx) = collected_idx {
            walk.scroll_containers[idx].shown_index = walk.shown_tree_index;
        }
    }

    if emit {
        if !walk.out.is_empty() {
            walk.out.push('\n');
        }
        let indent = 2 * if walk.full_tree { depth } else { emitted_depth };
        for _ in 0..indent {
            walk.out.push(' ');
        }
        walk.out.push_str(&node.element_type);
        if !is_root && frame.is_finite() {
            let _ = write!(
                walk.out,
                ", {{{{{:.1}, {:.1}}}, {{{:.1}, {:.1}}}}}",
                frame.x, frame.y, frame.width, frame.height
            );
        }
        if !identifier.is_empty() {
            let _ = write!(walk.out, ", identifier: '{identifier}'");
        }
        if !label.is_empty() {
            let _ = write!(walk.out, ", label: '{label}'");
        }
        if !placeholder.is_empty() {
            let _ = write!(walk.out, ", placeholderValue: '{placeholder}'");
        }
        if !value.is_empty() {
            walk.out.push_str(", value: ");
            if first_focused {
                walk.focused_value_range = Some(ByteRange {
                    start: walk.out.len(),
                    len: value.len(),
                });
            }
            walk.out.push_str(&value);
        }
        if node.is_selected {
            walk.out.push_str(", Selected");
        }
        if !node.is_enabled {
            walk.out.push_str(", Disabled");
        }
        if node.has_keyboard_focus {
            walk.out.push_str(", Keyboard Focused");
        } else if focused {
            walk.out.push_str(", Focused");
        }
        walk.nodes_emitted += 1;
    }

    let child_ancestor_label = if is_root {
        ""
    } else if emit {
        label.as_str()
    } else {
        ancestor_label
    };
    let child_ancestor_interactive = if is_root {
        false
    } else if emit {
        interactive
    } else {
        ancestor_interactive
    };
    let child_emitted_depth = if emit {
        emitted_depth + 1
    } else {
        emitted_depth
    };

    let outer_scroller = walk.scroll_ancestor_tree_index;
    if let Some(tree_idx) = collected_tree_index {
        walk.scroll_ancestor_tree_index = Some(tree_idx);
    }

    for child in &node.children {
        visit(
            child,
            depth + 1,
            child_emitted_depth,
            child_ancestor_label,
            child_ancestor_interactive,
            walk,
        );
    }

    walk.scroll_ancestor_tree_index = outer_scroller;
}

/// Formats structured accessibility nodes using `lusor-format`.
#[must_use]
pub fn format_structured_nodes(nodes: &[StructuredNode], options: &FormatOptions) -> FormatResult {
    format_elements(nodes, options)
}

/// Parses JSON arrays of [`StructuredNode`] and optional [`FormatOptions`] and formats them
/// through `lusor-format`.
///
/// # Errors
///
/// Returns an error string when `nodes_json` or `options_json` cannot be deserialized.
pub fn format_structured_nodes_json(
    nodes_json: &str,
    options_json: Option<&str>,
) -> Result<FormatResult, String> {
    let nodes: Vec<StructuredNode> =
        serde_json::from_str(nodes_json).map_err(|err| format!("invalid nodes json: {err}"))?;
    let options: FormatOptions = match options_json {
        Some(raw) => serde_json::from_str(raw)
            .map_err(|err| format!("invalid format options json: {err}"))?,
        None => FormatOptions::default(),
    };
    Ok(format_elements(&nodes, &options))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lusor_format::{Bounds, NodeFlags, OnlyFilter, Verbosity};

    fn sample_tree() -> SnapshotNode {
        SnapshotNode {
            element_type: "Application".to_owned(),
            label: Some("Settings".to_owned()),
            frame: Rect {
                x: 0.0,
                y: 0.0,
                width: 390.0,
                height: 844.0,
            },
            is_enabled: true,
            children: vec![SnapshotNode {
                element_type: "Other".to_owned(),
                frame: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 390.0,
                    height: 844.0,
                },
                is_enabled: true,
                children: vec![
                    SnapshotNode {
                        element_type: "Button".to_owned(),
                        identifier: Some("wifi-btn".to_owned()),
                        label: Some("Wi-Fi".to_owned()),
                        frame: Rect {
                            x: 16.0,
                            y: 120.0,
                            width: 358.0,
                            height: 44.0,
                        },
                        is_enabled: true,
                        children: vec![SnapshotNode {
                            element_type: "StaticText".to_owned(),
                            label: Some("Wi-Fi".to_owned()),
                            frame: Rect {
                                x: 24.0,
                                y: 130.0,
                                width: 60.0,
                                height: 24.0,
                            },
                            is_enabled: true,
                            ..SnapshotNode::default()
                        }],
                        ..SnapshotNode::default()
                    },
                    SnapshotNode {
                        element_type: "TextField".to_owned(),
                        uid: Some("field-1".to_owned()),
                        placeholder_value: Some("Password".to_owned()),
                        value: Some("hunter2\nline2".to_owned()),
                        frame: Rect {
                            x: 16.0,
                            y: 200.0,
                            width: 358.0,
                            height: 44.0,
                        },
                        is_enabled: true,
                        has_keyboard_focus: true,
                        ..SnapshotNode::default()
                    },
                    SnapshotNode {
                        element_type: "Button".to_owned(),
                        label: Some("Offscreen".to_owned()),
                        frame: Rect {
                            x: 0.0,
                            y: 950.0,
                            width: 100.0,
                            height: 44.0,
                        },
                        is_enabled: true,
                        ..SnapshotNode::default()
                    },
                ],
                ..SnapshotNode::default()
            }],
            ..SnapshotNode::default()
        }
    }

    #[test]
    fn actionable_walk_filters_duplicates_and_offscreen_nodes() {
        let secrets = SecretRegistry::new();
        let result = compress_tree(&sample_tree(), false, &secrets);
        assert_eq!(result.nodes_walked, 6);
        assert_eq!(result.nodes_emitted, 3);
        assert!(result.text.contains("Application, label: 'Settings'"));
        assert!(result.text.contains(
            "  Button, {{16.0, 120.0}, {358.0, 44.0}}, identifier: 'wifi-btn', label: 'Wi-Fi'"
        ));
        assert!(!result.text.contains("StaticText"));
        assert!(!result.text.contains("Offscreen"));
        assert!(result
            .text
            .contains("value: hunter2 line2, Keyboard Focused"));
        let range = result.focused_value_range.expect("focused value range");
        assert_eq!(
            &result.text[range.start..range.start + range.len],
            "hunter2 line2"
        );
    }

    #[test]
    fn secret_registry_masks_tainted_fields_and_echoed_values_longest_first() {
        let mut secrets = SecretRegistry::new();
        assert!(secrets.record_secret_write("field-1", "pass"));
        assert!(secrets.record_secret_write("field-2", "pass1234"));
        assert!(secrets.has_secret_targets());
        assert_eq!(
            secrets.mask_typed_secrets("echo pass1234 and pass"),
            "echo [secret] and [secret]"
        );

        let result = compress_tree(&sample_tree(), true, &secrets);
        assert!(result.text.contains("value: [secure], Keyboard Focused"));
        assert!(!result.text.contains("hunter2"));
        let serialized = serde_json::to_string(&result).expect("serializable result");
        assert!(!serialized.contains("hunter2"));
        assert!(!serialized.contains("pass1234"));
    }

    #[test]
    fn format_structured_nodes_delegates_to_lusor_format() {
        let nodes = vec![StructuredNode {
            stable_id: "node_001".to_owned(),
            class_name: "android.widget.Button".to_owned(),
            text: Some("Continue".to_owned()),
            bounds: Bounds {
                left: 10,
                top: 20,
                right: 110,
                bottom: 60,
            },
            depth: 1,
            visibility_pct: 100.0,
            flags: NodeFlags {
                clickable: true,
                enabled: true,
                ..NodeFlags::default()
            },
            ..StructuredNode::default()
        }];
        let options = FormatOptions::new()
            .with_verbosity(Verbosity::Compact)
            .with_only(OnlyFilter::Clickable);
        let result = format_structured_nodes(&nodes, &options);
        assert_eq!(result.element_count, 1);
        assert_eq!(result.elements, "[1] Button \"Continue\" @60,40");
    }

    #[test]
    fn secret_registry_masks_canonically_equivalent_unicode_without_renormalizing_unrelated_text() {
        let mut composed_secrets = SecretRegistry::new();
        assert!(composed_secrets.record_secret_write("u1", "caf\u{00E9}"));
        let unrelated_nfd = "re\u{0301}sume\u{0301}";
        let input = format!("{unrelated_nfd} cafe\u{0301} \u{1112}\u{1161}\u{11AB}");
        let masked = composed_secrets.mask_typed_secrets(&input);
        assert_eq!(
            masked,
            format!("{unrelated_nfd} [secret] \u{1112}\u{1161}\u{11AB}")
        );

        let mut decomposed_secrets = SecretRegistry::new();
        assert!(decomposed_secrets.record_secret_write("u2", "cafe\u{0301}"));
        let input_nfc = "r\u{00E9}sum\u{00E9} caf\u{00E9} done";
        assert_eq!(
            decomposed_secrets.mask_typed_secrets(input_nfc),
            "r\u{00E9}sum\u{00E9} [secret] done"
        );

        let mut hangul_syllables = SecretRegistry::new();
        assert!(hangul_syllables.record_secret_write("u3", "\u{D55C}\u{AE00}"));
        let jamo = "\u{1112}\u{1161}\u{11AB}\u{1100}\u{1173}\u{11AF}";
        assert_eq!(
            hangul_syllables.mask_typed_secrets(&format!("pre {jamo} re\u{0301}sume\u{0301}")),
            "pre [secret] re\u{0301}sume\u{0301}"
        );

        let mut hangul_jamo = SecretRegistry::new();
        assert!(hangul_jamo.record_secret_write("u4", jamo));
        assert_eq!(
            hangul_jamo.mask_typed_secrets("pre \u{D55C}\u{AE00} post"),
            "pre [secret] post"
        );

        assert_eq!(
            hangul_syllables
                .mask_typed_secrets(unrelated_nfd)
                .as_bytes(),
            unrelated_nfd.as_bytes()
        );
    }

    #[test]
    fn secret_registry_masks_literal_matches_before_combining_marks() {
        let mut secrets = SecretRegistry::new();
        assert!(secrets.record_secret_write("u1", "abc"));
        assert_eq!(
            secrets.mask_typed_secrets("abc\u{0301}"),
            "[secret]\u{0301}"
        );

        let mut cafe_secrets = SecretRegistry::new();
        assert!(cafe_secrets.record_secret_write("u2", "cafe"));
        assert_eq!(
            cafe_secrets.mask_typed_secrets("cafe\u{0301}"),
            "[secret]\u{0301}"
        );

        let mut pass_secrets = SecretRegistry::new();
        assert!(pass_secrets.record_secret_write("u3", "pass"));
        assert_eq!(
            pass_secrets.mask_typed_secrets("prefix pass\u{0301} suffix"),
            "prefix [secret]\u{0301} suffix"
        );
    }

    #[test]
    fn secret_registry_coalesces_adjacent_and_overlapping_literal_and_canonical_matches() {
        let mut overlapping = SecretRegistry::new();
        assert!(overlapping.record_secret_write("u1", "abc"));
        assert!(overlapping.record_secret_write("u2", "\u{0107}"));
        assert_eq!(overlapping.mask_typed_secrets("abc\u{0301}"), "[secret]");

        let mut nested = SecretRegistry::new();
        assert!(nested.record_secret_write("u1", "cafe"));
        assert!(nested.record_secret_write("u2", "caf\u{00E9}"));
        assert_eq!(
            nested.mask_typed_secrets("re\u{0301}sume\u{0301} cafe\u{0301} ok"),
            "re\u{0301}sume\u{0301} [secret] ok"
        );

        let mut adjacent = SecretRegistry::new();
        assert!(adjacent.record_secret_write("u1", "abc"));
        assert!(adjacent.record_secret_write("u2", "caf\u{00E9}"));
        assert_eq!(
            adjacent.mask_typed_secrets("abccafe\u{0301}"),
            "[secret][secret]"
        );
    }

    #[test]
    fn snapshot_node_default_matches_serde_default() {
        let from_rust = SnapshotNode {
            element_type: "Button".to_owned(),
            ..SnapshotNode::default()
        };
        let from_json: SnapshotNode =
            serde_json::from_str(r#"{"element_type":"Button"}"#).expect("valid snapshot node");
        assert_eq!(from_rust, from_json);
        assert!(from_rust.is_enabled);

        let root = SnapshotNode {
            element_type: "Application".to_owned(),
            frame: Rect {
                x: 0.0,
                y: 0.0,
                width: 390.0,
                height: 844.0,
            },
            children: vec![SnapshotNode {
                element_type: "Button".to_owned(),
                label: Some("OK".to_owned()),
                frame: Rect {
                    x: 10.0,
                    y: 20.0,
                    width: 80.0,
                    height: 44.0,
                },
                ..SnapshotNode::default()
            }],
            ..SnapshotNode::default()
        };
        let walked = compress_tree(&root, false, &SecretRegistry::new());
        assert!(!walked.text.contains("Disabled"));
    }

    #[test]
    fn format_structured_nodes_json_rejects_blank_non_none_options() {
        assert!(format_structured_nodes_json("[]", None).is_ok());
        assert!(format_structured_nodes_json("[]", Some("{}")).is_ok());
        assert!(format_structured_nodes_json("[]", Some("")).is_err());
        assert!(format_structured_nodes_json("[]", Some("   \t\n")).is_err());
    }
}
