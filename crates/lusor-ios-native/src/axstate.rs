//! Decode `axAuditDaemon.remoteAXService` tree dumps
//! (`processDataFromRemoteDevice:` payloads, NSKeyedArchive of
//! `AXPTranslatorResponse`) and render them in the Lusor `/state` wire shape:
//! `{a11y_tree, phone_state, device_context}`, one element per line as
//! `Type, {{x, y}, {w, h}}, identifier: '…', label: '…', placeholderValue: '…', value: …`.

use std::collections::{BTreeMap, HashMap, HashSet};

use plist::Value;

const ATTR_LABEL: &str = "3";
const ATTR_CHILDREN: &str = "9";
const ATTR_FRAME: &str = "21";
const ATTR_IDENT: &str = "25";
const ATTR_ENABLED: &str = "31";
const ATTR_DESC: &str = "33";
const ATTR_VISIBLE: &str = "32";
const ATTR_PLACEHOLDER: &str = "42";
const ATTR_FRAME_SCREEN: &str = "48";
const ATTR_VALUE: &str = "64";
const ATTR_TRAITS: &str = "77";
const ATTR_ROLE_DESC: &str = "78";

/// UIAccessibilityTraits' private kAXIsEditingTrait: the text input holding
/// keyboard focus.
const TRAIT_IS_EDITING: i128 = 0x20_0000;

pub const DUMP_INITIAL: &str = "AXPTreeDumpTypeInitialDump";
pub const DUMP_ADDITIONAL: &str = "AXPTreeDumpTypeAdditionalData";

#[derive(Clone, Debug, PartialEq)]
pub enum AxV {
    Null,
    S(String),
    I(i128),
    B(bool),
    R(f64),
    D(Vec<u8>),
    L(Vec<AxV>),
    M(BTreeMap<String, AxV>),
    /// AXPTranslationObject: (objectID, pid)
    E(u64, i64),
}

impl AxV {
    fn text(&self) -> String {
        match self {
            AxV::S(s) => s.clone(),
            AxV::I(i) => i.to_string(),
            AxV::R(r) => r.to_string(),
            AxV::B(b) => (if *b { "1" } else { "0" }).into(),
            AxV::L(l) => l
                .iter()
                .map(|x| x.text())
                .find(|s| !s.is_empty())
                .unwrap_or_default(),
            _ => String::new(),
        }
    }
    fn is_null(&self) -> bool {
        matches!(self, AxV::Null)
    }
}

struct Archive {
    objs: Vec<Value>,
    /// Node budget: a pathological archive (shared sub-objects) cannot
    /// make decoding exponential.
    budget: std::cell::Cell<usize>,
}

impl Archive {
    fn class_name(&self, d: &plist::Dictionary) -> Option<&str> {
        let idx = match d.get("$class")? {
            Value::Uid(u) => u.get() as usize,
            _ => return None,
        };
        self.objs
            .get(idx)?
            .as_dictionary()?
            .get("$classname")?
            .as_string()
    }

    fn val(&self, v: &Value, depth: usize) -> AxV {
        if depth > 12 || self.budget.get() == 0 {
            return AxV::Null;
        }
        self.budget.set(self.budget.get() - 1);
        match v {
            Value::Uid(u) => match self.objs.get(u.get() as usize) {
                Some(o) => self.val(o, depth + 1),
                None => AxV::Null,
            },
            Value::String(s) if s == "$null" => AxV::Null,
            Value::String(s) => AxV::S(s.clone()),
            Value::Integer(i) => AxV::I(
                i.as_signed()
                    .map(i128::from)
                    .or(i.as_unsigned().map(i128::from))
                    .unwrap_or(0),
            ),
            Value::Boolean(b) => AxV::B(*b),
            Value::Real(r) => AxV::R(*r),
            Value::Data(d) => AxV::D(d.clone()),
            Value::Array(a) => AxV::L(a.iter().map(|x| self.val(x, depth + 1)).collect()),
            Value::Dictionary(d) => {
                let name = self.class_name(d).unwrap_or("");
                let get = |k: &str| {
                    d.get(k)
                        .map(|x| self.val(x, depth + 1))
                        .unwrap_or(AxV::Null)
                };
                if name == "AXPTranslationObject" {
                    let oid = match get("objectID") {
                        AxV::I(i) => i as u64,
                        _ => return AxV::Null,
                    };
                    let pid = match get("pid") {
                        AxV::I(i) => i as i64,
                        _ => 0,
                    };
                    AxV::E(oid, pid)
                } else if name == "NSValue" {
                    get("NS.rectval")
                } else if name.contains("String") {
                    let s = get("NS.string");
                    if s.is_null() { get("NSString") } else { s }
                } else if name.contains("Array") {
                    match d.get("NS.objects") {
                        Some(Value::Array(a)) => {
                            AxV::L(a.iter().map(|x| self.val(x, depth + 1)).collect())
                        }
                        _ => AxV::L(vec![]),
                    }
                } else if name.contains("Data") {
                    get("NS.data")
                } else if name == "NSDictionary" || name == "NSMutableDictionary" {
                    let (Some(Value::Array(ks)), Some(Value::Array(vs))) =
                        (d.get("NS.keys"), d.get("NS.objects"))
                    else {
                        return AxV::M(BTreeMap::new());
                    };
                    AxV::M(
                        ks.iter()
                            .zip(vs)
                            .map(|(k, x)| (self.val(k, depth + 1).text(), self.val(x, depth + 1)))
                            .collect(),
                    )
                } else {
                    AxV::Null
                }
            }
            _ => AxV::Null,
        }
    }

