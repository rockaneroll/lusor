#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.blood/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BLOOD_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

TARGET="host"
OUT_DIR=""
KEEP_OUT=0

usage() {
  cat <<'EOF'
Usage: bash scripts/build-staticlib.sh [--target <triple>] [--out-dir <dir>]

Builds the opt-in C-ABI static library (liblusor_blood.a) and generated C11 header
(lusor_blood.h) from public/experimental/lusor-blood.

Options:
  --target <triple>  Target triple passed to blood build --target (default: host).
                     Examples: aarch64-apple-ios, aarch64-apple-ios-simulator,
                     ios-arm64, ios-sim-arm64.
  --out-dir <dir>    Write liblusor_blood.a and lusor_blood.h into <dir> and keep them.
                     When omitted, builds into a temporary directory removed on exit.
  -h, --help         Show this help text.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      [[ $# -ge 2 ]] || { echo "error: --target requires a value" >&2; exit 2; }
      TARGET="$2"
      shift 2
      ;;
    --target=*)
      TARGET="${1#--target=}"
      shift
      ;;
    --out-dir)
      [[ $# -ge 2 ]] || { echo "error: --out-dir requires a value" >&2; exit 2; }
      OUT_DIR="$2"
      KEEP_OUT=1
      shift 2
      ;;
    --out-dir=*)
      OUT_DIR="${1#--out-dir=}"
      KEEP_OUT=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unexpected argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if ! command -v blood >/dev/null 2>&1; then
  echo "error: 'blood' not found on PATH" >&2
  exit 1
fi

sha256_file() {
  local path="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$path" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$path" | awk '{print $1}'
  else
    echo "error: neither sha256sum nor shasum found on PATH" >&2
    exit 1
  fi
}

WORK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/lusor-blood-work.XXXXXX")"
if [[ -z "$OUT_DIR" ]]; then
  OUT_DIR="$WORK_TMP/out"
fi
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

cleanup() {
  rm -rf "$WORK_TMP"
}
trap cleanup EXIT

LIB_PATH="$OUT_DIR/liblusor_blood.a"
HDR_PATH="$OUT_DIR/lusor_blood.h"

BUILD_ARGS=(
  build lusor_blood
  --release
  --emit staticlib
  --emit-header "$HDR_PATH"
  -o "$LIB_PATH"
)
if [[ "$TARGET" != "host" ]]; then
  BUILD_ARGS+=(--target "$TARGET")
fi

echo "=== Building lusor_blood staticlib (target: $TARGET) ==="
echo "Blood: $(blood --version)"
(cd "$BLOOD_DIR" && blood "${BUILD_ARGS[@]}")

LIB_BYTES="$(wc -c < "$LIB_PATH" | tr -d '[:space:]')"
HDR_BYTES="$(wc -c < "$HDR_PATH" | tr -d '[:space:]')"
OBJ_COUNT="$(ar t "$LIB_PATH" | wc -l | tr -d '[:space:]')"
echo "Archive: $LIB_PATH ($LIB_BYTES bytes, $OBJ_COUNT archive members)"
echo "Header:  $HDR_PATH ($HDR_BYTES bytes)"
if command -v file >/dev/null 2>&1; then
  echo "File:    $(file "$LIB_PATH")"
fi

if [[ "$TARGET" != "host" ]]; then
  echo "Cross-target build succeeded for $TARGET; skipping host C harness execution."
  exit 0
fi

CC_BIN="${CC:-}"
if [[ -z "$CC_BIN" ]]; then
  if command -v cc >/dev/null 2>&1; then
    CC_BIN="cc"
  elif command -v clang >/dev/null 2>&1; then
    CC_BIN="clang"
  else
    echo "error: neither cc nor clang found on PATH" >&2
    exit 1
  fi
fi

LINK_LIBS=(-lm)
if [[ "$(uname -s)" == "Linux" ]]; then
  LINK_LIBS=(-lpthread -lm -ldl)
fi

HARNESS_BIN="$WORK_TMP/test_harness"
echo ""
echo "=== Compiling and running host C harness ($CC_BIN) ==="
"$CC_BIN" -std=c11 -Wall -Wextra -Werror \
  -I"$OUT_DIR" \
  "$BLOOD_DIR/capi/test_harness.c" \
  "$LIB_PATH" \
  "${LINK_LIBS[@]}" \
  -o "$HARNESS_BIN"

"$HARNESS_BIN" --selftest "$BLOOD_DIR/bench/fixtures/medium_feed.xml"

echo ""
echo "=== Verifying full 64-char SHA-256 fixture parity ==="
verify_fixture() {
  local fixture="$1"
  local mode="$2"
  local expected_bytes="$3"
  local expected_sha="$4"
  local out_file="$WORK_TMP/${fixture}.${mode}.out"

  "$HARNESS_BIN" --dump "$BLOOD_DIR/bench/fixtures/$fixture" "$mode" "$out_file"
  local actual_bytes
  actual_bytes="$(wc -c < "$out_file" | tr -d '[:space:]')"
  local actual_sha
  actual_sha="$(sha256_file "$out_file")"

  if [[ "$actual_bytes" != "$expected_bytes" || "$actual_sha" != "$expected_sha" ]]; then
    echo "PARITY MISMATCH on $fixture ($mode):" >&2
    echo "  expected: ${expected_bytes} bytes, sha256 ${expected_sha}" >&2
    echo "  actual:   ${actual_bytes} bytes, sha256 ${actual_sha}" >&2
    exit 1
  fi
  printf "  PASS %-20s %-8s %6s bytes  sha256=%s\n" "$fixture" "$mode" "$actual_bytes" "$actual_sha"
}

verify_fixture "small_settings.xml" "default" "2226"  "4c53944a15bd234d60000451f59926e8d5e29c1077eb905273d02ee371e87de1"
verify_fixture "small_settings.xml" "compact" "447"   "7c011f4a57b10ab493a46c23329f23b2a3654a793aaa03bc45a87b6eb6056f6d"
verify_fixture "medium_feed.xml"    "default" "8798"  "ffae1870017cd6c47e450043334ac2baa33b317035926b73dd6bf2502a7bd5ce"
verify_fixture "medium_feed.xml"    "compact" "2574"  "8462ee4b5b7ac4df02efc4f7904812f365701845056bbc00da6e304bb4624d94"
verify_fixture "large_catalog.xml"  "default" "32667" "c7ec8cfd5364ed1ae2e338ddea2ec938168ef6701381f8f5899e18143d0838de"
verify_fixture "large_catalog.xml"  "compact" "5492"  "3d7f85506b23b62b5e0d57bde26eaa2f66d4d8a272190ed04a0fa85096dab5b9"

if [[ "$KEEP_OUT" -eq 1 ]]; then
  echo ""
  echo "Kept artifacts in $OUT_DIR:"
  echo "  $LIB_PATH"
  echo "  $HDR_PATH"
fi
echo ""
echo "ALL HOST STATICLIB CHECKS PASSED"
