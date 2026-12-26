#!/usr/bin/env bash
set -euo pipefail

# Self-contained local Android Settings smoke check for the standalone
# Android engine DEX.
#
# Usage:
#   DEVICE=<adb-serial> bash ./run-local-smoke.sh
#
# Requirements:
#   - adb and python3 installed on the host.
#   - Target device or emulator is booted, unlocked, set to English Settings
#     labels, and authorized over adb (Wi-Fi ADB, USB ADB, or emulator).
#   - No APK install and no network connection required.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEX_LOCAL="${DEX_PATH:-$SCRIPT_DIR/out/classes.dex}"
ADB="${ADB:-adb}"
DEVICE="${DEVICE:-}"

usage() {
  echo "Usage: DEVICE=<adb-serial> $0 [--device <serial>] [--dex <path-to-classes.dex>]"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --device|-s)
      if [ $# -lt 2 ] || [ -z "${2:-}" ]; then
        echo "error: $1 requires a device serial" >&2
        usage >&2
        exit 2
      fi
      DEVICE="$2"
      shift 2
      ;;
    --dex)
      if [ $# -lt 2 ] || [ -z "${2:-}" ]; then
        echo "error: $1 requires a path to classes.dex" >&2
        usage >&2
        exit 2
      fi
      DEX_LOCAL="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$DEVICE" ]; then
  echo "error: DEVICE=<adb-serial> is required (refusing to guess target device)." >&2
  usage >&2
  echo "Connected devices:" >&2
  "$ADB" devices -l >&2 || true
  exit 2
fi

[ -f "$DEX_LOCAL" ] || { echo "error: DEX not found at $DEX_LOCAL (run build.sh first)" >&2; exit 2; }
command -v "$ADB" >/dev/null || { echo "error: adb not found" >&2; exit 2; }
command -v python3 >/dev/null || { echo "error: python3 not found" >&2; exit 2; }

STATE=$("$ADB" -s "$DEVICE" get-state 2>/dev/null || true)
if [ "$STATE" != "device" ]; then
  echo "error: device '$DEVICE' is not ready (state='${STATE:-missing}')" >&2
  exit 1
fi