    fn responses(&self) -> impl Iterator<Item = &plist::Dictionary> {
        self.objs
            .iter()
            .filter_map(|o| o.as_dictionary())
            .filter(|d| self.class_name(d) == Some("AXPTranslatorResponse"))
    }
}

/// Parse one payload; unwraps NSData/NSMutableData wrappers (up to 4 deep).
fn archive_of(payload: &[u8]) -> Option<Archive> {
    let mut bytes = payload.to_vec();
    for _ in 0..5 {
        let v = Value::from_reader(std::io::Cursor::new(&bytes)).ok()?;
        let objs = v.as_dictionary()?.get("$objects")?.as_array()?.clone();
        let a = Archive {
            objs,
            budget: std::cell::Cell::new(2_000_000),
        };
        if a.responses().next().is_some() {
            return Some(a);
        }
        let inner = a
            .objs
            .iter()
            .filter_map(|o| o.as_dictionary())
            .find_map(|d| {
                d.get("NS.data")
                    .and_then(|x| x.as_data())
                    .map(|x| x.to_vec())
            });
        bytes = inner?;
    }
    None
}

#[derive(Clone, Debug)]
pub struct AxElem {
    pub oid: u64,
    pub pid: i64,
    pub attrs: BTreeMap<String, AxV>,
}

impl AxElem {
    fn s(&self, k: &str) -> String {
        self.attrs.get(k).map(|v| v.text()).unwrap_or_default()
    }
    pub fn label(&self) -> String {
        self.s(ATTR_LABEL)
    }
    pub fn frame(&self) -> Option<(f64, f64, f64, f64)> {
        parse_rect(&self.s(ATTR_FRAME_SCREEN)).or_else(|| parse_rect(&self.s(ATTR_FRAME)))
    }
    fn roles(&self) -> Vec<String> {
        match self.attrs.get(ATTR_ROLE_DESC) {
            Some(AxV::L(l)) => l
                .iter()
                .map(|x| x.text())
                .filter(|s| !s.is_empty())
                .collect(),
            Some(v) => vec![v.text()]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect(),
            None => vec![],
        }
    }
    fn children(&self) -> Vec<u64> {
        match self.attrs.get(ATTR_CHILDREN) {
            Some(AxV::L(l)) => l
                .iter()
                .filter_map(|x| if let AxV::E(o, _) = x { Some(*o) } else { None })
                .collect(),
            _ => vec![],
        }
    }
    fn enabled(&self) -> bool {
        !matches!(
            self.attrs.get(ATTR_ENABLED),
            Some(AxV::B(false)) | Some(AxV::I(0))
        )
    }
    fn editing(&self) -> bool {
        matches!(self.attrs.get(ATTR_TRAITS), Some(AxV::I(t)) if t & TRAIT_IS_EDITING != 0)
    }
}

/// Parse `{{x, y}, {w, h}}`.
pub fn parse_rect(s: &str) -> Option<(f64, f64, f64, f64)> {
    let nums: Vec<f64> = s
        .split(|c: char| {
            !(c.is_ascii_digit() || c == '.' || c == '-' || c == 'e' || c == 'E' || c == '+')
        })
        .filter(|t| !t.is_empty())
        .filter_map(|t| t.parse().ok())
        .collect();
    if nums.len() == 4 && s.contains('{') {
        Some((nums[0], nums[1], nums[2], nums[3]))
    } else {
        None
    }
}

