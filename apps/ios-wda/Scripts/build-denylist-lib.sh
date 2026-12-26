#!/usr/bin/env bash
#
# Backwards-compatible wrapper around Scripts/build-ios-runner-lib.sh.
# Builds the unified liblusor_ios_runner.a archive (which re-exports the
# shared-adb-lib denylist, broadcast pipeline, and iOS runner C ABI).

set -euo pipefail

exec bash "$(cd "$(dirname "$0")" && pwd)/build-ios-runner-lib.sh" "$@"
