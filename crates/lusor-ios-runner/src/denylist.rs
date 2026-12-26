//! Endpoint allowlist and denylist helpers for the iOS runner.
//!
//! Wraps `shared-adb-lib` for verb, command-field, and typed-text screening,
//! and mirrors the positively-defined HTTP route allowlist from the iOS runner
//! gate.

#![forbid(unsafe_code)]

use std::fmt;

/// Positively-defined `(VERB /path)` routes allowed on the iOS runner HTTP server.
pub const ALLOWED_ROUTES: &[&str] = &[
    "POST /gestures/tap",
    "POST /gestures/swipe",
    "POST /gestures/longPress",
    "POST /gestures/drag",
    "POST /inputs/type",
    "POST /inputs/secret",
    "POST /inputs/launch",
    "POST /inputs/kill",
    "POST /inputs/key",
    "POST /inputs/set_value",
    "GET /vision/screenshot",
    "POST /vision/screenshot",
    "GET /vision/a11y",
    "POST /vision/a11y",
    "GET /state",
    "POST /state",
    "POST /list/rows",
    "POST /list/open",
    "POST /list/scroll_to",
    "POST /nav/back",
    "GET /device/clock",
    "POST /device/clock",
    "POST /wda/getPasteboard",
    "POST /wda/setPasteboard",
    "POST /driver/settings",
    "GET /status",
    "POST /stream/start",
    "POST /stream/stop",
    "GET /stream",
    "GET /stream/clock",
    "POST /stream/screenshot/start",
    "POST /stream/screenshot/stop",
    "GET /stream/screenshot",
];

/// Allowlisted routes that cannot move keyboard focus.
pub const FOCUS_PRESERVING_ROUTES: &[&str] = &[
    "POST /inputs/type",
    "POST /inputs/key",
    "GET /vision/screenshot",
    "POST /vision/screenshot",
    "GET /vision/a11y",
    "POST /vision/a11y",
    "GET /state",
    "POST /state",
    "GET /device/clock",
    "POST /device/clock",
    "POST /driver/settings",
    "GET /status",
    "GET /stream",
    "GET /stream/clock",
    "GET /stream/screenshot",
];

/// Allowlisted routes that send no input of their own (or record their own input).
pub const INPUT_FREE_ROUTES: &[&str] = &[
    "GET /vision/screenshot",
    "POST /vision/screenshot",
    "GET /vision/a11y",
    "POST /vision/a11y",
    "GET /state",
    "POST /state",
    "GET /device/clock",
    "POST /device/clock",
    "GET /status",
    "GET /stream",
    "GET /stream/clock",
    "GET /stream/screenshot",
    "POST /list/rows",
    "POST /list/open",
    "POST /nav/back",
];

/// Allowlisted routes that perform UI actions and require a restored AX timeout.
pub const ACTING_ROUTES: &[&str] = &[
    "POST /gestures/tap",
    "POST /gestures/swipe",
    "POST /gestures/longPress",
    "POST /gestures/drag",
    "POST /inputs/type",
    "POST /inputs/secret",
    "POST /inputs/launch",
    "POST /inputs/kill",
    "POST /inputs/key",
    "POST /inputs/set_value",
    "POST /list/rows",
    "POST /list/open",
    "POST /list/scroll_to",
    "POST /nav/back",
];

const IOS_ALLOWED_VERBS: &[&str] = &[
    "tap",
    "swipe",
    "type",
    "launch",
    "state",
    "screenshot",
    "key",
    "back",
];

/// Policy classification for an HTTP `(verb, path)` route.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RoutePolicy {
    /// Whether the route is in the endpoint allowlist.
    pub allowed: bool,
    /// Whether the route may change UI focus (false for focus-preserving routes).
    pub changes_ui: bool,
    /// Whether the route counts as sending input (false for input-free routes).
    pub sends_input: bool,
    /// Whether the route performs an action that requires a restored AX timeout.
    pub is_acting: bool,
}

/// Denylist validation failure returned by [`validate_verb`], [`validate_field`],
/// and [`validate_text`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DenylistError {
    /// Human-readable reason for the denial.
    pub reason: String,
}

impl fmt::Display for DenylistError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.reason)
    }
}

impl std::error::Error for DenylistError {}

fn matches_route_list(list: &[&str], verb: &str, path: &str) -> bool {
    if verb.is_empty() || path.is_empty() {
        return false;
    }
    list.iter().any(|entry| {
        entry
            .strip_prefix(verb)
            .and_then(|rest| rest.strip_prefix(' '))
            == Some(path)
    })
}

/// Returns `true` when `(verb, path)` is in the positively-defined endpoint allowlist.
/// Fails closed on empty inputs.
#[must_use]
pub fn is_route_allowed(verb: &str, path: &str) -> bool {
    matches_route_list(ALLOWED_ROUTES, verb, path)
}

/// Returns `true` when `(verb, path)` preserves keyboard focus.
#[must_use]
pub fn is_focus_preserving_route(verb: &str, path: &str) -> bool {
    matches_route_list(FOCUS_PRESERVING_ROUTES, verb, path)
}

/// Returns `true` when `(verb, path)` sends no input of its own.
#[must_use]
pub fn is_input_free_route(verb: &str, path: &str) -> bool {
    matches_route_list(INPUT_FREE_ROUTES, verb, path)
}

/// Returns `true` when `(verb, path)` is an acting route requiring a restored AX timeout.
#[must_use]
pub fn is_acting_route(verb: &str, path: &str) -> bool {
    matches_route_list(ACTING_ROUTES, verb, path)
}

