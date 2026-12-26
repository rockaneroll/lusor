import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { getAgentDir, loadSkills } from "@earendil-works/pi-coding-agent";
import { appSkillRoots } from "./session.js";
import { isSkillName, type SkillLanguage } from "./skill-paths.js";

function load(path: string) {
  return loadSkills({ cwd: process.cwd(), agentDir: getAgentDir(), skillPaths: [path], includeDefaults: false });
}

/**
 * Resolves the path of a skill under test and throws when any skill there would be left out of a run.
 * A `SKILL.md` or `SKILL.ko.md` path stands for its folder, so the skill's reference files stay readable.
 */
export function checkedLocalSkill(given: string, language: SkillLanguage): string {
  if (!given.trim()) throw new Error("--skill needs the path of a skill folder or its SKILL.md");
  const named = resolve(given);
  if (!existsSync(named)) throw new Error(`--skill ${given}: ${named} does not exist`);
  const path = (basename(named) === "SKILL.md" || basename(named) === "SKILL.ko.md") && statSync(named).isFile() ? dirname(named) : named;
  const { skills, diagnostics } = load(path);
  const loaded = new Set(skills.map((skill) => skill.filePath));
  const broken = diagnostics.find((d) => d.type !== "collision" && !(d.path && loaded.has(d.path)));
  if (broken) throw new Error(`--skill ${given}: ${broken.path ?? path} cannot be loaded: ${broken.message}`);
  if (skills.length === 0) throw new Error(`--skill ${given}: no skill found in ${path}; a skill is a folder with a SKILL.md file`);
  for (const skill of skills) {
    const translated = join(skill.baseDir, "SKILL.ko.md");
    const koLoaded = language === "ko" && basename(skill.filePath) === "SKILL.md" && existsSync(translated) ? load(translated) : null;
    const files = koLoaded ? koLoaded.skills : [skill];
    if (files.length === 0) {
      throw new Error(`--skill ${given}: ${translated} cannot be loaded: ${koLoaded?.diagnostics[0]?.message ?? "its front matter needs a description"}`);
    }
    const misnamed = files.find((file) => !isSkillName(file.name));
    if (misnamed) {
      throw new Error(`--skill ${given}: ${misnamed.filePath} has the name "${misnamed.name}"; use lowercase letters, digits and hyphens`);
    }
  }
  return path;
}

/** Throws when a path holds no skill for the run's phone, which would otherwise run without the skill under test. */
export function requireLocalSkillsFor(paths: readonly string[], platform: "android" | "ios", language: SkillLanguage): void {
  for (const path of paths) {
    if (appSkillRoots([path], platform, false, "local", language).length === 0) {
      throw new Error(`--skill ${path} has no skill for ${platform}; check the platform in its front matter`);
    }
  }
}
