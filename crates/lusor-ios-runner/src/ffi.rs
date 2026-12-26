//! C ABI entry points for the unified `lusor-ios-runner` static library.
//!
//! All `unsafe` code in this crate is isolated to this module. Fallible
//! `lusor_runner_*` `extern "C"` entry points catch panics via
//! [`std::panic::catch_unwind`] so Rust panics never unwind across the C FFI
//! boundary.
//!
//! This module also anchors all C ABI symbols from `shared-adb-lib` (`lusor_ios_*`)
//! and `lusor-broadcast-pipeline` (`lusor_broadcast_*`) so a single linked
//! `liblusor_ios_runner.a` archive exports the complete unified surface without
//! duplicate Rust `core`/`std` symbols.

#![allow(unsafe_code)]
#![deny(unsafe_op_in_unsafe_fn)]
#![deny(clippy::undocumented_unsafe_blocks)]

use std::ffi::{c_char, c_void, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::sync::{Mutex, OnceLock};

use crate::compressed_tree::{
    compress_tree, format_structured_nodes_json, SecretRegistry, SnapshotNode,
};
use crate::denylist::{
    denied_route_message, is_acting_route, is_focus_preserving_route, is_input_free_route,
    is_route_allowed,
};
use crate::payload::{error_message_json, ok_message_json};
use crate::settings::SettingsStore;
use crate::state_builder::{build_degraded_state_payload, build_state_payload, StatePayloadInput};

#[allow(dead_code)]
struct SymbolAnchor(*const c_void);

// SAFETY: `SymbolAnchor` only stores immutable function pointer addresses from static
// code sections; it is never dereferenced or mutated at runtime.
unsafe impl Sync for SymbolAnchor {}

/// Anchor table guaranteeing LTO and `staticlib` archiving retain all re-exported C
/// symbols from `shared-adb-lib` and `lusor-broadcast-pipeline` in `liblusor_ios_runner.a`.
#[used]
static REEXPORTED_C_SYMBOLS: [SymbolAnchor; 17] = [
    SymbolAnchor(shared_adb_lib::ios_ffi::lusor_ios_version as *const c_void),
    SymbolAnchor(shared_adb_lib::ios_ffi::lusor_ios_validate_verb as *const c_void),
    SymbolAnchor(shared_adb_lib::ios_ffi::lusor_ios_validate_field as *const c_void),
    SymbolAnchor(shared_adb_lib::ios_ffi::lusor_ios_validate_text as *const c_void),
    SymbolAnchor(shared_adb_lib::ios_ffi::lusor_ios_free_string as *const c_void),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_pipeline_abi_version as *const c_void),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_set_log_handler as *const c_void),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_pipeline_create as *const c_void),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_pipeline_destroy as *const c_void),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_loopback_relay_start as *const c_void),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_listen_address as *const c_void),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_pipeline_set_paused as *const c_void),
    SymbolAnchor(
        lusor_broadcast_pipeline::lusor_broadcast_pipeline_has_video_encoder as *const c_void,
    ),
    SymbolAnchor(
        lusor_broadcast_pipeline::lusor_broadcast_pipeline_set_video_bitrate as *const c_void,
    ),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_pipeline_push_video as *const c_void),
    SymbolAnchor(
        lusor_broadcast_pipeline::lusor_broadcast_pipeline_push_video_frame as *const c_void,
    ),
    SymbolAnchor(lusor_broadcast_pipeline::lusor_broadcast_pipeline_push_audio as *const c_void),
];

fn global_settings() -> &'static Mutex<SettingsStore> {
    static STORE: OnceLock<Mutex<SettingsStore>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(SettingsStore::new()))
}

fn global_secrets() -> &'static Mutex<SecretRegistry> {
    static REGISTRY: OnceLock<Mutex<SecretRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(SecretRegistry::new()))
}

/// # Safety
///
/// A non-null `ptr` must point to a valid NUL-terminated C string that remains
/// immutable for the lifetime `'a`.
unsafe fn cstr_to_str<'a>(ptr: *const c_char) -> Option<&'a str> {
    if ptr.is_null() {
        return None;
    }
    // SAFETY: `ptr` is non-null and the caller guarantees a valid NUL-terminated string.
    unsafe { CStr::from_ptr(ptr) }.to_str().ok()
}

fn string_into_raw(text: String) -> *mut c_char {
    let sanitized = if text.as_bytes().contains(&0) {
        text.replace('\0', "")
    } else {
        text
    };
    CString::new(sanitized).map_or(ptr::null_mut(), CString::into_raw)
}

