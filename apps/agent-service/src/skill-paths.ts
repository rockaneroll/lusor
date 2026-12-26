import * as path from "node:path";

const SKILL_SCHEME = "skill://";

const NAME = /^[a-z0-9][a-z0-9-]*$/;

export const isSkillName = (name: string): boolean => NAME.test(name);

export type SkillLanguage = "en" | "ko";

function parseSkillLanguageTag(raw: string): SkillLanguage | null {
  const normalized = raw.trim().toLowerCase();
  if (/^ko(?:-[a-z0-9]+)*$/.test(normalized)) return "ko";
  if (/^en(?:-[a-z0-9]+)*$/.test(normalized)) return "en";
  return null;
}

export function resolveSkillLanguage(
  requested?: string,
  env: Record<string, string | undefined> = process.env,
): SkillLanguage {
  const explicit = typeof requested === "string" ? requested.trim() : "";
  if (explicit !== "") {
    const parsed = parseSkillLanguageTag(explicit);
    if (parsed !== null) return parsed;
    console.warn(`[agent-service] unrecognized skill_language '${explicit}'; falling back to 'en'`);
    return "en";
  }
  const fromEnv = typeof env.LUSOR_SKILL_LANG === "string" ? env.LUSOR_SKILL_LANG.trim() : "";
  if (fromEnv !== "") {
    const parsed = parseSkillLanguageTag(fromEnv);
    if (parsed !== null) return parsed;
    console.warn(`[agent-service] unrecognized LUSOR_SKILL_LANG '${fromEnv}'; falling back to 'en'`);
    return "en";
  }
  return "en";
}

export const isSkillUri = (p: string): boolean => p.startsWith(SKILL_SCHEME);

export interface ParsedSkillUri {
  name: string;
  rel: string;
  parts: readonly string[];
}

export function parseSkillUri(uri: string): ParsedSkillUri | null {
  const m = /^skill:\/\/([^/]+)\/([\s\S]*)$/.exec(uri);
  if (!m) return null;
  const name = m[1]!;
  const rel = m[2]!;
  if (rel === "" || rel.includes("\\") || rel.includes("\0") || rel.includes("%")) return null;
  const parts = rel.split("/");
  if (parts.some((s) => s === "" || s === "." || s === "..")) return null;
  return { name, rel, parts };
}

export function virtualizeSkillsBlock(xml: string): string {
  return xml.replace(/ *<skill>[\s\S]*?<\/skill>\n?/g, (block) => {
    const name = /<name>([^<]*)<\/name>/.exec(block)?.[1];
    const file = /<location>([^<]*)<\/location>/.exec(block)?.[1];
    if (name === undefined || file === undefined || !NAME.test(name)) return "";
    const base = path.posix.basename(file.replace(/\\/g, "/")).replace(/[^A-Za-z0-9._-]/g, "") || "SKILL.md";
    return block.replace(/<location>[^<]*<\/location>/, `<location>${SKILL_SCHEME}${name}/${base}</location>`);
  });
}

export const promptAsWritten = (session: { prompt(text: string, options?: { expandPromptTemplates?: boolean }): Promise<void> }, text: string): Promise<void> =>
  session.prompt(text, { expandPromptTemplates: false });

export function resolveSkillUri(uri: string, skillDirs: ReadonlyMap<string, string>): string | null {
  const parsed = parseSkillUri(uri);
  if (parsed === null) return null;
  const dir = skillDirs.get(parsed.name);
  if (dir === undefined) return null;
  return path.join(dir, ...parsed.parts);
}
