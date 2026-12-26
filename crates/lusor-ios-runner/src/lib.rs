#![doc = include_str!("../README.md")]
#![deny(unsafe_code)]

pub mod compressed_tree;
pub mod denylist;
pub mod ffi;
pub mod payload;
pub mod settings;
pub mod state_builder;

pub use compressed_tree::{
    compress_tree, format_structured_nodes, format_structured_nodes_json, is_interactive_type,
    is_scroll_container_type, single_line, CompressedTreeResult, Rect, ScrollContainerInfo,
    SecretRegistry, SnapshotNode, SCROLL_CONTAINER_COLLECT_MAX, SECRET_REGISTRY_MAX,
};
pub use denylist::{
    denied_route_message, is_acting_route, is_focus_preserving_route, is_input_free_route,
    is_route_allowed, is_verb_allowed, route_policy, validate_field, validate_text, validate_verb,
    DenylistError, RoutePolicy, ACTING_ROUTES, ALLOWED_ROUTES, FOCUS_PRESERVING_ROUTES,
    INPUT_FREE_ROUTES,
};
pub use lusor_format::{
    format_elements, Bounds, FormatOptions, FormatResult, InteractiveElement, NodeFlags,
    OnlyFilter, StructuredNode, Verbosity,
};
pub use payload::{
    error_message, error_message_json, json_payload, ok_message, ok_message_json, raw_data,
    HttpResponsePayload,
};
pub use settings::{
    ActiveSettings, SettingSpec, SettingsError, SettingsStore, EXCLUDABLE_ATTRIBUTES,
    EXCLUSION_CANDIDATES_KEY, EXCLUSION_CANDIDATES_MAX, SETTINGS_VERSION_MAX, SETTING_SPECS,
};
pub use state_builder::{
    build_degraded_state_payload, build_scroll_area, build_state_payload, content_ends_at,
    content_past_edges, is_plausible_scroll_span, span_claims_one_edge, span_may_be_borrowed,
    DegradedStatePayload, DeviceContext, FocusedElementState, PhoneState, ScreenBounds, ScrollArea,
    ScrollFrame, ScrollReadMeasurement, StateMetrics, StatePayload, StatePayloadInput, StateTiming,
    FALLBACK_SCREEN_HEIGHT, FALLBACK_SCREEN_WIDTH, SCROLL_EDGE_TOLERANCE, SNAPSHOT_VALUE_CUT_BYTES,
};
