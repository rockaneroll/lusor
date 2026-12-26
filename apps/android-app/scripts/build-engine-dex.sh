#!/usr/bin/env bash
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: build-engine-dex.sh <android-sdk-dir> <output-assets-dir>" >&2
  exit 2
fi

SDK_ROOT="$1"
OUT_DIR="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
ENGINE_DIR="$HERE/../../android-engine"

[ -f "$ENGINE_DIR/build.sh" ] || { echo "build-engine-dex: missing $ENGINE_DIR/build.sh" >&2; exit 1; }
[ -d "$ENGINE_DIR/src" ] || { echo "build-engine-dex: missing $ENGINE_DIR/src" >&2; exit 1; }
[ -d "$ENGINE_DIR/local" ] || { echo "build-engine-dex: missing $ENGINE_DIR/local" >&2; exit 1; }

if [ -z "${JAVA_HOME:-}" ] && [ -x /opt/jdk17/bin/javac ]; then
  export JAVA_HOME=/opt/jdk17
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/engine" "$OUT_DIR"
cp "$ENGINE_DIR/build.sh" "$WORK/engine/build.sh"
cp -R "$ENGINE_DIR/src" "$WORK/engine/src"
cp -R "$ENGINE_DIR/local" "$WORK/engine/local"

ANDROID_HOME="$SDK_ROOT" bash "$WORK/engine/build.sh"

DEX_OUT="$WORK/engine/out/classes.dex"
[ -s "$DEX_OUT" ] || { echo "build-engine-dex: missing output $DEX_OUT" >&2; exit 1; }
cp "$DEX_OUT" "$OUT_DIR/lusor-android-engine.dex"