/// # Safety
///
/// If `out` is non-null, it must point to an aligned, writable `*mut c_char` slot.
unsafe fn write_out_string(out: *mut *mut c_char, value: String) {
    if !out.is_null() {
        let raw = string_into_raw(value);
        // SAFETY: `out` is non-null and guaranteed writable and aligned by the caller.
        unsafe { out.write(raw) };
    }
}

/// Returns the static crate version string. Do not pass to [`lusor_runner_free_string`].
#[no_mangle]
pub extern "C" fn lusor_runner_version() -> *const c_char {
    concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr().cast()
}

/// Releases a heap-allocated string returned by any `lusor_runner_*` function. Null-safe.
///
/// # Safety
///
/// `s` must be null or an unchanged, uniquely owned pointer previously returned by a
/// `lusor_runner_*` function. Never pass [`lusor_runner_version`] or double-free.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_free_string(s: *mut c_char) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !s.is_null() {
            // SAFETY: Caller transfers ownership of a pointer created by `CString::into_raw`.
            drop(unsafe { CString::from_raw(s) });
        }
    }));
}

/// Returns `1` if `(verb, path)` is in the iOS runner endpoint allowlist, else `0`.
///
/// # Safety
///
/// Any non-null `verb` or `path` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_route_allowed(
    verb: *const c_char,
    path: *const c_char,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps non-null C strings valid for the duration of this call.
        let (Some(v), Some(p)) = (unsafe { cstr_to_str(verb) }, unsafe { cstr_to_str(path) })
        else {
            return 0;
        };
        i32::from(is_route_allowed(v, p))
    }))
    .unwrap_or(0)
}

/// Returns `1` if `(verb, path)` preserves keyboard focus, else `0`.
///
/// # Safety
///
/// Any non-null `verb` or `path` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_route_preserves_focus(
    verb: *const c_char,
    path: *const c_char,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps non-null C strings valid for the duration of this call.
        let (Some(v), Some(p)) = (unsafe { cstr_to_str(verb) }, unsafe { cstr_to_str(path) })
        else {
            return 0;
        };
        i32::from(is_focus_preserving_route(v, p))
    }))
    .unwrap_or(0)
}

/// Returns `1` if `(verb, path)` sends no input of its own, else `0`.
///
/// # Safety
///
/// Any non-null `verb` or `path` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_route_is_input_free(
    verb: *const c_char,
    path: *const c_char,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps non-null C strings valid for the duration of this call.
        let (Some(v), Some(p)) = (unsafe { cstr_to_str(verb) }, unsafe { cstr_to_str(path) })
        else {
            return 0;
        };
        i32::from(is_input_free_route(v, p))
    }))
    .unwrap_or(0)
}

/// Returns `1` if `(verb, path)` is an acting route requiring a restored AX timeout, else `0`.
///
/// # Safety
///
/// Any non-null `verb` or `path` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_route_is_acting(
    verb: *const c_char,
    path: *const c_char,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps non-null C strings valid for the duration of this call.
        let (Some(v), Some(p)) = (unsafe { cstr_to_str(verb) }, unsafe { cstr_to_str(path) })
        else {
            return 0;
        };
        i32::from(is_acting_route(v, p))
    }))
    .unwrap_or(0)
}

/// Returns a heap-allocated `{"error":"denied_by_policy: ..."}` JSON string for a denied route.
/// Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// Any non-null `verb` or `path` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_route_denied_json(
    verb: *const c_char,
    path: *const c_char,
) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps non-null C strings valid for the duration of this call.
        let v = unsafe { cstr_to_str(verb) };
        // SAFETY: Caller keeps non-null C strings valid for the duration of this call.
        let p = unsafe { cstr_to_str(path) };
        let message = denied_route_message(v, p);
        string_into_raw(error_message_json(&message))
    }))
    .unwrap_or(ptr::null_mut())
}

