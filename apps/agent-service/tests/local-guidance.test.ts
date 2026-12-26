import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DeviceDriver } from "@lusor/local/device-driver";
import type { MobileUseConfig } from "../src/extensions/mobile-use/contracts.js";
import { assembleSystemPrompt } from "../src/extensions/mobile-use/prompt.js";
import { defaultLocalGuidanceDir, runLocal } from "../src/run-local.js";
import * as sessionModule from "../src/session.js";
import type { RunConfig } from "../src/types.js";

const PACKAGE_SKILLS_DIR = resolve(import.meta.dir, "../skills");

function makePromptConfig(overrides: Partial<MobileUseConfig> = {}): MobileUseConfig {
  return {
    device_api_url: "",
    device_id: "local-device",
    platform: "android",
    session_id: "local-test-session",
    execution_id: "",
    control_url: "",
    completion_awakeable_id: "local-test-session",
    task: "Inspect Settings",
    agent_context: null,
    company_context: "",
    skills_applied: [],
    requested_effort: "",
    verify_work: false,
    customer_key_provider: "",
    output_schema: null,
    skills_dir: "",
    max_session_cost: 0,
    balance_cap_usd: null,
    frontier_balance_cap_usd: null,
    byok_fee_balance_cap_usd: null,
    credit_limit: false,
    balance_cap_credits: null,
    phone_pool_remaining_secs: null,
    phone_balance_cap_secs: null,
    video_pool_remaining_secs: null,
    video_balance_cap_secs: null,
    token_rate: "standard",
    adb_post_delay_ms: 0,
    stealth_input: false,
    target_user_id: null,
    public_api_base: "",
    replay_capture: false,
    recording_enabled: false,
    deviceless: false,
    orchestrator: false,
    recording_reserved_seconds: 0,
    recording_max_duration_secs: 0,
    recording_resume_after_park: false,
    park_recording_on_complete: false,
    interact_turn: false,
    device_privileged: false,
    device_a11y_engine: false,
    catalog_install_enabled: false,
    workspace_id: "",
    api_base_url: "",
    internal_api_token: "",
    vault_secret_ids: [],
    vault_enabled: false,
    request_secret_enabled: false,
    save_secret_enabled: false,
    halt_on_interruption: false,
    fresh_launch: false,
    ...overrides,
  };
}

let tempRoot: string;

beforeAll(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "lusor-local-guidance-"));
  mkdirSync(join(tempRoot, "custom/platform"), { recursive: true });
  writeFileSync(join(tempRoot, "custom/agent-guidelines.md"), "# Custom Guidelines\n");
  writeFileSync(join(tempRoot, "custom/platform/android.md"), "# Custom Android\n");
  mkdirSync(join(tempRoot, "empty"), { recursive: true });
});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("defaultLocalGuidanceDir", () => {
  test("falls back to the bundled skills directory when MOBILE_USE_SKILLS_DIR is unset", () => {
    expect(defaultLocalGuidanceDir({})).toBe(PACKAGE_SKILLS_DIR);
  });

  test("prefers MOBILE_USE_SKILLS_DIR when it contains agent-guidelines.md", () => {
    const custom = join(tempRoot, "custom");
    expect(defaultLocalGuidanceDir({ MOBILE_USE_SKILLS_DIR: `  ${custom}  ` })).toBe(custom);
  });

  test("falls back to bundled skills when MOBILE_USE_SKILLS_DIR is missing or lacks agent-guidelines.md", () => {
    expect(defaultLocalGuidanceDir({ MOBILE_USE_SKILLS_DIR: join(tempRoot, "does-not-exist") })).toBe(PACKAGE_SKILLS_DIR);
    expect(defaultLocalGuidanceDir({ MOBILE_USE_SKILLS_DIR: join(tempRoot, "empty") })).toBe(PACKAGE_SKILLS_DIR);
    expect(defaultLocalGuidanceDir({ MOBILE_USE_SKILLS_DIR: "   " })).toBe(PACKAGE_SKILLS_DIR);
  });
});

describe("assembleSystemPrompt with default local guidance", () => {
  test("loads agent-guidelines.md and platform/android.md without warnings", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const dir = defaultLocalGuidanceDir({});
      expect(dir).toBe(PACKAGE_SKILLS_DIR);
      const prompt = assembleSystemPrompt(makePromptConfig({ platform: "android", skills_dir: dir! }));
      expect(prompt).toContain("# Agent Guidelines");
      expect(prompt).toContain("# Android Platform Addendum");
      expect(prompt).not.toContain("# iOS Platform Addendum");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("loads agent-guidelines.md and platform/ios.md without warnings", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const dir = defaultLocalGuidanceDir({});
      expect(dir).toBe(PACKAGE_SKILLS_DIR);
      const prompt = assembleSystemPrompt(makePromptConfig({ platform: "ios", skills_dir: dir! }));
      expect(prompt).toContain("# Agent Guidelines");
      expect(prompt).toContain("# iOS Platform Addendum");
      expect(prompt).not.toContain("# Android Platform Addendum");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("runLocal default skills_dir", () => {
  const stubDriver = {} as DeviceDriver;

  test("defaults skills_dir via defaultLocalGuidanceDir when omitted", async () => {
    let seenReq: RunConfig | undefined;
    const spy = spyOn(sessionModule, "createMobileUseSession").mockImplementation(async (req) => {
      seenReq = req;
      throw new Error("stop before session start");
    });
    try {
      const outcome = await runLocal({
        task: "Check settings",
        platform: "android",
        artifactDir: join(tempRoot, "artifacts-default"),
        driver: stubDriver,
        silent: true,
      });
      expect(outcome.status).toBe("rejected");
      expect(seenReq?.skills_dir).toBe(defaultLocalGuidanceDir());
    } finally {
      spy.mockRestore();
    }
  });

  test("preserves an explicit request.skills_dir override", async () => {
    let seenReq: RunConfig | undefined;
    const spy = spyOn(sessionModule, "createMobileUseSession").mockImplementation(async (req) => {
      seenReq = req;
      throw new Error("stop before session start");
    });
    try {
      const custom = join(tempRoot, "custom");
      await runLocal({
        task: "Check settings",
        platform: "android",
        artifactDir: join(tempRoot, "artifacts-override"),
        driver: stubDriver,
        request: { skills_dir: custom },
        silent: true,
      });
      expect(seenReq?.skills_dir).toBe(custom);
    } finally {
      spy.mockRestore();
    }
  });
});