fn merge(base: &mut BTreeMap<String, AxV>, extra: BTreeMap<String, AxV>) {
    for (k, v) in extra {
        if !v.is_null() {
            base.insert(k, v);
        }
    }
}

/// Decode a sequence of payloads as one dump, keeping only the latest
/// complete round (a new InitialDump after AdditionalData starts over).
pub fn decode(payloads: &[Vec<u8>]) -> Vec<AxElem> {
    let mut order: Vec<u64> = vec![];
    let mut els: HashMap<u64, AxElem> = HashMap::new();
    let mut filled = false;
    for p in payloads {
        let Some(a) = archive_of(p) else { continue };
        let mut kind = String::new();
        let mut parsed: Vec<AxElem> = vec![];
        for r in a.responses() {
            let data = r
                .get("resultData")
                .map(|x| a.val(x, 0))
                .unwrap_or(AxV::Null);
            let AxV::M(data) = data else { continue };
            if let Some(t) = data.get("treeDumpType") {
                kind = t.text();
            }
            if r.get("attribute").map(|x| a.val(x, 0).text()).as_deref() != Some("0") {
                continue;
            }
            let Some(AxV::E(oid, pid)) = r.get("associatedTranslationObject").map(|x| a.val(x, 0))
            else {
                continue;
            };
            if data.len() > 20 && data.values().all(|v| matches!(v, AxV::B(_))) {
                continue;
            }
            parsed.push(AxElem {
                oid,
                pid,
                attrs: data,
            });
        }
        if kind == DUMP_INITIAL && filled {
            els.clear();
            order.clear();
            filled = false;
        }
        if kind == DUMP_ADDITIONAL {
            filled = true;
        }
        for e in parsed {
            match els.get_mut(&e.oid) {
                Some(old) => {
                    if e.pid != 0 {
                        old.pid = e.pid;
                    }
                    merge(&mut old.attrs, e.attrs);
                }
                None => {
                    order.push(e.oid);
                    els.insert(e.oid, e);
                }
            }
        }
    }
    order.into_iter().filter_map(|o| els.remove(&o)).collect()
}

/// XCUIElementType short name, as FBElementTypeTransformer prints it.
fn element_type(e: &AxElem, is_root: bool) -> &'static str {
    if is_root {
        return "Application";
    }
    let roles = e.roles();
    let has = |r: &str| roles.iter().any(|x| x.eq_ignore_ascii_case(r));
    if has("Toggle") || has("Switch") {
        "Switch"
    } else if has("Secure Text Field") {
        "SecureTextField"
    } else if has("Search Field") {
        "SearchField"
    } else if has("Text Field") || has("Text Area") || has("Text View") {
        "TextField"
    } else if has("Link") {
        "Link"
    } else if has("Button") || has("Tab") || has("Back Button") {
        "Button"
    } else if has("Adjustable") {
        "Slider"
    } else if has("Image") {
        "Image"
    } else if has("Key") || has("Keyboard Key") {
        "Key"
    } else if !e.label().is_empty() || !e.s(ATTR_VALUE).is_empty() {
        "StaticText"
    } else {
        "Other"
    }
}

fn one_line(s: &str) -> String {
    s.replace(['\n', '\r'], " ").replace('\'', "\u{2019}")
}

pub struct Rendered {
    pub tree: String,
    pub app_label: String,
    #[allow(dead_code)]
    pub app_pid: i64,
    pub screen: (f64, f64),
    pub lines: usize,
    pub keyboard: bool,
    /// `phone_state.focusedElement`: the one editable element with keyboard
    /// focus, `None` when none or several claim it.
    pub focused: Option<serde_json::Value>,
}

#[derive(Default)]
struct Walk {
    seen: HashSet<u64>,
    out: Vec<String>,
    keyboard: bool,
    focused: Vec<serde_json::Value>,
}

