import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { MobileUseConfig } from "../../../apps/agent-service/src/extensions/mobile-use/contracts.js";
import { assembleSystemPrompt } from "../../../apps/agent-service/src/extensions/mobile-use/prompt.js";

const CLI_DIR = resolve(import.meta.dir, "..");
const DIST_DIR = join(CLI_DIR, "dist");
const DIST_SKILLS_DIR = join(DIST_DIR, "skills");
const SOURCE_SKILLS_DIR = resolve(CLI_DIR, "../../apps/agent-service/skills");

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function ensureBuilt(): void {
  if (existsSync(join(DIST_SKILLS_DIR, "agent-guidelines.md"))) return;
  const built = spawnSync("bun", ["run", "build"], { cwd: CLI_DIR, encoding: "utf8" });
  if (built.status !== 0) {
    throw new Error(`packages/cli build failed: ${built.stderr || built.stdout}`);
  }
}

function makePromptConfig(platform: "android" | "ios", skillsDir: string): MobileUseConfig {
  return {
    device_api_url: "",
    device_id: "local-device",
    platform,
    session_id: "cli-guidance-test",
    execution_id: "",
    control_url: "",
    completion_awakeable_id: "cli-guidance-test",
    task: "Inspect Settings",
    agent_context: null,
    company_context: "",
    skills_applied: [],
    requested_effort: "",
    verify_work: false,
    customer_key_provider: "",
    output_schema: null,
    skills_dir: skillsDir,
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
  };
}

describe("bundled CLI guidance", () => {
  test("build bundles agent-guidelines.md and platform addenda into dist/skills matching source", () => {
    ensureBuilt();
    for (const rel of ["agent-guidelines.md", "platform/android.md", "platform/ios.md"]) {
      const distFile = join(DIST_SKILLS_DIR, rel);
      const sourceFile = join(SOURCE_SKILLS_DIR, rel);
      expect(existsSync(distFile)).toBe(true);
      expect(readFileSync(distFile, "utf8")).toBe(readFileSync(sourceFile, "utf8"));
    }
  });

  test("dist/skills loads cleanly for android and ios with zero warnings", () => {
    ensureBuilt();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const androidPrompt = assembleSystemPrompt(makePromptConfig("android", DIST_SKILLS_DIR));
      expect(androidPrompt).toContain("# Agent Guidelines");
      expect(androidPrompt).toContain("# Android Platform Addendum");

      const iosPrompt = assembleSystemPrompt(makePromptConfig("ios", DIST_SKILLS_DIR));
      expect(iosPrompt).toContain("# Agent Guidelines");
      expect(iosPrompt).toContain("# iOS Platform Addendum");

      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("bundled module resolves sibling dist/skills when ../skills does not exist", async () => {
    ensureBuilt();
    const sandbox = mkdtempSync(join(tmpdir(), "lusor-cli-bundled-guidance-"));
    tempDirs.push(sandbox);
    const outDir = join(sandbox, "pkg/dist");
    const built = await Bun.build({
      entrypoints: [resolve(CLI_DIR, "../../apps/agent-service/src/run-local.ts")],
      outdir: outDir,
      target: "node",
      format: "esm",
      external: [
        "@earendil-works/pi-ai",
        "@earendil-works/pi-codemode",
        "@earendil-works/pi-coding-agent",
        "@silvia-odwyer/photon-node",
        "re2js",
        "smol-toml",
        "typebox",
        "yaml",
      ],
    });
    expect(built.success).toBe(true);
    symlinkSync(join(CLI_DIR, "node_modules"), join(sandbox, "pkg/node_modules"));
    cpSync(DIST_SKILLS_DIR, join(outDir, "skills"), { recursive: true });
    const mod = (await import(join(outDir, "run-local.js"))) as {
      defaultLocalGuidanceDir: (env?: Record<string, string | undefined>) => string | undefined;
    };
    expect(mod.defaultLocalGuidanceDir({})).toBe(join(outDir, "skills"));
  });
});
