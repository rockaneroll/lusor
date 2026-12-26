import { formatElements, type FormatOptions, type StructuredNode } from "@lusor/format";
import { androidTitleOf } from "@lusor/local/element-ids";
import { normalizeReadProjection } from "@lusor/local/interact-engine";
import { androidDeviceScreen, androidDeviceScreenNodes } from "../../device-screen.js";
import type { ScreenView } from "../../screen-reader.js";
import { toolRefusal } from "../../task-error.js";
import type { DeviceElement } from "../device-tools.js";
import type { IndexedElement } from "./elements.js";
import { type CaptureOptions, normalizeCapture } from "./arguments.js";
import type { CaptureBundle, CaptureBundleResult } from "./capture.js";
import type { PhoneOffline, MobileSession } from "./session.js";

type StatefulDeviceElement = DeviceElement & {
  checked?: boolean;
  selected?: boolean;
  disabled?: boolean;
  on?: boolean | null;
};

export type CaptureShown = {
  summary: string;
  capture: {
    snapshot_id: string;
    elements: string;
    element_count: number;
    screen_dimensions: string;
    screen_width?: number;
    screen_height?: number;
    seq?: number;
  };
  shown: string;
  headline?: string;
  settledSeq?: number;
};

export function createSettle(mobile: MobileSession) {
  const {
    config, console, captureUiViaSidecar, toFormatOptions, screenshotsBlocked,
    screenshotExposureError, requestScreenshot, isNonRetryableCaptureStatus, SCREEN_READ_FAILED_TEXT,
    commitCaptureSideEffects, nodesPackage,
  } = mobile;

  const resolvedCaptureApp = (nodes: readonly StructuredNode[], packageName?: string): string | undefined => {
    if (typeof mobile.captureApp === "function") return mobile.captureApp(nodes, packageName) || undefined;
    const observed = typeof mobile.readPolicy?.observedApp === "function"
      ? mobile.readPolicy.observedApp()
      : (mobile.readPolicy?.front?.at === mobile.deviceMutationSeq && mobile.readPolicy.front.observed === true
        ? mobile.readPolicy.front.app.trim()
        : "");
    return (
      packageName?.trim()
      || observed
      || nodesPackage(nodes, packageName)
    ) || undefined;
  };

  const POST_SETTLE_FIRST_MS = 300;
  const POST_SETTLE_GAP_MS = 100;
  const POST_SETTLE_FULL_VERBS = new Set(["start_app", "startApp", "stop_app", "stopApp", "open_app", "kill"]);

  const DAEMON_SETTLE_VERBS = new Set(["tap", "swipe", "type", "key", "clear", "back", "home", "recent"]);
  const DAEMON_SETTLE_CAP_MS = 1000;

  function daemonSettleMaxMs(verb: string, wanted: boolean): number {
    if (!wanted || config.platform !== "android" || !DAEMON_SETTLE_VERBS.has(verb)) return 0;
    return Math.max(0, Math.min(config.adb_post_delay_ms, DAEMON_SETTLE_CAP_MS));
  }

  function daemonSettleOf(json: { settle_ms?: unknown; settled?: unknown }): { settleMs: number; settled: boolean } | undefined {
    const ms = json.settle_ms;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || typeof json.settled !== "boolean") return undefined;
    return { settleMs: ms, settled: json.settled };
  }

  function postSettleSig(elements: string, interactive: readonly IndexedElement[]): string {
    return `${elements}\u0000${interactive.filter((e) => e.focused).map((e) => e.index).join(",")}`;
  }

  async function postActionWait(
    at: string, opts: CaptureOptions | null, signal: AbortSignal | undefined,
  ): Promise<{ aborted: boolean; bundle?: CaptureBundle }> {
    const max = config.adb_post_delay_ms;
    const action = mobile.postSettleAction;
    const daemon = action?.daemon;
    const started = Date.now() - (daemon?.settleMs ?? 0);
    const until = async (ms: number) => {
      const left = ms - (Date.now() - started);
      return left > 0 && (await mobile.sleepWithAbort(left, signal));
    };
    const done = (settled: boolean, skip: string | undefined, bundle?: CaptureBundle) => {
      console.info(`[post-wait] ${JSON.stringify({
        session_id: config.session_id, verb: action?.verb ?? null, at, waited_ms: Date.now() - started, max_ms: max, settled,
        ...(skip ? { skip } : {}), read_ms: mobile.uiReadMsEstimate === undefined ? null : Math.round(mobile.uiReadMsEstimate),
        ...(daemon ? { daemon_settle_ms: daemon.settleMs, daemon_settled: daemon.settled } : {}),
      })}`);
      return { aborted: false, bundle };
    };
    if (daemon?.settled) return done(true, "daemon_settled");
    const fits = (elapsed: number, reads: number) => mobile.uiReadMsEstimate !== undefined && elapsed + reads * mobile.uiReadMsEstimate <= max;
    const skip =
      daemon ? "daemon_not_settled"
      : opts === null || opts.ui === false ? "no_read"
      : opts.screenshot || opts.only || (opts.verbosity !== undefined && opts.verbosity !== "default") ? "read_format"
      : config.platform !== "android" ? "platform"
      : !action ? "no_action"
      : POST_SETTLE_FULL_VERBS.has(action.verb) ? "verb"
      : action.before === undefined ? "no_baseline"
      : !fits(POST_SETTLE_FIRST_MS + POST_SETTLE_GAP_MS, 2) ? "slow_reads"
      : undefined;
    if (!skip && action?.before !== undefined) {
      if (await until(POST_SETTLE_FIRST_MS)) return { aborted: true };
      const a = await captureUiViaSidecar(opts!, signal);
      if (a.ok && fits(Date.now() - started + POST_SETTLE_GAP_MS, 1)) {
        if (await mobile.sleepWithAbort(POST_SETTLE_GAP_MS, signal)) return { aborted: true };
        const b = await captureUiViaSidecar(opts!, signal);
        if (b.ok) {
          const sig = postSettleSig(b.bundle.elements, b.bundle.interactive);
          if (sig === postSettleSig(a.bundle.elements, a.bundle.interactive) && sig !== action.before) return done(true, undefined, b.bundle);
        }
      }
    }
    if (max > 0 && (await until(max))) return { aborted: true };
    return done(false, skip ?? "not_settled");
  }
  type MaybeCaptured = CaptureShown | { error: string; status?: number; code?: PhoneOffline["code"]; retryable?: boolean } | null;

  const screenshotOnlyCapture = (): CaptureShown => ({
    summary: "Screenshot requested. Call phone_snapshot to observe the UI.",
    capture: {
      snapshot_id: "",
      elements: "",
      element_count: 0,
      screen_dimensions: "unknown",
    },
    shown: "",
  });

  const viewCapture = (v: ScreenView, shown = v.text, seq?: number): CaptureShown => ({
    summary: `Read the screen from the screenshot: ${v.els.length} elements @ ${v.size.width}x${v.size.height}.`,
    capture: {
      snapshot_id: "",
      elements: "",
      element_count: v.els.length,
      screen_dimensions: `${v.size.width}x${v.size.height}`,
      screen_width: v.size.width,
      screen_height: v.size.height,
      ...(seq !== undefined ? { seq } : {}),
    },
    shown,
    headline: `Screen (${v.els.length} elements @ ${v.size.width}x${v.size.height})`,
  });

  const androidBundleEls = (bundle: CaptureBundle, format: FormatOptions): DeviceElement[] | null => {
    if (bundle.nodes.length === 0) return null;
    const rendered = androidDeviceScreenNodes(bundle.nodes, {
      ...(format.only ? { only: format.only } : {}),
      ...(format.verbosity ? { verbosity: format.verbosity } : {}),
    });
    const interactiveById = new Map(bundle.interactive.map((e) => [e.stable_id, e]));
    return rendered.map((n): StatefulDeviceElement => {
      const inter = interactiveById.get(n.stable_id);
      const label = n.text
        ? n.text
        : format.verbosity === "compact" && inter
          ? mobile.elementDisplayLabel(inter)
          : "";
      return {
        index: inter?.index ?? null,
        label,
        desc: n.content_desc ?? "",
        ident: n.resource_id ?? "",
        cls: n.class_name ?? "",
        frame: [
          n.bounds.left,
          n.bounds.top,
          n.bounds.right - n.bounds.left,
          n.bounds.bottom - n.bounds.top,
        ],
        ...(n.flags.checkable && typeof n.flags.checked === "boolean"
          ? { checked: n.flags.checked }
          : n.flags.checked === true
            ? { checked: true }
            : {}),
        ...(n.flags.selected === true ? { selected: true } : {}),
        ...(n.flags.enabled === false ? { disabled: true } : {}),
        ...(n.range ? { range: n.range } : {}),
      };
    });
  };

  const bundleCapture = (
    bundle: CaptureBundle,
    format: FormatOptions,
    shown = androidScreenJson(bundle, format),
    seq?: number,
  ): CaptureShown => {
    const base = toFormatOptions(bundle.options);
    const reformatted = bundle.nodes.length > 0 && (format.only !== base.only || format.verbosity !== base.verbosity)
      ? formatElements(bundle.nodes, format)
      : undefined;
    const elements = reformatted?.elements ?? bundle.elements;
    const elementCount = reformatted?.element_count ?? bundle.element_count;
    return {
      summary: `Captured ${elementCount} interactive element(s) @ ${bundle.screen_dimensions}.`,
      capture: {
        snapshot_id: bundle.snapshot_id,
        elements,
        element_count: elementCount,
        screen_dimensions: bundle.screen_dimensions,
        screen_width: bundle.screen_width,
        screen_height: bundle.screen_height,
        ...(seq !== undefined ? { seq } : {}),
      },
      shown,
    };
  };

  async function maybeCapture(
    captureField: unknown,
    signal: AbortSignal | undefined,
    postWaitVerb?: string,
    offerSettled = false,
    adoptEngine = true,
  ): Promise<MaybeCaptured> {
    const opts = normalizeCapture(captureField);
    const screenReader = await mobile.screenReaderFor(signal);
    const seq = mobile.deviceMutationSeq;
    const waited = postWaitVerb === undefined || screenReader ? undefined : await postActionWait(postWaitVerb, opts, signal);
    const settled = waited?.bundle;
    if (!opts) return null;
    if (opts.screenshot) {
      if (screenshotsBlocked()) return { error: screenshotExposureError, retryable: false };
      void (config.platform === "ios" ? mobile.keepStreamShot(signal) : requestScreenshot(signal));
    }
    if (opts.ui === false) return screenshotOnlyCapture();
    if (screenReader) {
      try {
        const v = await mobile.readScreenWithApp(screenReader, signal);
        await mobile.commitScreenRead(v);
        const adopted = adoptEngine
          ? mobile.interactEngine?.adoptRead({
              text: v.text,
              tree: v.text,
              els: v.els as DeviceElement[],
              size: v.size,
              source: "screen",
              ...(v.app ? { app: v.app } : {}),
              settled: true,
            }, { settled: true })
          : undefined;
        return viewCapture(v, adopted?.text ?? v.text, adopted?.seq);
      } catch (e) {
        if (signal?.aborted) throw e;
        const message = e instanceof Error ? e.message : "error";
        const refused = toolRefusal(e, message);
        const httpStatus = Number(/HTTP (\d{3})\b/u.exec(message)?.[1]);
        const terminal = screenshotsBlocked() || mobile.streamStop !== undefined || refused !== undefined
          || message.includes("system banner stayed")
          || (Number.isInteger(httpStatus) && isNonRetryableCaptureStatus(httpStatus));
        console.info(`[screen] ${JSON.stringify({ session_id: config.session_id, read: "failed", at: "post_action", error: message.slice(0, 120) })}`);
        return { error: refused ?? SCREEN_READ_FAILED_TEXT, ...(terminal ? { retryable: false } : {}) };
      }
    }
    const read: CaptureBundleResult = settled ? { ok: true, bundle: settled } : await captureUiViaSidecar(opts, signal);
    if (!read.ok) {
      return {
        error: read.error,
        status: read.status,
        ...(read.code ? { code: read.code } : {}),
        ...(read.retryable === false ? { retryable: false } : {}),
      };
    }
    const result = { ok: true as const, bundle: await mobile.chromeChecked(read.bundle, signal) };
    await commitCaptureSideEffects(result.bundle);
    const format = toFormatOptions(result.bundle.options);
    const rawShown = androidScreenJson(result.bundle, format);
    const els = androidBundleEls(result.bundle, format);
    if (els !== null) mobile.lastAndroidScreenEls = els;
    const app = resolvedCaptureApp(result.bundle.nodes, result.bundle.package_name);
    const projection = normalizeReadProjection({ only: format.only, verbosity: format.verbosity });
    const defaultFormat = !opts.only && (opts.verbosity === undefined || opts.verbosity === "default");
    const settledRead = offerSettled && !screenReader && !waited?.aborted && defaultFormat && seq === mobile.deviceMutationSeq;
    const adopted = adoptEngine
      ? mobile.interactEngine?.adoptRead({
          text: rawShown,
          tree: result.bundle.elements,
          els: els ?? mobile.lastAndroidScreenEls ?? mobile.directScreen?.els() ?? [],
          size: mobile.lastCaptureSize ?? { width: result.bundle.screen_width ?? 0, height: result.bundle.screen_height ?? 0 },
          source: "tree",
          ...(app ? { app } : {}),
          ...(projection ? { projection } : {}),
          settled: Boolean(settledRead),
        }, { settled: Boolean(settledRead) })
      : undefined;
    return {
      ...(settledRead ? { settledSeq: seq } : {}),
      ...bundleCapture(result.bundle, format, adopted?.text ?? rawShown, adopted?.seq),
    };
  }

  function androidScreenJson(bundle: CaptureBundle, opts: FormatOptions): string {
    return JSON.stringify(androidDeviceScreen(bundle.nodes, {
      app: resolvedCaptureApp(bundle.nodes, bundle.package_name),
      title: androidTitleOf(bundle.elements),
      ...(opts.only ? { only: opts.only } : {}),
      ...(opts.verbosity ? { verbosity: opts.verbosity } : {}),
    }));
  }

  async function withMaybeCapture(
    captureField: unknown,
    signal: AbortSignal | undefined,
    baseText: string,
    baseDetails: Record<string, unknown>,
    postWaitVerb?: string,
    offerSettled = false,
  ): Promise<{ content: { type: "text"; text: string }[]; details: Record<string, unknown> }> {
    return captureReply(baseText, baseDetails, await maybeCapture(captureField, signal, postWaitVerb, offerSettled));
  }

  function captureReply(
    baseText: string,
    baseDetails: Record<string, unknown>,
    cap: MaybeCaptured,
  ): { content: { type: "text"; text: string }[]; details: Record<string, unknown> } {
    if (cap === null) {
      return {
        content: [{ type: "text", text: baseText }],
        details: baseDetails,
      };
    }
    if ("error" in cap) {
      return {
        content: [{
          type: "text",
          text: `${baseText}\n\n(capture failed: ${cap.error})`,
        }],
        details: { ...baseDetails, capture_error: cap.error, capture_status: cap.status },
      };
    }
    const text =
      `${baseText}\n\n` +
      `${cap.headline ?? `UI state (${cap.capture.element_count} interactive @ ${cap.capture.screen_dimensions})`}:\n` +
      cap.shown;
    return {
      content: [{ type: "text", text }],
      details: { ...baseDetails, capture: cap.capture,
        ...(cap.settledSeq !== undefined ? { settled_capture: { screen: cap.shown, seq: cap.settledSeq } } : {}) },
    };
  }

  return {
    daemonSettleMaxMs, daemonSettleOf, postSettleSig, maybeCapture, withMaybeCapture,
    androidScreenJson, postActionWait,
  };
}