/// Applies a `POST /driver/settings` JSON request to the process-wide settings store.
///
/// Returns HTTP `200` on success (writing `{"version":...,"values":{...}}` to
/// `response_json_out`), `400` on validation failure (writing `{"error":"..."}`), or `500`
/// on internal error. Caller must free `*response_json_out` with [`lusor_runner_free_string`].
///
/// # Safety
///
/// A non-null `request_json` must point to a valid NUL-terminated C string.
/// A non-null `response_json_out` must point to an aligned, writable `*mut c_char` slot.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_settings_apply(
    request_json: *const c_char,
    response_json_out: *mut *mut c_char,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `request_json` valid for this call.
        let Some(raw) = (unsafe { cstr_to_str(request_json) }) else {
            // SAFETY: Caller guarantees `response_json_out` is writable when non-null.
            unsafe {
                write_out_string(
                    response_json_out,
                    error_message_json("invalid_param: body must be valid UTF-8 JSON"),
                );
            }
            return 400;
        };
        let mut store = global_settings()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match store.apply_json(raw) {
            Ok(active) => {
                if let Ok(json) = serde_json::to_string(&active) {
                    // SAFETY: Caller guarantees `response_json_out` is writable when non-null.
                    unsafe { write_out_string(response_json_out, json) };
                    200
                } else {
                    // SAFETY: Caller guarantees `response_json_out` is writable when non-null.
                    unsafe {
                        write_out_string(
                            response_json_out,
                            error_message_json("internal_error: response serialization failed"),
                        );
                    }
                    500
                }
            }
            Err(err) => {
                // SAFETY: Caller guarantees `response_json_out` is writable when non-null.
                unsafe { write_out_string(response_json_out, error_message_json(&err.message)) };
                400
            }
        }
    }))
    .unwrap_or(500)
}

/// Returns the active settings JSON (`{"version":...,"values":{...}}`).
/// Free with [`lusor_runner_free_string`].
#[no_mangle]
pub extern "C" fn lusor_runner_settings_active_json() -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        let store = global_settings()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let active = store.active_settings();
        serde_json::to_string(&active).map_or(ptr::null_mut(), string_into_raw)
    }))
    .unwrap_or(ptr::null_mut())
}

/// Reads the active numeric value of setting `key` into `value_out`.
/// Returns `1` when `key` is a known numeric setting, `0` otherwise.
///
/// # Safety
///
/// A non-null `key` must point to a valid NUL-terminated C string.
/// A non-null `value_out` must point to an aligned, writable `f64`.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_settings_get(key: *const c_char, value_out: *mut f64) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `key` valid for this call.
        let Some(key) = (unsafe { cstr_to_str(key) }) else {
            return 0;
        };
        let store = global_settings()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(val) = store.value(key) else {
            return 0;
        };
        if !value_out.is_null() {
            // SAFETY: Caller guarantees `value_out` is aligned and writable when non-null.
            unsafe { value_out.write(val) };
        }
        1
    }))
    .unwrap_or(0)
}

/// Returns the current settings generation counter.
#[no_mangle]
pub extern "C" fn lusor_runner_settings_generation() -> u64 {
    catch_unwind(AssertUnwindSafe(|| {
        let store = global_settings()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        store.generation()
    }))
    .unwrap_or(0)
}

/// Resets the process-wide settings store back to defaults.
#[no_mangle]
pub extern "C" fn lusor_runner_settings_reset() {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let mut store = global_settings()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *store = SettingsStore::new();
    }));
}

/// Records a secret write for element `uid` and typed `value` in the process-wide registry.
/// Returns `1` if recorded, `0` if invalid or registry is full.
///
/// # Safety
///
/// Non-null `uid` and `value` pointers must point to valid NUL-terminated C strings.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_secret_record(
    uid: *const c_char,
    value: *const c_char,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps non-null C strings valid for this call.
        let (Some(uid), Some(value)) = (unsafe { cstr_to_str(uid) }, unsafe { cstr_to_str(value) })
        else {
            return 0;
        };
        let mut registry = global_secrets()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        i32::from(registry.record_secret_write(uid, value))
    }))
    .unwrap_or(0)
}

/// Returns `1` when any element UID is tainted in the process-wide secret registry, else `0`.
#[no_mangle]
pub extern "C" fn lusor_runner_secret_has_targets() -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        let registry = global_secrets()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        i32::from(registry.has_secret_targets())
    }))
    .unwrap_or(0)
}

/// Masks every recorded secret value in `raw` with `[secret]`.
/// Returns `NULL` on null/non-UTF-8 input. Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// A non-null `raw` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_secret_mask(raw: *const c_char) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `raw` valid for this call.
        let Some(raw) = (unsafe { cstr_to_str(raw) }) else {
            return ptr::null_mut();
        };
        let registry = global_secrets()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        string_into_raw(registry.mask_typed_secrets(raw))
    }))
    .unwrap_or(ptr::null_mut())
}

