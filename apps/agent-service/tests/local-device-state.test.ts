import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const AGENT_SERVICE_DIR = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "lusor-device-state-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function lusorLocal(argv: string[], adbLine: string): { exitCode: number; body: unknown } {
  writeFileSync(join(dir, "adb"), `#!/bin/sh\ncat <<'OUT'\nList of devices attached\n${adbLine}\nOUT\n`, { mode: 0o755 });
  const res = Bun.spawnSync(["bun", "run", "src/lusor-local.ts", ...argv], {
    cwd: AGENT_SERVICE_DIR,
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`, LUSOR_WDA_URL: "http://127.0.0.1:9" },
    timeout: 15_000,
  });
  return { exitCode: res.exitCode, body: JSON.parse(res.stdout.toString()) };
}

const NO_PERMISSIONS =
  "R3CN123456A            no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:4";

describe("lusor-local with a phone adb cannot use", () => {
  test("devices lists the two-word no permissions state whole", () => {
    const { exitCode, body } = lusorLocal(["devices"], NO_PERMISSIONS);
    expect(exitCode).toBe(0);
    expect(body).toEqual([{ serial: "R3CN123456A", state: "no permissions" }]);
  });

  test("--device points a no permissions phone to USB permissions, not to USB debugging", () => {
    const { exitCode, body } = lusorLocal(["scrape", "app://settings", "--device", "R3CN123456A"], NO_PERMISSIONS);
    expect(exitCode).toBe(2);
    const { error } = body as { error: string };
    expect(error).toStartWith("device_route_unavailable: device R3CN123456A is not ready (adb state: no permissions). ");
    expect(error).toContain("udev rules");
    expect(error).not.toContain("USB debugging");
  });

  test("--device tells an offline phone to reconnect", () => {
    const { body } = lusorLocal(["scrape", "app://settings", "--device", "R3CN123456A"], "R3CN123456A            offline usb:1-1");
    expect((body as { error: string }).error).toContain("(adb state: offline). Reconnect the offline Android phone");
  });
});