/// Classifies an HTTP route across allowlist, focus, input, and acting sets.
#[must_use]
pub fn route_policy(verb: &str, path: &str) -> RoutePolicy {
    let allowed = is_route_allowed(verb, path);
    if !allowed {
        return RoutePolicy {
            allowed: false,
            changes_ui: false,
            sends_input: false,
            is_acting: false,
        };
    }
    RoutePolicy {
        allowed: true,
        changes_ui: !is_focus_preserving_route(verb, path),
        sends_input: !is_input_free_route(verb, path),
        is_acting: is_acting_route(verb, path),
    }
}

/// Formats the standard HTTP 403 policy-denial message for an unallowed route.
#[must_use]
pub fn denied_route_message(verb: Option<&str>, path: Option<&str>) -> String {
    let verb = verb.filter(|s| !s.is_empty()).unwrap_or("?");
    let path = path.filter(|s| !s.is_empty()).unwrap_or("?");
    format!("denied_by_policy: {verb} {path} is outside the Lusor endpoint allowlist")
}

/// Returns `true` when `verb` is in the positively-defined iOS verb set.
#[must_use]
pub fn is_verb_allowed(verb: &str) -> bool {
    let normalized = verb.trim().to_ascii_lowercase();
    IOS_ALLOWED_VERBS.contains(&normalized.as_str())
}

/// Validates `verb` against the positively-defined iOS verb set.
///
/// # Errors
///
/// Returns [`DenylistError`] when `verb` is empty or outside the allowed iOS verbs.
pub fn validate_verb(verb: &str) -> Result<(), DenylistError> {
    if is_verb_allowed(verb) {
        Ok(())
    } else {
        Err(DenylistError {
            reason: "not in the iOS verb set (tap/swipe/type/launch/state/screenshot/key/back)"
                .to_owned(),
        })
    }
}

/// Validates a command-shaped field (bundle identifier, rect string) through `shared-adb-lib`.
///
/// # Errors
///
/// Returns [`DenylistError`] when `shared-adb-lib` blocks the field.
pub fn validate_field(field: &str) -> Result<(), DenylistError> {
    shared_adb_lib::validate_command(field).map_err(|err| DenylistError { reason: err.reason })
}

/// Validates free text typed into the UI for transport safety (size limit and C0 controls)
/// through `shared-adb-lib`.
///
/// # Errors
///
/// Returns [`DenylistError`] when the payload exceeds 64 KiB or contains disallowed C0
/// control characters (including NUL).
pub fn validate_text(text: &str) -> Result<(), DenylistError> {
    shared_adb_lib::ios_ffi::validate_ios_text(text).map_err(|reason| DenylistError { reason })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_permits_lusor_routes_and_denies_session_routes() {
        assert!(is_route_allowed("POST", "/gestures/tap"));
        assert!(is_route_allowed("GET", "/status"));
        assert!(is_route_allowed("POST", "/driver/settings"));
        assert!(is_route_allowed("GET", "/stream/screenshot"));

        assert!(!is_route_allowed("POST", "/session"));
        assert!(!is_route_allowed("POST", "/session/abc/wda/tap"));
        assert!(!is_route_allowed("DELETE", "/gestures/tap"));
        assert!(!is_route_allowed("", "/state"));
        assert!(!is_route_allowed("GET", ""));
    }

    #[test]
    fn route_policy_classifies_reads_inputs_and_actions() {
        let state = route_policy("POST", "/state");
        assert!(state.allowed);
        assert!(!state.changes_ui);
        assert!(!state.sends_input);
        assert!(!state.is_acting);

        let tap = route_policy("POST", "/gestures/tap");
        assert!(tap.allowed);
        assert!(tap.changes_ui);
        assert!(tap.sends_input);
        assert!(tap.is_acting);

        let type_route = route_policy("POST", "/inputs/type");
        assert!(type_route.allowed);
        assert!(!type_route.changes_ui);
        assert!(type_route.sends_input);
        assert!(type_route.is_acting);

        let rows = route_policy("POST", "/list/rows");
        assert!(rows.allowed);
        assert!(rows.changes_ui);
        assert!(!rows.sends_input);
        assert!(rows.is_acting);

        let denied = route_policy("POST", "/session");
        assert!(!denied.allowed);
        assert!(!denied.changes_ui);
        assert!(!denied.sends_input);
        assert!(!denied.is_acting);
    }

    #[test]
    fn denied_route_message_formats_missing_components() {
        assert_eq!(
            denied_route_message(Some("POST"), Some("/session")),
            "denied_by_policy: POST /session is outside the Lusor endpoint allowlist"
        );
        assert_eq!(
            denied_route_message(None, Some("")),
            "denied_by_policy: ? ? is outside the Lusor endpoint allowlist"
        );
    }

    #[test]
    fn wraps_shared_adb_lib_validators() {
        assert!(validate_verb("tap").is_ok());
        assert!(validate_verb("  SWIPE ").is_ok());
        assert!(validate_verb("shell").is_err());

        assert!(validate_field("com.apple.Preferences").is_ok());
        assert!(validate_field("rm -rf /").is_err());
        assert!(validate_field("com.apple.Preferences$(id)").is_err());

        assert!(validate_text("hello $(world)\nline 2\t!").is_ok());
        assert!(validate_text("bad\0nul").is_err());
        assert!(validate_text("bad\x07bell").is_err());
    }
}
