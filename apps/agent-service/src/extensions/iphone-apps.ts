import type { VerbOutcome } from "@lusor/local/device-driver";
import { MAX_APPS } from "@lusor/local/launchable-apps";

export interface IphoneApp { bundleId: string; name?: string }

export type IphoneAppsResult =
  | { ok: true; apps: IphoneApp[]; truncated: boolean }
  | { ok: false; unavailable: true }
  | { ok: false; reason: string };

export function parseIphoneApps(outcome: VerbOutcome): IphoneAppsResult {
  if (outcome.unsupported) return { ok: false, unavailable: true };
  if (!outcome.answered) return { ok: false, reason: outcome.error };
  const { reply } = outcome;
  if (reply.ok !== true) return { ok: false, reason: reply.error || reply.stderr || "the phone refused the read" };
  const listed = (reply.capture as { apps?: unknown } | null | undefined)?.apps;
  if (!Array.isArray(listed)) return { ok: false, reason: "the phone's reply had no app list" };
  const apps = listed.flatMap((entry: { bundle_id?: unknown; name?: unknown } | null): IphoneApp[] =>
    typeof entry?.bundle_id === "string" && entry.bundle_id
      ? [{ bundleId: entry.bundle_id, ...(typeof entry.name === "string" && entry.name ? { name: entry.name } : {}) }]
      : []);
  apps.sort((a, b) => (a.name ?? a.bundleId).localeCompare(b.name ?? b.bundleId));
  return { ok: true, apps: apps.slice(0, MAX_APPS), truncated: apps.length > MAX_APPS };
}

export function iphoneAppsText(result: IphoneAppsResult, openTool: "open_app" | "phone_open"): string {
  const onScreen = "Find the app on the home screen or with search (swipe down on the home screen) instead.";
  if (!result.ok) {
    return "unavailable" in result
      ? `list_apps: the installed-app list is not available on this iPhone yet. ${onScreen}`
      : `list_apps: can't list the apps on this iPhone (${result.reason}). ${onScreen}`;
  }
  return [
    `${result.apps.length} apps installed on this iPhone (bundle id, then name)${result.truncated ? `; list cut at ${MAX_APPS}` : ""}:`,
    ...result.apps.map((a) => (a.name ? `${a.bundleId}  ${a.name}` : a.bundleId)),
    `Open one with ${openTool}({app: <bundle id>}) using the exact bundle id from this list, never a guessed one. ` +
      "Apple's built-in apps (Settings, Safari, Messages…) may not be listed; open those from the home screen or by their bundle id.",
  ].join("\n");
}
