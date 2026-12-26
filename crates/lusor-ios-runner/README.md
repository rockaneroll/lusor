# `lusor-ios-runner`

Unified Rust static library (`liblusor_ios_runner.a`) for the Lusor iOS runner. It links `lusor-format`, `shared-adb-lib`, and `lusor-broadcast-pipeline` into one archive so Xcode targets avoid duplicate Rust `core` and `std` symbols, and provides pure-Rust implementations of the runner's denylist gate, runtime settings, compressed accessibility tree, `/state` payload builder, and raw JSON response builders.

## Modules

- `denylist`: positively-defined HTTP route allowlist (`ALLOWED_ROUTES`), focus/input/acting route classification, and wrappers over `shared-adb-lib` verb, field, and text validators.
- `settings`: all-or-nothing `POST /driver/settings` validation, numeric bounds, exclusion candidate rules, and generation tracking.
- `compressed_tree`: compressed accessibility tree serialization (actionable and full modes), process-lifetime typed-secret masking (`SecretRegistry`), and `lusor-format` structured-node formatting helpers.
- `state_builder`: `/state` and degraded payload assembly, focused-element metadata, and `UIKit` vertical scroll-area geometry and borrowed-span checks.
- `payload`: raw JSON (`{"message": ...}`, `{"error": ...}`) and raw binary HTTP response payload builders without a W3C envelope.
- `ffi`: `extern "C"` boundary wrapping fallible `lusor_runner_*` entry points in `catch_unwind`, plus symbol anchors for `shared-adb-lib` (`lusor_ios_*`) and `lusor-broadcast-pipeline` (`lusor_broadcast_*`) exports (anchored dependency symbols and the static `lusor_runner_version` getter are not wrapped by this crate).

## C ABI

Include [`include/lusor_ios_runner.h`](./include/lusor_ios_runner.h) and link `liblusor_ios_runner.a`.

Exported symbol groups:

- Denylist core (`shared-adb-lib`): `lusor_ios_version`, `lusor_ios_validate_verb`, `lusor_ios_validate_field`, `lusor_ios_validate_text`, `lusor_ios_free_string`.
- `ReplayKit` broadcast pipeline (`lusor-broadcast-pipeline`): `lusor_broadcast_pipeline_abi_version`, `lusor_broadcast_set_log_handler`, `lusor_broadcast_pipeline_create`, `lusor_broadcast_pipeline_destroy`, `lusor_broadcast_loopback_relay_start`, `lusor_broadcast_listen_address`, `lusor_broadcast_pipeline_set_paused`, `lusor_broadcast_pipeline_has_video_encoder`, `lusor_broadcast_pipeline_set_video_bitrate`, `lusor_broadcast_pipeline_push_video`, `lusor_broadcast_pipeline_push_video_frame`, `lusor_broadcast_pipeline_push_audio`.
- Runner logic (`lusor-ios-runner`): `lusor_runner_version`, `lusor_runner_free_string`, `lusor_runner_free_bytes`, `lusor_runner_route_allowed`, `lusor_runner_route_preserves_focus`, `lusor_runner_route_is_input_free`, `lusor_runner_route_is_acting`, `lusor_runner_route_denied_json`, `lusor_runner_settings_apply`, `lusor_runner_settings_active_json`, `lusor_runner_settings_get`, `lusor_runner_settings_generation`, `lusor_runner_settings_reset`, `lusor_runner_secret_record`, `lusor_runner_secret_has_targets`, `lusor_runner_secret_mask`, `lusor_runner_secret_mask_utf8`, `lusor_runner_compress_tree_json`, `lusor_runner_build_state_json`, `lusor_runner_build_degraded_state_json`, `lusor_runner_format_elements_json`, `lusor_runner_payload_ok_json`, `lusor_runner_payload_error_json`.

Memory contract:

- Do not free static strings from `lusor_ios_version()` or `lusor_runner_version()`.
- Free `reason_out` strings from `lusor_ios_validate_*` with `lusor_ios_free_string()`.
- Free all heap strings returned by `lusor_runner_*` functions with `lusor_runner_free_string()`.
- Free byte buffers returned by `lusor_runner_secret_mask_utf8()` with `lusor_runner_free_bytes(ptr, out_len)`.

## Cross-compiling for iOS (macOS host)

Install the three Apple iOS targets and build the unified static library from `crates/`:

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios

# Physical iPhone (arm64)
cargo build --release -p lusor-ios-runner --target aarch64-apple-ios

# iOS Simulator (Apple Silicon and Intel)
cargo build --release -p lusor-ios-runner --target aarch64-apple-ios-sim
cargo build --release -p lusor-ios-runner --target x86_64-apple-ios

# Combine simulator slices into one fat archive for Xcode
lipo -create \
  target/aarch64-apple-ios-sim/release/liblusor_ios_runner.a \
  target/x86_64-apple-ios/release/liblusor_ios_runner.a \
  -output liblusor_ios_runner_sim.a
```

## Local checks

Run from `crates/`:

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --jobs 2 -- -D warnings
cargo test --workspace --jobs 2
cargo build --release -p lusor-ios-runner --jobs 2
```

## License

This crate is licensed under MIT (see [LICENSE](./LICENSE)). Linked static libraries (`liblusor_ios_runner.a`) also include `LusorBroadcastPipeline` from `apps/ios-wda`, which is licensed under BSD-3-Clause; binary distributors should include the notice from [apps/ios-wda/LICENSE](../../apps/ios-wda/LICENSE).
