import { describe, expect, test } from "bun:test";
import { adbRecoveryStep, parseAdbDevices } from "../src/adb-devices.js";

const NO_PERMISSIONS_HINT =
  "no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html]";

describe("parseAdbDevices", () => {
  test("reads serial, state and fields from adb devices -l", () => {
    const out = [
      "List of devices attached",
      "R3CN123456A            device usb:1-1 product:o1sxeea model:SM_G991B device:o1s transport_id:1",
      "192.168.1.20:5555      offline transport_id:2",
      "emulator-5554          unauthorized transport_id:3",
      "",
    ].join("\n");
    expect(parseAdbDevices(out)).toEqual([
      { serial: "R3CN123456A", state: "device", product: "o1sxeea", model: "SM_G991B", device: "o1s" },
      { serial: "192.168.1.20:5555", state: "offline" },
      { serial: "emulator-5554", state: "unauthorized" },
    ]);
  });

  test("keeps the two-word no permissions state whole, with and without -l", () => {
    const expected = [{ serial: "R3CN123456A", state: "no permissions" }];
    expect(parseAdbDevices(`List of devices attached\nR3CN123456A            ${NO_PERMISSIONS_HINT} usb:1-1 transport_id:4\n`)).toEqual(expected);
    expect(parseAdbDevices(`List of devices attached\nR3CN123456A\t${NO_PERMISSIONS_HINT}\n`)).toEqual(expected);
    expect(parseAdbDevices("R3CN123456A\tno permissions\n")).toEqual(expected);
  });

  test("skips daemon notices, the header and blank lines, and reads CRLF output", () => {
    const out = "* daemon not running; starting now at tcp:5037\r\n* daemon started successfully\r\nList of devices attached\r\nemulator-5554\tdevice\r\n\r\n";
    expect(parseAdbDevices(out)).toEqual([{ serial: "emulator-5554", state: "device" }]);
  });

  test("ignores key:value prefixes inside the state token when reading metadata fields", () => {
    expect(parseAdbDevices("R3CN123456A\tdevice:custom model:SM_G991B\n")).toEqual([
      { serial: "R3CN123456A", state: "device:custom", model: "SM_G991B" },
    ]);
  });
});

describe("adbRecoveryStep", () => {
  test("gives each known state its own step and any other state the general one", () => {
    expect(adbRecoveryStep("unauthorized")).toContain("authorization prompt");
    expect(adbRecoveryStep("offline")).toContain("Reconnect the offline Android phone");
    expect(adbRecoveryStep("no permissions")).toContain("udev rules");
    expect(adbRecoveryStep("recovery")).toContain("Check the state adb reports");
    expect(adbRecoveryStep("toString")).toContain("Check the state adb reports");
    expect(adbRecoveryStep("constructor")).toContain("Check the state adb reports");
    expect(adbRecoveryStep("__proto__")).toContain("Check the state adb reports");
  });
});
