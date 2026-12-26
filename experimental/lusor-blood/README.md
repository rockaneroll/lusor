# Lusor Blood (experimental)

Experimental port of the deterministic Lusor Local core in [Blood](https://github.com/anomalyco/blood) (`0.0.22`, MIT).

> **Experimental pre-alpha notice.** Blood is a pre-alpha compiler and language toolchain. Use `lusor-ai` (TypeScript) or `lusor-cli` (Rust) for production work. This port covers deterministic local device control and screen formatting only. It does not import or call Blood's TLS or cryptography libraries, and it is not used on Lusor Cloud paths.

## What this package implements

`lusor-blood` compiles to a single 1.25 MiB native CLI binary or a 1.26 MiB opt-in C-ABI static library with zero `std.Unsafe`, zero external C imports, and zero third-party dependencies.

- **Screen formatter (`src/format.blood`, `src/filter.blood`, `src/sanitize.blood`, `src/app_names.blood`, `src/keys.blood`).** Byte-for-byte parity with `@lusor/format` (TypeScript) and `lusor-format` (Rust), verified across 269 golden test cases and 3 Android UI XML fixtures in `default` and `compact` modes. Implements exact ECMA-262 number formatting (including `1e-7`, `1e21`, `-0.0`, and fractional `visibility_pct`), UTF-16 redaction-safe 2048-unit truncation, prompt sanitization, 96 built-in app name mappings, and key normalization.
- **Android UI XML parser (`src/uiautomator.blood`).** Pure Blood parser for `uiautomator dump` XML. Supports single-quoted and double-quoted attributes, named and numeric XML entities, UTF-8 and Korean Hangul labels, visibility clipping, password redaction, dominant package detection, display rotation, and Android 16 `drawing-order` with the parent-kept guard.
- **Interaction engine with Blood typed effects (`src/interact.blood`).** Implements generational snapshot refs (`e0..eN` bound to monotonic `seq`), stale-ref rejection returning a fresh screen, and live declarative selectors (`text`, `desc`, `res`, 0-based `index`). Same-turn snapshot refs resolve in 0 extra screen reads, cross-turn resumed refs verify live screen continuity before acting and return `stale_ref` with the fresh screen when the screen changed, and declarative selectors always capture a fresh live screen. Device I/O is modeled as a Blood `service DeviceTransport` effect, so unit tests run directly through `provide { FakeDevice, std.sys.Clock.Test }` with zero mocks.
- **Local transports and CLI (`src/adb.blood`, `src/wda.blood`, `src/session.blood`, `src/cli.blood`).**
  - **Android (`AdbTransport`).** Fixed-argv `adb` invocations via `std.sys.Process` with no shell interpolation. Works with Android phones over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators.
  - **iPhone (`WdaTransport`).** Plain HTTP/1.1 over loopback TCP (`http://127.0.0.1:8100`, `localhost`, or `[::1]`) using `std.sys.Net` and `std.sys.Poll` with bounded connect and receive timeouts. Calls Lusor's WebDriverAgent runner endpoints (`/status`, `/state`, `/vision/screenshot`, `/gestures/*`, `/inputs/*`) and rejects non-loopback or `https://` URLs. Works through an isolated local tunnel (`--wda-url`), USB `iproxy`, or iOS Simulators.
  - **Session confinement (`src/session.blood`).** Stores cross-turn session snapshots atomically with `0700` directory and `0600` file modes, holds a non-blocking exclusive per-session advisory lock across load, execute, and save for both direct turns and `--stop` (returning `busy` on contention), rejects symlink paths via `lstat`, and fails closed when `--id` is resumed with a conflicting `--device` or `--wda-url`.
- **Opt-in C-ABI static library (`src/capi.blood`, `capi/test_harness.c`, `scripts/build-staticlib.sh`).** Exports five pure-logic C functions (`lusor_blood_version`, `lusor_blood_format_uiautomator_xml`, `lusor_blood_format_uiautomator_markdown`, `lusor_blood_sanitize_prompt_text`, and `lusor_blood_resolve_app_name`) using caller-owned output buffers with two-call size probing (`NULL, 0`), zero `std.Unsafe`, and zero Blood TLS or cryptography code.

## Build and test

Requires the Blood `0.0.22` toolchain (`blood` on `PATH`).

```bash
blood --all-errors check
blood lint
blood test
blood build --release -o ./lusor-blood
```

## CLI commands

```bash
./lusor-blood --version
./lusor-blood devices [--wda-url http://127.0.0.1:8100]
./lusor-blood doctor [--wda-url http://127.0.0.1:8100]

# Parse and format an Android uiautomator XML dump
./lusor-blood format --file bench/fixtures/medium_feed.xml --format default
./lusor-blood format --file bench/fixtures/medium_feed.xml --format compact
./lusor-blood format --file bench/fixtures/medium_feed.xml --format markdown --seq 1

# Deterministic multi-turn local interaction
./lusor-blood interact --id demo --direct '[{"type":"state"},{"type":"tap","ref":"e0","seq":1}]'
./lusor-blood interact --id demo --direct '[{"type":"fill","selector":{"text":"Search"},"text":"coffee"}]'
./lusor-blood interact --id demo --stop
```

Supported `--direct` action types are `state`, `tap`, `fill`, `swipe`, `type`, `key`, `back`, `home`, `recent`, `openApp`, and `wait`.

## C-ABI static library and iOS builds

The static library build emits `liblusor_blood.a` and a generated C11 header `lusor_blood.h` with `blood build lusor_blood --release --emit staticlib --emit-header`. Every exported function writes length-delimited UTF-8 bytes (not NUL-terminated) into a caller-provided buffer and returns an integer status code:

- `0`: success, `*out_written` holds the exact byte count written.
- `1`: output buffer is too small, `*out_written` holds the required byte count. Call with `(NULL, 0)` first to query the exact size.
- `2`: input bytes are not valid UTF-8.
- `3`: invalid argument, such as zero screen dimensions or an out-of-range mode, filter, or platform value.
- `4`: no built-in mapping or valid package identifier matched in `lusor_blood_resolve_app_name`.

Buffer contract:

- `out_written` must point to valid, aligned, writable `uint64_t` storage on every call, including size probes with `(NULL, 0)`.
- Non-null input (`ptr, len`) and output (`out, out_cap`) buffers must be valid for their stated byte ranges and must not overlap.
- Output bytes are length-delimited by `*out_written` with no trailing NUL terminator.

Call `blood_thread_enter()` once per foreign host thread before calling any exported function, check `blood_last_trap_code() == 0` after calls, and call `blood_thread_leave()` before the thread exits.

Build the host static library, compile and link `capi/test_harness.c` with `cc` or `clang`, and check byte-exact SHA-256 parity across all three XML fixtures:

```bash
bash scripts/build-staticlib.sh
```

Pass `--out-dir` to keep `liblusor_blood.a` and `lusor_blood.h` after verification:

```bash
bash scripts/build-staticlib.sh --out-dir ./capi/out
```

On macOS with Xcode installed, build arm64 static libraries for iOS devices and the iOS Simulator:

```bash
# iOS device (arm64); equivalent Blood target alias: ios-arm64
bash scripts/build-staticlib.sh --target aarch64-apple-ios --out-dir ./capi/out/ios-arm64

# iOS Simulator (arm64); equivalent Blood target alias: ios-sim-arm64
bash scripts/build-staticlib.sh --target aarch64-apple-ios-simulator --out-dir ./capi/out/ios-sim-arm64
```

Blood `0.0.22` requires Apple platform SDKs to compile iOS targets. On Linux hosts without an iOS SDK, `--target aarch64-apple-ios` exits with `error: no iphoneos SDK found; install Xcode or set BLOOD_IOS_SDK` and `--target aarch64-apple-ios-simulator` exits with `error: no iphonesimulator SDK found; install Xcode or set BLOOD_IOS_SIMULATOR_SDK`. Set `BLOOD_IOS_SDK` or `BLOOD_IOS_SIMULATOR_SDK` explicitly if Xcode is installed at a non-default path.

## Benchmark highlights

Measured on Linux x86_64 (AMD EPYC 7F72, Blood `0.0.22`, `rustc 1.94.1`, `bun 1.4.4`). Full methodology, SHA-256 parity checks, and caveats are in [BENCHMARKS.md](BENCHMARKS.md).

| Metric | TypeScript (Bun) | Rust (`lusor-cli` / bench) | Blood (`lusor-blood`) |
| --- | ---: | ---: | ---: |
| Binary size (stripped) | 102.34 MiB (Bun runtime) | 5.85 MiB CLI / 0.52 MiB bench | 1.25 MiB |
| Cold `--version` startup (20-run median) | 22.16 ms | 1.41 ms CLI / 1.06 ms bench | 1.04 ms |
| Single-shot CLI parse + format (`medium_feed.xml`, median) | 33.49 ms | 1.97 ms | 1.98 ms |
| In-process `large_catalog.xml` default (440 XML nodes) | 4,671.5 us | 1,316.7 us | 1,737.2 us |
| In-process `large_catalog.xml` compact (440 XML nodes) | 2,837.5 us | 1,157.3 us | 1,067.6 us |
| Output byte parity across all fixtures + 269 golden cases | Baseline | Exact match | Exact match |

Run the full 3-way parity and benchmark script from this directory:

```bash
bash bench/run.sh
```

## License

MIT. See [LICENSE](LICENSE).
