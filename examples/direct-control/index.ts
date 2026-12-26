import { writeFile } from "node:fs/promises";
import Lusor from "@lusor/sdk";

interface SnapshotElement {
  ref: string;
  text: string;
  desc: string;
}

interface SnapshotScreen {
  seq: number;
  elements: SnapshotElement[];
}

interface DirectActionOutput {
  type: string;
  ok: boolean;
  code?: string;
  seq?: number;
  elements?: unknown[];
  screen?: unknown;
  screenshot?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSnapshotElements(raw: unknown): SnapshotElement[] {
  if (!Array.isArray(raw)) return [];
  const elements: SnapshotElement[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.ref !== "string" || item.ref.length === 0) continue;
    elements.push({
      ref: item.ref,
      text: typeof item.text === "string" ? item.text : "",
      desc: typeof item.desc === "string" ? item.desc : "",
    });
  }
  return elements;
}

function parseSnapshotScreen(raw: unknown): SnapshotScreen | null {
  if (!isRecord(raw) || typeof raw.seq !== "number" || !Number.isInteger(raw.seq)) return null;
  return {
    seq: raw.seq,
    elements: parseSnapshotElements(raw.elements),
  };
}

function parseDirectOutputs(rawOutput: string | null): DirectActionOutput[] {
  if (!rawOutput) return [];
  const parsed: unknown = JSON.parse(rawOutput);
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const results: DirectActionOutput[] = [];
  for (const item of items) {
    if (!isRecord(item) || typeof item.type !== "string" || typeof item.ok !== "boolean") continue;
    results.push({
      type: item.type,
      ok: item.ok,
      code: typeof item.code === "string" ? item.code : undefined,
      seq: typeof item.seq === "number" ? item.seq : undefined,
      elements: Array.isArray(item.elements) ? item.elements : undefined,
      screen: item.screen,
      screenshot: typeof item.screenshot === "string" ? item.screenshot : undefined,
    });
  }
  return results;
}

function findSearchElement(screen: SnapshotScreen): SnapshotElement | undefined {
  return screen.elements.find((el) => /search/i.test(`${el.text} ${el.desc}`));
}

async function saveScreenshot(location: string, outputPath: string): Promise<void> {
  const dataUrlPrefix = "data:image/png;base64,";
  if (location.startsWith(dataUrlPrefix)) {
    const buffer = Buffer.from(location.slice(dataUrlPrefix.length), "base64");
    await writeFile(outputPath, buffer);
    return;
  }
  const response = await fetch(location);
  if (!response.ok) {
    throw new Error(`Failed to download screenshot (${response.status}).`);
  }
  await writeFile(outputPath, Buffer.from(await response.arrayBuffer()));
}

const apiKey = process.env.LUSOR_API_KEY?.trim();
if (!apiKey) {
  throw new Error("Set LUSOR_API_KEY to an API key from the Lusor app (API keys).");
}

const lusor = new Lusor({ apiKey });

const phones = await lusor.devices.list();
const deviceId = process.env.LUSOR_DEVICE_ID?.trim();
const phone = deviceId ? phones.find((p) => p.id === deviceId) : phones.find((p) => p.connected);
if (!phone) {
  throw new Error(
    deviceId
      ? `Phone ${deviceId} not found in this workspace.`
      : "No connected phone. Add one in the Lusor app under Phones.",
  );
}

const initialTurn = await lusor.interact("app://settings", {
  device: phone.id,
  freshLaunch: true,
  direct: [{ type: "state" }],
});

try {
  if (!initialTurn.success || initialTurn.status !== "completed") {
    throw new Error(`Initial state turn failed: ${initialTurn.error ?? initialTurn.status}`);
  }

  const [stateResult] = parseDirectOutputs(initialTurn.output);
  const initialScreen = parseSnapshotScreen(stateResult);
  if (!initialScreen) {
    throw new Error("Could not read snapshot seq and elements from initial direct state turn.");
  }

  console.log(`Snapshot seq=${initialScreen.seq} (${initialScreen.elements.length} elements):`);
  for (const el of initialScreen.elements.slice(0, 10)) {
    const label = el.text || el.desc || "(unlabeled)";
    console.log(`  ${el.ref}: ${label}`);
  }

  const target = findSearchElement(initialScreen) ?? initialScreen.elements[0];
  let screenshotLocation: string | undefined;

  if (target) {
    let actionTurn = await lusor.interact(initialTurn.id, {
      direct: [
        { type: "tap", ref: target.ref, seq: initialScreen.seq },
        { type: "wait", ms: 600 },
        { type: "screenshot" },
      ],
    });

    if (actionTurn.status === "failed" && actionTurn.error?.startsWith("stale_ref:")) {
      const failedOutputs = parseDirectOutputs(actionTurn.output);
      const stale = failedOutputs.find((entry) => entry.code === "stale_ref");
      let freshScreen = stale ? parseSnapshotScreen(stale.screen) : null;

      if (!freshScreen) {
        const refreshTurn = await lusor.interact(initialTurn.id, {
          direct: [{ type: "state" }],
        });
        const [refreshed] = parseDirectOutputs(refreshTurn.output);
        freshScreen = parseSnapshotScreen(refreshed);
      }

      if (freshScreen) {
        const retryTarget = findSearchElement(freshScreen) ?? freshScreen.elements[0];
        if (retryTarget) {
          actionTurn = await lusor.interact(initialTurn.id, {
            direct: [
              { type: "tap", ref: retryTarget.ref, seq: freshScreen.seq },
              { type: "wait", ms: 600 },
              { type: "screenshot" },
            ],
          });
        }
      }
    }

    if (!actionTurn.success || actionTurn.status !== "completed") {
      throw new Error(`Direct tap turn failed: ${actionTurn.error ?? actionTurn.status}`);
    }

    const outputs = parseDirectOutputs(actionTurn.output);
    screenshotLocation = outputs.find((entry) => entry.type === "screenshot")?.screenshot;
  }

  if (screenshotLocation) {
    await saveScreenshot(screenshotLocation, "screenshot.png");
    console.log("Saved screenshot.png");
  }

  const codeTurn = await lusor.interact(initialTurn.id, {
    code: [
      "const snap = await phone.snapshot();",
      "return JSON.stringify({ seq: snap.seq, elementCount: snap.elements.length });",
    ].join(" "),
  });
  if (codeTurn.success && codeTurn.output) {
    console.log("Code turn snapshot summary:", codeTurn.output);
  }
} finally {
  await lusor.stopInteraction(initialTurn.id).catch(() => undefined);
}