DEX_SIZE=$(wc -c < "$DEX_LOCAL" | tr -d ' ')
if command -v sha256sum >/dev/null 2>&1; then
  DEX_SHA=$(sha256sum "$DEX_LOCAL" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  DEX_SHA=$(shasum -a 256 "$DEX_LOCAL" | awk '{print $1}')
else
  echo "error: sha256sum or shasum not found" >&2
  exit 2
fi
ANDROID_REL=$("$ADB" -s "$DEVICE" shell getprop ro.build.version.release | tr -d '\r\n')
ANDROID_SDK=$("$ADB" -s "$DEVICE" shell getprop ro.build.version.sdk | tr -d '\r\n')
DEVICE_MODEL=$("$ADB" -s "$DEVICE" shell getprop ro.product.model | tr -d '\r\n')

RUN_ID="$$-$(python3 -c 'import secrets; print(secrets.token_hex(6))')"
DEX_REMOTE="/data/local/tmp/lusor-android-engine-smoke-${RUN_ID}.dex"
ERR_REMOTE="/data/local/tmp/lusor-android-engine-smoke-${RUN_ID}.err"

WORK=$(mktemp -d)
REMOTE_TOUCHED=0
CLEANED=0
cleanup() {
  if [ "$REMOTE_TOUCHED" -eq 1 ] && [ "$CLEANED" -eq 0 ]; then
    "$ADB" -s "$DEVICE" shell rm -f "$DEX_REMOTE" "$ERR_REMOTE" >/dev/null 2>&1 || true
  fi
  if [ -n "${WORK:-}" ] && [ -d "$WORK" ]; then
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT

cat > "$WORK/smoke_eval.py" <<'PY'
import json
import sys

SETTINGS_RES_PREFIX = "com.android.settings:"

HOME_NAVIGATION_ROWS = (
    "Network & internet",
    "Connections",
    "Connected devices",
    "Apps",
    "Notifications",
    "Battery",
    "Storage",
    "Sound & vibration",
    "Display",
    "Display & touch",
    "Wallpaper & style",
    "Accessibility",
    "Security & privacy",
    "Location",
    "Safety & emergency",
    "Passwords, passkeys & accounts",
    "Digital Wellbeing & parental controls",
    "Google",
    "System",
    "About emulated device",
    "About phone",
)

PREFERRED_TARGETS = (
    "Network & internet",
    "Connections",
    "Connected devices",
    "Battery",
    "Display",
    "Display & touch",
    "Storage",
    "Apps",
    "About emulated device",
    "About phone",
    "System",
)

DESTINATION_TITLES = {
    "Network & internet": ("network & internet",),
    "Connections": ("connections",),
    "Connected devices": ("connected devices",),
    "Battery": ("battery",),
    "Display": ("display", "display & touch"),
    "Display & touch": ("display & touch", "display"),
    "Storage": ("storage",),
    "Apps": ("apps",),
    "About emulated device": ("about emulated device",),
    "About phone": ("about phone",),
    "System": ("system",),
}

DESTINATION_MARKERS = {
    "Network & internet": (
        "internet",
        "sims",
        "mobile network",
        "airplane mode",
        "hotspot & tethering",
        "data saver",
        "vpn",
        "private dns",
    ),
    "Connections": (
        "wi-fi",
        "bluetooth",
        "nfc and contactless payments",
        "flight mode",
        "airplane mode",
        "mobile networks",
        "data usage",
    ),
    "Connected devices": (
        "pair new device",
        "connection preferences",
        "previously connected devices",
    ),
    "Battery": (
        "battery usage",
        "battery saver",
        "battery percentage",
        "adaptive battery",
        "battery diagnostics",
    ),
    "Display": (
        "brightness level",
        "adaptive brightness",
        "dark theme",
        "screen timeout",
        "auto-rotate screen",
        "display size and text",
    ),
    "Display & touch": (
        "brightness level",
        "adaptive brightness",
        "dark theme",
        "screen timeout",
        "auto-rotate screen",
        "touch sensitivity",
        "display size and text",
    ),
    "Storage": (
        "free up space",
        "documents & other",
        "temporary files",
        "trash",
        "images",
        "videos",
        "audio",
    ),
    "Apps": (
        "default apps",
        "app permissions",
        "special app access",
        "unused apps",
        "screen time",
        "all apps",
    ),
    "About emulated device": (
        "android version",
        "build number",
        "device name",
        "ip address",
        "model",
    ),
    "About phone": (
        "android version",
        "build number",
        "device name",
        "legal information",
        "model",
    ),
    "System": (
        "languages",
        "languages & input",
        "keyboard",
        "gestures",
        "date & time",
        "reset options",
        "developer options",
        "system update",
    ),
}

TOGGLE_CLASSES = (
    "Switch",
    "SwitchCompat",
    "SwitchMaterial",
    "ToggleButton",
    "CompoundButton",
    "CheckBox",
    "CheckedTextView",
    "RadioButton",
)

INPUT_CLASSES = (
    "EditText",
    "AutoCompleteTextView",
    "SearchView",
    "SeekBar",
    "Slider",
    "RatingBar",
    "Spinner",
)


def node_label(n):
    return (n.get("text") or n.get("content_desc") or "").strip()


def is_toggle_node(n):
    flags = n.get("flags") or {}
    if flags.get("checkable", False):
        return True
    cls = n.get("class_name") or ""
    return any(cls.endswith(s) for s in TOGGLE_CLASSES)


def is_input_node(n):
    if n.get("input_method", False):
        return True
    cls = n.get("class_name") or ""
    return any(cls.endswith(s) for s in INPUT_CLASSES)


def is_visible(n, screen_w, screen_h, min_vis_pct=1):
    if n.get("offscreen", False) or n.get("input_method", False):
        return False
    if (n.get("visibility_pct") or 0) < min_vis_pct:
        return False
    b = n.get("bounds") or {}
    left, top, right, bottom = b.get("left", 0), b.get("top", 0), b.get("right", 0), b.get("bottom", 0)
    if right <= left or bottom <= top:
        return False
    cx = (left + right) / 2.0
    cy = (top + bottom) / 2.0
    if screen_w > 0 and not (0 <= cx < screen_w):
        return False
    if screen_h > 0 and not (0 <= cy < screen_h):
        return False
    return True


def has_clickable_hit_target(node, nodes, screen_h):
    flags = node.get("flags") or {}
    if flags.get("clickable", False) and not is_toggle_node(node) and not is_input_node(node):
        return True
    b = node.get("bounds") or {}
    cx = (b.get("left", 0) + b.get("right", 0)) / 2.0
    cy = (b.get("top", 0) + b.get("bottom", 0)) / 2.0
    max_row_h = screen_h * 0.4 if screen_h > 0 else 10000
    for p in nodes:
        if p is node or p.get("offscreen", False) or is_toggle_node(p) or is_input_node(p):
            continue
        pf = p.get("flags") or {}
        if not pf.get("clickable", False) or pf.get("scrollable", False):
            continue
        pb = p.get("bounds") or {}
        pl, pt, pr, pb_bot = pb.get("left", 0), pb.get("top", 0), pb.get("right", 0), pb.get("bottom", 0)
        if pb_bot <= pt or pr <= pl or (pb_bot - pt) > max_row_h:
            continue
        if pl <= cx <= pr and pt <= cy <= pb_bot:
            return True
    return False


def row_has_toggle(node, toggle_bands):
    b = node.get("bounds") or {}
    top, bottom = b.get("top", 0), b.get("bottom", 0)
    for tt, tb in toggle_bands:
        if min(bottom, tb) > max(top, tt):
            return True
    return False


def analyze_capture(reply):
    ok = reply.get("ok") is True
    cap = reply.get("capture") or {}
    nodes = cap.get("nodes") or []
    dims = cap.get("screen_dimensions") or {}
    screen_w = dims.get("width", 0) or 0
    screen_h = dims.get("height", 0) or 0

    is_settings_app = any(
        isinstance(n.get("resource_id"), str) and n["resource_id"].startswith(SETTINGS_RES_PREFIX)
        for n in nodes
    )

    toggle_bands = []
    for n in nodes:
        if is_toggle_node(n) and is_visible(n, screen_w, screen_h, min_vis_pct=1):
            b = n.get("bounds") or {}
            toggle_bands.append((b.get("top", 0), b.get("bottom", 0)))

    visible_labels = []
    seen_labels = set()
    header_labels = []
    seen_header_labels = set()
    has_navigate_up = False
    home_row_nodes = {}

    for n in nodes:
        if not is_visible(n, screen_w, screen_h, min_vis_pct=1):
            continue
        desc = (n.get("content_desc") or "").strip()
        if desc in ("Navigate up", "Back"):
            has_navigate_up = True
        lbl = node_label(n)
        if lbl and lbl not in seen_labels:
            seen_labels.add(lbl)
            visible_labels.append(lbl)
        b = n.get("bounds") or {}
        res_id = n.get("resource_id") or ""
        is_header_res = res_id.endswith(
            (":id/collapsing_toolbar", ":id/action_bar", ":id/toolbar")
        )
        is_clickable_home_row = (
            lbl in HOME_NAVIGATION_ROWS
            and not is_header_res
            and not is_toggle_node(n)
            and not is_input_node(n)
            and not row_has_toggle(n, toggle_bands)
            and has_clickable_hit_target(n, nodes, screen_h)
        )
        if is_clickable_home_row and lbl not in home_row_nodes:
            flags = n.get("flags") or {}
            if is_visible(n, screen_w, screen_h, min_vis_pct=50) and flags.get("enabled", True):
                home_row_nodes[lbl] = n
        if (
            lbl
            and lbl not in ("Navigate up", "Back")
            and lbl not in seen_header_labels
            and not is_clickable_home_row
        ):
            in_header_zone = screen_h <= 0 or b.get("top", 0) < screen_h * 0.35
            if in_header_zone or is_header_res:
                seen_header_labels.add(lbl)
                header_labels.append(lbl)

    home_rows = sorted(home_row_nodes.keys())
    is_settings_home = ok and is_settings_app and len(home_rows) >= 3
    return {
        "ok": ok,
        "screen_dimensions": dims,
        "node_count": len(nodes),
        "is_settings_app": is_settings_app,
        "is_settings_home": is_settings_home,
        "home_rows": home_rows,
        "home_row_nodes": home_row_nodes,
        "visible_labels": visible_labels,
        "header_labels": header_labels,
        "has_navigate_up": has_navigate_up,
    }


def pick_target(before_state):
    if not before_state["is_settings_home"]:
        return None
    row_nodes = before_state["home_row_nodes"]
    for wanted in PREFERRED_TARGETS:
        node = row_nodes.get(wanted)
        if node is not None:
            b = node["bounds"]
            return {
                "label": wanted,
                "stable_id": node.get("stable_id"),
                "bounds": b,
                "tap_x": round((b["left"] + b["right"]) / 2.0, 1),
                "tap_y": round((b["top"] + b["bottom"]) / 2.0, 1),
            }
    return None


def is_destination(before_state, after_state, target_label):
    if not after_state["ok"] or after_state["node_count"] == 0:
        return False
    if not after_state["is_settings_app"] or after_state["is_settings_home"]:
        return False
    allowed_titles = set(DESTINATION_TITLES.get(target_label, (target_label.lower(),)))
    header_lower = {lbl.lower() for lbl in after_state["header_labels"]}
    visible_lower = {lbl.lower() for lbl in after_state["visible_labels"]}
    other_home_headers = {
        row.lower()
        for row in HOME_NAVIGATION_ROWS
        if row.lower() not in allowed_titles
    } & header_lower
    if other_home_headers:
        return False
    markers = set(DESTINATION_MARKERS.get(target_label, ()))
    marker_hits = len(markers & visible_lower)
    if (allowed_titles & header_lower) and (after_state["has_navigate_up"] or marker_hits >= 1):
        return True
    if after_state["has_navigate_up"] and marker_hits >= 2:
        return True
    return False


def is_returned_home(before_state, returned_state, target_label):
    if not returned_state["ok"] or not returned_state["is_settings_home"]:
        return False
    returned_set = set(returned_state["home_rows"])
    if target_label not in returned_set:
        return False
    before_set = set(before_state["home_rows"])
    overlap = len(before_set & returned_set)
    return overlap >= min(3, len(before_set))


def public_summary(state, include_labels=True):
    summary = {
        "ok": state["ok"],
        "screen_dimensions": state["screen_dimensions"],
        "node_count": state["node_count"],
        "is_settings_app": state["is_settings_app"],
        "is_settings_home": state["is_settings_home"],
        "home_rows": state["home_rows"],
    }
    if include_labels and state["ok"] and state["is_settings_app"]:
        summary["sample_labels"] = state["visible_labels"][:12]
    return summary


def load_json(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception as exc:
        sys.stderr.write(f"error: failed to parse JSON ({type(exc).__name__})\n")
        return {"ok": False}


def main():
    mode = sys.argv[1]
    if mode == "check-home":
        state = analyze_capture(load_json(sys.argv[2]))
        target = pick_target(state)
        sys.exit(0 if target is not None else 1)
    if mode == "pick-target":
        state = analyze_capture(load_json(sys.argv[2]))
        target = pick_target(state)
        if target is None:
            sys.stderr.write(
                f"error: Settings home with an exact visible navigation row was not detected "
                f"(settings_app={state['is_settings_app']} home_rows={len(state['home_rows'])})\n"
            )
            sys.exit(1)
        print(json.dumps(target))
        sys.exit(0)
    if mode == "check-dest":
        before = analyze_capture(load_json(sys.argv[2]))
        after = analyze_capture(load_json(sys.argv[3]))
        target = load_json(sys.argv[4])["label"]
        sys.exit(0 if is_destination(before, after, target) else 1)
    if mode == "check-return":
        before = analyze_capture(load_json(sys.argv[2]))
        returned = analyze_capture(load_json(sys.argv[3]))
        target = load_json(sys.argv[4])["label"]
        sys.exit(0 if is_returned_home(before, returned, target) else 1)
    if mode == "report":
        import pathlib

        work = pathlib.Path(sys.argv[2])
        device, rel, sdk, model, dex_path, dex_size, dex_sha, cleanup_ok, remote_path, return_ready_ok = sys.argv[3:13]
        ping = load_json(work / "ping.json")
        before_raw = load_json(work / "before.json")
        target = load_json(work / "target.json")
        tap = load_json(work / "tap.json")
        after_raw = load_json(work / "after.json")
        back = load_json(work / "back.json")
        returned_raw = load_json(work / "returned.json")

        before_state = analyze_capture(before_raw)
        after_state = analyze_capture(after_raw)
        returned_state = analyze_capture(returned_raw)

        before_home = before_state["is_settings_home"] and target["label"] in before_state["home_rows"]
        entered_destination = is_destination(before_state, after_state, target["label"])
        return_capture_ok = return_ready_ok == "true"
        returned_home = return_capture_ok and is_returned_home(before_state, returned_state, target["label"])
        cleanup_verified = cleanup_ok == "true"

        overall_ok = (
            ping.get("ok") is True
            and before_home
            and tap.get("ok") is True
            and entered_destination
            and back.get("ok") is True
            and returned_home
            and cleanup_verified
        )

        report = {
            "ok": overall_ok,
            "device": {
                "serial": device,
                "model": model,
                "android_release": rel,
                "android_sdk": int(sdk) if sdk.isdigit() else sdk,
            },
            "artifact": {
                "path": dex_path,
                "size_bytes": int(dex_size),
                "sha256": dex_sha,
                "remote_path": remote_path,
                "cleanup_verified": cleanup_verified,
            },
            "ping": ping,
            "before_capture": public_summary(before_state, include_labels=before_home),
            "before_home": before_home,
            "action_target": target,
            "tap_reply": tap,
            "after_capture": public_summary(after_state, include_labels=entered_destination),
            "entered_destination": entered_destination,
            "screen_changed": entered_destination,
            "back_reply": back,
            "returned_capture": public_summary(returned_state, include_labels=returned_home),
            "return_capture_ok": return_capture_ok,
            "returned_home": returned_home,
        }
        print(json.dumps(report, indent=2))
        sys.exit(0 if overall_ok else 1)
    raise SystemExit(f"unknown smoke_eval mode: {mode}")


if __name__ == "__main__":
    main()
PY

run_dex_to() {
  local out_file="$1"
  shift
  local cmd="${1:-unknown}"
  local rc=0
  "$ADB" -s "$DEVICE" shell "CLASSPATH=$DEX_REMOTE /system/bin/app_process /system/bin com.lusor.agent.LocalMain $* 2>$ERR_REMOTE" | tr -d '\r' > "$out_file" || rc=$?
  if [ "$rc" -ne 0 ]; then
    local category="empty_stdout"
    if [ -s "$out_file" ]; then
      category=$(python3 - "$out_file" <<'PY' || echo "unclassified_output"
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8", errors="replace") as fh:
        raw = fh.read().strip()
except Exception:
    print("unreadable_stdout")
    raise SystemExit(0)
if not raw:
    print("empty_stdout")
else:
    try:
        d = json.loads(raw)
    except Exception:
        print("malformed_json")
    else:
        if isinstance(d, dict) and d.get("ok") is False:
            print("json_error_reply")
        elif isinstance(d, dict):
            print("json_reply")
        else:
            print("non_object_json")
PY
      )
    fi
    echo "error: LocalMain ${cmd} failed (exit ${rc}, category=${category})" >&2
    return "$rc"
  fi
}

REMOTE_TOUCHED=1
"$ADB" -s "$DEVICE" push "$DEX_LOCAL" "$DEX_REMOTE" >/dev/null

# 2. Verify ping (local mode, uid, display dimensions).
run_dex_to "$WORK/ping.json" ping

"$ADB" -s "$DEVICE" shell am force-stop com.android.settings >/dev/null 2>&1 || true
"$ADB" -s "$DEVICE" shell am start -W -a android.settings.SETTINGS >/dev/null

HOME_READY=0
for _ in 1 2 3 4; do
  if run_dex_to "$WORK/before.json" capture; then
    if python3 "$WORK/smoke_eval.py" check-home "$WORK/before.json"; then
      HOME_READY=1
      break
    fi
  fi
  sleep 0.5
done

if [ "$HOME_READY" -ne 1 ]; then
  echo "error: Settings homepage with an exact visible navigation row was not detected after 4 captures; aborting without tapping" >&2
  if [ -s "$WORK/before.json" ]; then
    python3 "$WORK/smoke_eval.py" pick-target "$WORK/before.json" >/dev/null || true
  fi
  exit 1
fi

python3 "$WORK/smoke_eval.py" pick-target "$WORK/before.json" > "$WORK/target.json"
TAP_X=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tap_x"])' "$WORK/target.json")
TAP_Y=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tap_y"])' "$WORK/target.json")
TARGET_LABEL=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["label"])' "$WORK/target.json")

# 6. Perform tap via InputInjector.
run_dex_to "$WORK/tap.json" tap "$TAP_X" "$TAP_Y"

DEST_READY=0
for _ in 1 2 3 4; do
  if run_dex_to "$WORK/after.json" capture; then
    if python3 "$WORK/smoke_eval.py" check-dest "$WORK/before.json" "$WORK/after.json" "$WORK/target.json"; then
      DEST_READY=1
      break
    fi
  fi
  sleep 0.5
done

if [ "$DEST_READY" -ne 1 ]; then
  echo "error: tapping '$TARGET_LABEL' did not transition from Settings home to the destination screen after 4 captures" >&2
  exit 1
fi

run_dex_to "$WORK/back.json" key back
RETURN_READY=0
for _ in 1 2 3 4; do
  if run_dex_to "$WORK/returned.json" capture; then
    if python3 "$WORK/smoke_eval.py" check-return "$WORK/before.json" "$WORK/returned.json" "$WORK/target.json"; then
      RETURN_READY=1
      break
    fi
  fi
  sleep 0.5
done

if [ "$RETURN_READY" -eq 1 ]; then
  RETURN_READY_OK=true
else
  RETURN_READY_OK=false
  echo "error: Back did not return to Settings home showing '$TARGET_LABEL' after 4 captures" >&2
fi

"$ADB" -s "$DEVICE" shell rm -f "$DEX_REMOTE" "$ERR_REMOTE"
if "$ADB" -s "$DEVICE" shell "[ ! -e '$DEX_REMOTE' ] && [ ! -e '$ERR_REMOTE' ]"; then
  CLEANUP_OK=true
  CLEANED=1
else
  CLEANUP_OK=false
fi

python3 "$WORK/smoke_eval.py" report "$WORK" "$DEVICE" "$ANDROID_REL" "$ANDROID_SDK" "$DEVICE_MODEL" "$DEX_LOCAL" "$DEX_SIZE" "$DEX_SHA" "$CLEANUP_OK" "$DEX_REMOTE" "$RETURN_READY_OK"