/// Releases a heap-allocated byte buffer returned by [`lusor_runner_secret_mask_utf8`].
/// Null-safe.
///
/// # Safety
///
/// `ptr` must be null or an unchanged, uniquely owned pointer previously returned by
/// [`lusor_runner_secret_mask_utf8`] paired with the exact `len` written to `out_len`.
/// Never double-free or pass pointers from [`lusor_runner_free_string`] functions.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_free_bytes(ptr: *mut u8, len: usize) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() {
            let slice_ptr = ptr::slice_from_raw_parts_mut(ptr, len);
            // SAFETY: Caller transfers ownership of a `Box<[u8]>` pointer previously
            // produced by `Box::into_raw` with the exact original slice length `len`.
            drop(unsafe { Box::from_raw(slice_ptr) });
        }
    }));
}

/// Masks every recorded secret value (including canonically equivalent Unicode forms)
/// in the length-delimited UTF-8 byte slice `(bytes, len)`, preserving embedded NUL
/// (`0x00`) bytes.
///
/// On success, writes the output byte count to `*out_len` and returns a non-null heap
/// buffer (even when `*out_len == 0`) that must be freed with
/// [`lusor_runner_free_bytes`]. Returns `NULL` (writing `0` to `*out_len` when
/// non-null) if `out_len` is null, `bytes` is null with `len > 0`, `len` exceeds
/// `isize::MAX`, or the input is not valid UTF-8.
///
/// # Safety
///
/// - When `len > 0`, `bytes` must point to `len` readable bytes valid for this call.
/// - `out_len` must be non-null, aligned, and writable for `usize`.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_secret_mask_utf8(
    bytes: *const u8,
    len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    catch_unwind(AssertUnwindSafe(|| {
        if out_len.is_null() {
            return ptr::null_mut();
        }
        // SAFETY: `out_len` is non-null and guaranteed aligned and writable by the caller.
        unsafe { out_len.write(0) };

        if (len > 0 && bytes.is_null()) || isize::try_from(len).is_err() {
            return ptr::null_mut();
        }
        let slice = if len == 0 {
            &[]
        } else {
            // SAFETY: `bytes` is non-null, `len <= isize::MAX`, and the caller guarantees
            // `bytes` is valid for reads of `len` bytes for the duration of this call.
            unsafe { std::slice::from_raw_parts(bytes, len) }
        };
        let Ok(raw) = std::str::from_utf8(slice) else {
            return ptr::null_mut();
        };
        let registry = global_secrets()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let masked = registry
            .mask_typed_secrets(raw)
            .into_bytes()
            .into_boxed_slice();
        let masked_len = masked.len();
        let ptr = Box::into_raw(masked).cast::<u8>();
        // SAFETY: `out_len` is non-null and guaranteed aligned and writable by the caller.
        unsafe { out_len.write(masked_len) };
        ptr
    }))
    .unwrap_or(ptr::null_mut())
}

/// Compresses a JSON-serialized [`SnapshotNode`] tree using the process-wide secret registry
/// and returns a JSON-serialized `CompressedTreeResult` (or `NULL` on invalid input).
/// Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// A non-null `snapshot_json` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_compress_tree_json(
    snapshot_json: *const c_char,
    full_tree: bool,
) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `snapshot_json` valid for this call.
        let Some(raw) = (unsafe { cstr_to_str(snapshot_json) }) else {
            return ptr::null_mut();
        };
        let Ok(root) = serde_json::from_str::<SnapshotNode>(raw) else {
            return ptr::null_mut();
        };
        let registry = global_secrets()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let result = compress_tree(&root, full_tree, &registry);
        serde_json::to_string(&result).map_or(ptr::null_mut(), string_into_raw)
    }))
    .unwrap_or(ptr::null_mut())
}

/// Assembles a `/state` JSON payload from a JSON-serialized [`StatePayloadInput`] using
/// the process-wide secret registry. Returns `NULL` on invalid input.
/// Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// A non-null `input_json` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_build_state_json(input_json: *const c_char) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `input_json` valid for this call.
        let Some(raw) = (unsafe { cstr_to_str(input_json) }) else {
            return ptr::null_mut();
        };
        let Ok(input) = serde_json::from_str::<StatePayloadInput>(raw) else {
            return ptr::null_mut();
        };
        let registry = global_secrets()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let payload = build_state_payload(&input, &registry);
        serde_json::to_string(&payload).map_or(ptr::null_mut(), string_into_raw)
    }))
    .unwrap_or(ptr::null_mut())
}

