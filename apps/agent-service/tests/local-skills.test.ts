import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DefaultResourceLoader, SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { checkedLocalSkill, requireLocalSkillsFor } from "../src/local-skills.js";
import { main } from "../src/lusor-local.js";
import * as runLocalModule from "../src/run-local.js";
import { appSkillRoots } from "../src/session.js";

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);

function skill(dir: string, frontMatter: string, file = "SKILL.md"): string {
  fs.mkdirSync(at(dir), { recursive: true });
  fs.writeFileSync(at(dir, file), `---\n${frontMatter}\n---\n# Skill\n`);
  return at(dir);
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "lusor-local-skills-"));
  skill("messages", "name: messages\ndescription: Texts\nplatform: android");
  skill("settings", "name: settings\ndescription: My settings\nplatform: android");
  skill("no-description", "name: no-description");
  skill("bad-yaml", "name: [oops\ndescription: x");
  skill("bad-name", "name: Bad Name\ndescription: x");
  skill("bad-ko", "name: bad-ko\ndescription: x");
  skill("bad-ko", "name: bad-ko", "SKILL.ko.md");
  skill("good-ko", "name: good-ko\ndescription: x");
  skill("good-ko", "name: good-ko\ndescription: Korean description", "SKILL.ko.md");
  skill("bad-ko-yaml", "name: bad-ko-yaml\ndescription: x");
  skill("bad-ko-yaml", "name: [oops\ndescription: x", "SKILL.ko.md");
  skill("mixed/good", "name: good\ndescription: x");
  skill("mixed/broken", "name: broken");
  fs.mkdirSync(at("empty"));
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** Runs the command with a stand-in for the phone run, and returns the skill paths it was started with. */
async function command(argv: string[]): Promise<{ exitCode: number; error?: string; skillPaths?: string[]; started: boolean }> {
  let out = "";
  const write = spyOn(process.stdout, "write").mockImplementation((chunk) => { out += String(chunk); return true; });
  const runLocal = spyOn(runLocalModule, "runLocal").mockResolvedValue({
    status: "resolved", payload: { status: "completed", output_mode: "official", answer: { summary: "done" } }, crawlPages: [],
  });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => Response.json({ value: { ready: true, ios: { runnerInstanceId: "r" }, os: { version: "26" } } }),
  });
  try {
    const exitCode = await main([...argv, "--wda-url", `http://127.0.0.1:${server.port}`, "--artifacts", at("artifacts")]);
    const body = JSON.parse(out) as { error?: string };
    return { exitCode, error: body.error, started: runLocal.mock.calls.length > 0, skillPaths: runLocal.mock.calls[0]?.[0].request?.skill_paths };
  } finally {
    await server.stop(true);
    write.mockRestore();
    runLocal.mockRestore();
  }
}

describe("checkedLocalSkill", () => {
  test("takes a skill folder, its SKILL.md or SKILL.ko.md, a relative path and a folder of skills", () => {
    expect(checkedLocalSkill(at("messages"), "en")).toBe(at("messages"));
    expect(checkedLocalSkill(at("messages", "SKILL.md"), "en")).toBe(at("messages"));
    expect(checkedLocalSkill(at("good-ko", "SKILL.ko.md"), "ko")).toBe(at("good-ko"));
    expect(checkedLocalSkill(path.relative(process.cwd(), at("messages")), "en")).toBe(at("messages"));
    expect(checkedLocalSkill(path.resolve(import.meta.dir, "../../../skills"), "ko")).toBe(path.resolve(import.meta.dir, "../../../skills"));
  });

  test.each([
    ["missing", "does not exist"],
    ["empty", "no skill found"],
    ["no-description", "description is required"],
    ["bad-yaml", "cannot be loaded"],
    ["bad-name", 'has the name "Bad Name"'],
    ["mixed", "description is required"],
  ])("refuses %s", (dir, message) => {
    expect(() => checkedLocalSkill(at(dir), "en")).toThrow(message);
  });

  test("checks the Korean file only when the run reads it", () => {
    expect(checkedLocalSkill(at("bad-ko"), "en")).toBe(at("bad-ko"));
    expect(() => checkedLocalSkill(at("bad-ko"), "ko")).toThrow("SKILL.ko.md cannot be loaded");
    expect(() => checkedLocalSkill(at("bad-ko-yaml"), "ko")).toThrow("SKILL.ko.md cannot be loaded");
  });

  test("refuses a skill for another platform", () => {
    expect(() => requireLocalSkillsFor([at("messages")], "android", "en")).not.toThrow();
    expect(() => requireLocalSkillsFor([at("messages")], "ios", "en")).toThrow("no skill for ios");
  });
});

describe("run --skill", () => {
  test("starts the run with the local skills ahead of the built-in ones", async () => {
    const result = await command(["run", "Text Anna", "--skill", at("mixed", "good"), "--skill", at("bad-ko")]);
    expect(result.exitCode).toBe(0);
    expect(result.skillPaths).toEqual([at("mixed", "good"), at("bad-ko"), ...runLocalModule.defaultLocalSkillPaths()]);
  });

  test("leaves the run's skills alone without the flag", async () => {
    const result = await command(["run", "Text Anna"]);
    expect(result.started).toBe(true);
    expect(result.skillPaths).toBeUndefined();
  });

  test("a wrong path, a broken skill, a blank value and another platform's skill stop before the run", async () => {
    for (const [value, message] of [[at("missing"), "does not exist"], [at("no-description"), "description is required"],
      ["", "needs the path"], [at("messages"), "no skill for ios"]] as const) {
      const result = await command(["run", "Text Anna", "--skill", value]);
      expect(result.exitCode).toBe(2);
      expect(result.error).toStartWith("bad_request: --skill");
      expect(result.error).toContain(message);
      expect(result.started).toBe(false);
    }
  });

  test("a local skill replaces the built-in skill of its name and the others stay loaded", async () => {
    const builtIn = runLocalModule.defaultLocalSkillPaths({});
    const names = async (paths: string[]) => {
      const loader = new DefaultResourceLoader({
        cwd: root, agentDir: getAgentDir(), settingsManager: SettingsManager.inMemory(), noExtensions: true, noSkills: true,
        noPromptTemplates: true, noThemes: true, noContextFiles: true,
        additionalSkillPaths: appSkillRoots(paths, "android", false, "test", "en").map((s) => s.filePath),
      });
      await loader.reload();
      return new Map(loader.getSkills().skills.map((s) => [s.name, s.filePath]));
    };
    const before = await names(builtIn);
    const after = await names([at("settings"), ...builtIn]);
    expect(before.has("settings")).toBe(true);
    expect(after.get("settings")).toBe(fs.realpathSync(at("settings", "SKILL.md")));
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  });
});
