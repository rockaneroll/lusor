export interface AdbDevice {
  readonly serial: string;
  readonly state: string;
  readonly model?: string;
  readonly product?: string;
  readonly device?: string;
}

/** Reads what `adb devices` prints, with or without `-l`. */
export function parseAdbDevices(stdout: string): AdbDevice[] {
  return stdout.split(/\r?\n/).flatMap((line): AdbDevice[] => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("List of devices") || trimmed.startsWith("*")) return [];
    const [serial, ...words] = trimmed.split(/\s+/);
    // adb writes "no permissions" as a two-word state, followed by a parenthesised hint.
    const twoWord = words[0] === "no" && words[1] === "permissions";
    const state = twoWord ? "no permissions" : words[0];
    if (!serial || !state) return [];
    const rest = twoWord ? words.slice(2) : words.slice(1);
    const field = (name: string) => rest.find((word) => word.startsWith(`${name}:`))?.slice(name.length + 1);
    const model = field("model");
    const product = field("product");
    const device = field("device");
    return [{ serial, state, ...(model ? { model } : {}), ...(product ? { product } : {}), ...(device ? { device } : {}) }];
  });
}

const RECOVERY_STEPS: ReadonlyMap<string, string> = new Map([
  [
    "unauthorized",
    "Accept the debugging authorization prompt on your Android phone (Wireless Debugging over Wi-Fi or USB debugging)",
  ],
  [
    "offline",
    "Reconnect the offline Android phone over USB, re-establish Wireless Debugging or adb connect, or restart the emulator",
  ],
  [
    "no permissions",
    "Give your user permission to access the phone over USB (on Linux, install the Android udev rules and add your user to the plugdev group)",
  ],
]);
const OTHER_STATE_STEP =
  "Check the state adb reports for the phone, then reconnect it over USB or Wi-Fi, or restart the emulator";

/** What to do about a phone in this adb state, as a sentence without its full stop. */
export function adbRecoveryStep(state: string): string {
  return RECOVERY_STEPS.get(state) ?? OTHER_STATE_STEP;
}

/** Why a phone that adb lists but cannot use is refused, and what to do about it. */
export function adbNotReady(device: AdbDevice): string {
  return `device ${device.serial} is not ready (adb state: ${device.state}). ${adbRecoveryStep(device.state)}, then try again`;
}