/// Builds a degraded `/state` JSON payload. Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// Any non-null `app_name` or `package_name` must point to a valid NUL-terminated C string.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_build_degraded_state_json(
    app_name: *const c_char,
    package_name: *const c_char,
    screen_width: f64,
    screen_height: f64,
) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps non-null C strings valid for this call.
        let app = unsafe { cstr_to_str(app_name) }.unwrap_or("");
        // SAFETY: Caller keeps non-null C strings valid for this call.
        let pkg = unsafe { cstr_to_str(package_name) }.unwrap_or("");
        let payload = build_degraded_state_payload(app, pkg, screen_width, screen_height);
        serde_json::to_string(&payload).map_or(ptr::null_mut(), string_into_raw)
    }))
    .unwrap_or(ptr::null_mut())
}

/// Formats a JSON array of `lusor-format` `StructuredNode` values with optional
/// `FormatOptions` JSON, returning a JSON `FormatResult` (or `NULL` on invalid input).
/// Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// Non-null `nodes_json` and `options_json` pointers must point to valid NUL-terminated C strings.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_format_elements_json(
    nodes_json: *const c_char,
    options_json: *const c_char,
) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `nodes_json` valid for this call.
        let Some(nodes) = (unsafe { cstr_to_str(nodes_json) }) else {
            return ptr::null_mut();
        };
        let options = if options_json.is_null() {
            None
        } else {
            // SAFETY: `options_json` is non-null and the caller guarantees a valid NUL-terminated C string.
            let Some(raw_options) = (unsafe { cstr_to_str(options_json) }) else {
                return ptr::null_mut();
            };
            Some(raw_options)
        };
        let Ok(result) = format_structured_nodes_json(nodes, options) else {
            return ptr::null_mut();
        };
        serde_json::to_string(&result).map_or(ptr::null_mut(), string_into_raw)
    }))
    .unwrap_or(ptr::null_mut())
}

/// Builds a compact `{"message": ...}` JSON string. Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// A non-null `message` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_payload_ok_json(message: *const c_char) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `message` valid for this call.
        let msg = unsafe { cstr_to_str(message) }.unwrap_or("");
        string_into_raw(ok_message_json(msg))
    }))
    .unwrap_or(ptr::null_mut())
}