/// Render elements as the Lusor `a11y_tree` text. The root (an element no
/// other element lists as a child, preferring the full-screen one) is the
/// Application line without a frame; the rest follow in child order.
pub fn render(els: &[AxElem]) -> Rendered {
    let by: HashMap<u64, &AxElem> = els.iter().map(|e| (e.oid, e)).collect();
    let child_ids: HashSet<u64> = els.iter().flat_map(|e| e.children()).collect();
    let mut roots: Vec<&AxElem> = els.iter().filter(|e| !child_ids.contains(&e.oid)).collect();
    roots.sort_by(|a, b| {
        let area = |e: &AxElem| e.frame().map(|f| f.2 * f.3).unwrap_or(0.0);
        area(b)
            .partial_cmp(&area(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let app = roots.first().copied();
    let screen = app
        .and_then(|a| a.frame())
        .map(|f| (f.2, f.3))
        .unwrap_or((0.0, 0.0));
    let mut w = Walk::default();
    fn walk(e: &AxElem, depth: usize, root: bool, by: &HashMap<u64, &AxElem>, w: &mut Walk) {
        if !w.seen.insert(e.oid) {
            return;
        }
        let visible = root || !matches!(e.attrs.get(ATTR_VISIBLE), Some(AxV::B(false)));
        if !visible {
            for c in e.children() {
                if let Some(ch) = by.get(&c) {
                    walk(ch, depth, false, by, w);
                }
            }
            return;
        }
        let ty = element_type(e, root);
        if ty == "Key" {
            w.keyboard = true;
        }
        let mut line = format!("{}{}", " ".repeat(2 * depth), ty);
        if !root && let Some((x, y, w, h)) = e.frame() {
            line.push_str(&format!(", {{{{{x:.1}, {y:.1}}}, {{{w:.1}, {h:.1}}}}}"));
        }
        let ident = one_line(&e.s(ATTR_IDENT));
        let label = one_line(&e.label());
        let ph = one_line(&e.s(ATTR_PLACEHOLDER));
        let mut value = one_line(&e.s(ATTR_VALUE));
        if ty == "SecureTextField" && !value.is_empty() {
            value = "[secure]".into();
        }
        let desc = one_line(&e.s(ATTR_DESC));
        if !ident.is_empty() {
            line.push_str(&format!(", identifier: '{ident}'"));
        }
        if !label.is_empty() {
            line.push_str(&format!(", label: '{label}'"));
        } else if !desc.is_empty() {
            line.push_str(&format!(", label: '{desc}'"));
        }
        if !ph.is_empty() && ph != label {
            line.push_str(&format!(", placeholderValue: '{ph}'"));
        }
        if !value.is_empty() {
            line.push_str(&format!(", value: {value}"));
        }
        if e.roles().iter().any(|r| r == "Selected") {
            line.push_str(", Selected");
        }
        if !e.enabled() {
            line.push_str(", Disabled");
        }
        if e.editing() {
            line.push_str(", Keyboard Focused");
            {
                let raw = e.s(ATTR_VALUE);
                let text = if ty == "SecureTextField" && !raw.is_empty() {
                    "[secure]".to_string()
                } else {
                    raw
                };
                let frame = e.frame().map(|(x, y, width, height)| {
                    serde_json::json!({ "x": x, "y": y, "width": width, "height": height })
                });
                w.focused.push(serde_json::json!({
                    "text": text,
                    "className": ty,
                    "resourceId": e.s(ATTR_IDENT),
                    "frame": frame,
                }));
            }
        }
        w.out.push(line);
        for c in e.children() {
            if let Some(ch) = by.get(&c) {
                walk(ch, depth + 1, false, by, w);
            }
        }
    }
    if let Some(a) = app {
        walk(a, 0, true, &by, &mut w);
    }
    for e in els {
        if !w.seen.contains(&e.oid) {
            walk(e, 1, false, &by, &mut w);
        }
    }
    Rendered {
        lines: w.out.len(),
        tree: w.out.join("\n"),
        app_label: app.map(|a| a.label()).unwrap_or_default(),
        app_pid: app.map(|a| a.pid).unwrap_or(0),
        screen,
        keyboard: w.keyboard,
        focused: if w.focused.len() == 1 {
            w.focused.pop()
        } else {
            None
        },
    }
}

/// The Lusor `/state` payload. `package` is resolved by the caller (pid →
/// bundle id via appservice).
pub fn state_json(r: &Rendered, package: &str, metrics: serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "a11y_tree": r.tree,
        "phone_state": {
            "currentApp": r.app_label,
            "packageName": package,
            "keyboardVisible": r.keyboard,
            "isEditable": r.focused.is_some(),
            "focusedElement": r.focused.clone().unwrap_or(serde_json::Value::Null),
        },
        "device_context": {
            "screen_bounds": { "width": r.screen.0.round() as i64, "height": r.screen.1.round() as i64 },
        },
        "metrics": metrics,
    })
}
