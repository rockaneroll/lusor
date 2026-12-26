#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ -n "${ANDROID_HOME:-}" ]; then
  SDK_ROOT="$ANDROID_HOME"
elif [ -n "${ANDROID_SDK_ROOT:-}" ]; then
  SDK_ROOT="$ANDROID_SDK_ROOT"
elif [ -d "$HOME/Library/Android/sdk" ]; then
  SDK_ROOT="$HOME/Library/Android/sdk"
else
  SDK_ROOT="$HOME/Android/Sdk"
fi

ANDROID_JAR="${ANDROID_JAR:-$SDK_ROOT/platforms/android-34/android.jar}"
D8="${D8:-$SDK_ROOT/build-tools/34.0.0/d8}"

if [ -z "${JAVAC:-}" ]; then
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ]; then
    JAVAC="$JAVA_HOME/bin/javac"
  elif command -v javac >/dev/null 2>&1; then
    JAVAC="$(command -v javac)"
  else
    JDK_ARCH=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
    JAVAC="/usr/lib/jvm/java-17-openjdk-${JDK_ARCH}/bin/javac"
  fi
fi

[ -f "$ANDROID_JAR" ] || { echo "android.jar not found at $ANDROID_JAR (set ANDROID_HOME, ANDROID_SDK_ROOT, or ANDROID_JAR)" >&2; exit 1; }
[ -x "$D8" ] || { echo "d8 not found at $D8 (set ANDROID_HOME, ANDROID_SDK_ROOT, or D8)" >&2; exit 1; }
[ -x "$JAVAC" ] || { echo "javac not found at $JAVAC (set JAVA_HOME or JAVAC)" >&2; exit 1; }

ENTRY_SOURCE="local/com/lusor/agent/LocalMain.java"
ENTRY_CLASS="build/classes/com/lusor/agent/LocalMain.class"
[ -d src ] || { echo "src/ directory not found" >&2; exit 1; }
[ -d local ] || { echo "local/ directory not found" >&2; exit 1; }
[ -s "$ENTRY_SOURCE" ] || { echo "entry point source missing: $ENTRY_SOURCE" >&2; exit 1; }

export PATH="$(dirname "$JAVAC"):$PATH"

rm -rf build/classes out
mkdir -p build/classes out

JAVA_LIST="build/java-files.list"
find src local -name '*.java' -print0 | LC_ALL=C sort -z > "$JAVA_LIST"
JAVA_FILES=()
while IFS= read -r -d '' f; do
  JAVA_FILES+=("$f")
done < "$JAVA_LIST"
rm -f "$JAVA_LIST"

if [ "${#JAVA_FILES[@]}" -eq 0 ]; then
  echo "no Java source files found under src/ or local/" >&2
  exit 1
fi

"$JAVAC" -encoding UTF-8 -source 11 -target 11 -cp "$ANDROID_JAR" -d build/classes "${JAVA_FILES[@]}"

[ -s "$ENTRY_CLASS" ] || { echo "compiled entry point missing: $ENTRY_CLASS" >&2; exit 1; }

CLASS_LIST="build/class-files.list"
find build/classes -name '*.class' -print0 | LC_ALL=C sort -z > "$CLASS_LIST"
CLASS_FILES=()
while IFS= read -r -d '' f; do
  CLASS_FILES+=("$f")
done < "$CLASS_LIST"
rm -f "$CLASS_LIST"

if [ "${#CLASS_FILES[@]}" -eq 0 ]; then
  echo "no compiled class files found under build/classes/" >&2
  exit 1
fi

"$D8" --lib "$ANDROID_JAR" --min-api 26 --output out "${CLASS_FILES[@]}"

DEX_PATH="out/classes.dex"
[ -s "$DEX_PATH" ] || { echo "d8 did not produce $DEX_PATH" >&2; exit 1; }
SIZE=$(wc -c < "$DEX_PATH" | tr -d ' ')
if command -v sha256sum >/dev/null 2>&1; then
  SHA=$(sha256sum "$DEX_PATH" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  SHA=$(shasum -a 256 "$DEX_PATH" | awk '{print $1}')
else
  echo "sha256sum or shasum not found" >&2
  exit 1
fi
echo "built $DEX_PATH (${#JAVA_FILES[@]} sources, ${#CLASS_FILES[@]} classes, ${SIZE} bytes, sha256=${SHA})"