/// Builds a compact `{"error": ...}` JSON string. Free with [`lusor_runner_free_string`].
///
/// # Safety
///
/// A non-null `message` must point to a valid NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn lusor_runner_payload_error_json(message: *const c_char) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Caller keeps `message` valid for this call.
        let msg = unsafe { cstr_to_str(message) }.unwrap_or("");
        string_into_raw(error_message_json(msg))
    }))
    .unwrap_or(ptr::null_mut())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reexport_symbol_anchor_has_all_17_entries() {
        assert_eq!(REEXPORTED_C_SYMBOLS.len(), 17);
        for entry in &REEXPORTED_C_SYMBOLS {
            assert!(!entry.0.is_null());
        }
    }

    #[test]
    fn ffi_roundtrip_smoke() {
        // SAFETY: All pointers passed below are valid NUL-terminated C strings.
        unsafe {
            assert_eq!(
                lusor_runner_route_allowed(c"POST".as_ptr(), c"/state".as_ptr()),
                1
            );
            assert_eq!(
                lusor_runner_route_allowed(c"POST".as_ptr(), c"/session".as_ptr()),
                0
            );
            assert_eq!(
                lusor_runner_route_preserves_focus(c"GET".as_ptr(), c"/state".as_ptr()),
                1
            );
            assert_eq!(
                lusor_runner_route_is_acting(c"POST".as_ptr(), c"/gestures/tap".as_ptr()),
                1
            );

            let ok_ptr = lusor_runner_payload_ok_json(c"done".as_ptr());
            assert!(!ok_ptr.is_null());
            assert_eq!(
                CStr::from_ptr(ok_ptr).to_str().unwrap(),
                r#"{"message":"done"}"#
            );
            lusor_runner_free_string(ok_ptr);

            let err_ptr = lusor_runner_payload_error_json(c"nope".as_ptr());
            assert!(!err_ptr.is_null());
            assert_eq!(
                CStr::from_ptr(err_ptr).to_str().unwrap(),
                r#"{"error":"nope"}"#
            );
            lusor_runner_free_string(err_ptr);

            let degraded_ptr = lusor_runner_build_degraded_state_json(
                c"Settings".as_ptr(),
                c"com.apple.Preferences".as_ptr(),
                390.0,
                844.0,
            );
            assert!(!degraded_ptr.is_null());
            let degraded = CStr::from_ptr(degraded_ptr).to_str().unwrap();
            assert!(degraded.contains("com.apple.Preferences"));
            lusor_runner_free_string(degraded_ptr);
        }
    }

    #[test]
    fn format_elements_accepts_null_options_and_rejects_invalid_utf8_options() {
        let nodes = c"[]";
        let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
        // SAFETY: `nodes` and `invalid_utf8` are valid NUL-terminated byte sequences.
        unsafe {
            let ok_ptr = lusor_runner_format_elements_json(nodes.as_ptr(), ptr::null());
            assert!(!ok_ptr.is_null());
            let formatted = CStr::from_ptr(ok_ptr).to_str().unwrap();
            assert!(formatted.contains("\"element_count\":0"));
            assert!(formatted.contains("\"interactive\":[]"));
            lusor_runner_free_string(ok_ptr);

            let err_ptr = lusor_runner_format_elements_json(
                nodes.as_ptr(),
                invalid_utf8.as_ptr().cast::<c_char>(),
            );
            assert!(err_ptr.is_null());

            let empty_ptr = lusor_runner_format_elements_json(nodes.as_ptr(), c"".as_ptr());
            assert!(empty_ptr.is_null());

            let ws_ptr = lusor_runner_format_elements_json(nodes.as_ptr(), c"   \t\n".as_ptr());
            assert!(ws_ptr.is_null());

            let obj_ptr = lusor_runner_format_elements_json(nodes.as_ptr(), c"{}".as_ptr());
            assert!(!obj_ptr.is_null());
            lusor_runner_free_string(obj_ptr);
        }
    }

    #[test]
    fn secret_mask_utf8_preserves_embedded_nul_matches_unicode_and_rejects_invalid_input() {
        // SAFETY: All pointers and lengths below are valid for the duration of each call.
        unsafe {
            assert_eq!(
                lusor_runner_secret_record(
                    c"ffi-nul-test-uid".as_ptr(),
                    c"ffi-caf\u{00E9}-tok".as_ptr()
                ),
                1
            );

            let input = b"head\0ffi-cafe\xcc\x81-tok\0tail";
            let mut out_len = 0usize;
            let out_ptr =
                lusor_runner_secret_mask_utf8(input.as_ptr(), input.len(), &raw mut out_len);
            assert!(!out_ptr.is_null());
            let masked = std::slice::from_raw_parts(out_ptr, out_len);
            assert_eq!(masked, b"head\0[secret]\0tail");
            lusor_runner_free_bytes(out_ptr, out_len);

            let mut empty_len = 99usize;
            let empty_ptr = lusor_runner_secret_mask_utf8(ptr::null(), 0, &raw mut empty_len);
            assert!(!empty_ptr.is_null());
            assert_eq!(empty_len, 0);
            lusor_runner_free_bytes(empty_ptr, empty_len);

            let invalid = [0xffu8, 0xfe, 0x00, b'a'];
            let mut bad_len = 42usize;
            let bad_ptr =
                lusor_runner_secret_mask_utf8(invalid.as_ptr(), invalid.len(), &raw mut bad_len);
            assert!(bad_ptr.is_null());
            assert_eq!(bad_len, 0);

            let mut null_len = 7usize;
            assert!(lusor_runner_secret_mask_utf8(ptr::null(), 3, &raw mut null_len).is_null());
            assert_eq!(null_len, 0);
            assert!(
                lusor_runner_secret_mask_utf8(input.as_ptr(), input.len(), ptr::null_mut())
                    .is_null()
            );

            let state_input = CString::new(
                r#"{"bundle_id":"com.example.app","snapshot":{"element_type":"Application","label":"App ffi-cafe\u0301-tok","frame":{"x":0,"y":0,"width":390,"height":844}}}"#,
            )
            .unwrap();
            let state_ptr = lusor_runner_build_state_json(state_input.as_ptr());
            assert!(!state_ptr.is_null());
            let state_json = CStr::from_ptr(state_ptr).to_str().unwrap();
            assert!(state_json.contains("\"currentApp\":\"App [secret]\""));
            assert!(!state_json.contains("ffi-cafe"));
            lusor_runner_free_string(state_ptr);
        }
    }
}
