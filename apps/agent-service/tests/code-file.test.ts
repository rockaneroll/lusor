import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INTERACT_CODE_MAX_CHARS, main, readInteractCodeFile, type CodeFileStdin } from "../src/lusor-local.js";

const AGENT_SERVICE_DIR = resolve(import.meta.dir, "..");
const FAKE_SESSION_ID = `local-${randomUUID()}`;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lusor-code-file-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeChunkedStdin(chunks: Array<Uint8Array | string>): CodeFileStdin & { destroyed: boolean; chunksYielded: number } {
  const state = {
    destroyed: false,
    chunksYielded: 0,
    destroy() {
      state.destroyed = true;
    },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        if (state.destroyed) return;
        state.chunksYielded += 1;
        yield chunk;
      }
    },
  };
  return state;
}

async function runMainCaptured(argv: string[]): Promise<{ code: number; stdout: string }> {
  const out: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await main(argv);
    return { code, stdout: out.join("") };
  } finally {
    process.stdout.write = origWrite;
  }
}

describe("readInteractCodeFile", () => {
  test("reads a multi-line CRLF script and strips a single leading UTF-8 BOM", async () => {
    const dir = makeTempDir();
    const file = join(dir, "steps.js");
    const script = 'const snap = await phone.snapshot();\r\nreturn snap.elements.map((e) => e.text);\r\n';
    writeFileSync(file, `\uFEFF${script}`, "utf8");

    const result = await readInteractCodeFile(file);
    expect(result).toEqual({ ok: true, code: script });
  });

  test("strips only a single leading UTF-8 BOM", async () => {
    const dir = makeTempDir();
    const file = join(dir, "double-bom.js");
    writeFileSync(file, "\uFEFF\uFEFFreturn 1;\n", "utf8");

    const result = await readInteractCodeFile(file);
    expect(result).toEqual({ ok: true, code: "\uFEFFreturn 1;\n" });
  });

  test("reads multi-chunk UTF-8 stdin including split multi-byte characters", async () => {
    const raw = Buffer.from('\uFEFFconst label = "héllo 🌍";\nreturn label;\n', "utf8");
    const splitAt = raw.indexOf(0xf0) + 2;
    const stdin = makeChunkedStdin([raw.subarray(0, splitAt), raw.subarray(splitAt)]);

    const result = await readInteractCodeFile("-", { stdin });
    expect(result).toEqual({ ok: true, code: 'const label = "héllo 🌍";\nreturn label;\n' });
  });

  test("accepts exactly INTERACT_CODE_MAX_CHARS characters with a leading BOM", async () => {
    const dir = makeTempDir();
    const file = join(dir, "exact.js");
    const script = "a".repeat(INTERACT_CODE_MAX_CHARS);
    writeFileSync(file, `\uFEFF${script}`, "utf8");

    const result = await readInteractCodeFile(file);
    expect(result).toEqual({ ok: true, code: script });
  });

  test("refuses empty path, empty file, whitespace-only file, and BOM-only file", async () => {
    const dir = makeTempDir();
    const empty = join(dir, "empty.js");
    const whitespace = join(dir, "ws.js");
    const bomOnly = join(dir, "bom.js");
    writeFileSync(empty, "", "utf8");
    writeFileSync(whitespace, "  \r\n\t ", "utf8");
    writeFileSync(bomOnly, "\uFEFF \n", "utf8");

    const emptyPath = await readInteractCodeFile("");
    expect(emptyPath.ok).toBe(false);
    if (!emptyPath.ok) expect(emptyPath.error).toContain("--code-file");

    for (const file of [empty, whitespace, bomOnly]) {
      const res = await readInteractCodeFile(file);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toContain("--code-file");
    }

    const emptyStdin = await readInteractCodeFile("-", { stdin: makeChunkedStdin(["   \n"]) });
    expect(emptyStdin.ok).toBe(false);
    if (!emptyStdin.ok) expect(emptyStdin.error).toContain("--code-file");
  });

  test("refuses scripts over INTERACT_CODE_MAX_CHARS from file and runaway stdin", async () => {
    const dir = makeTempDir();
    const tooLong = join(dir, "too-long.js");
    writeFileSync(tooLong, "x".repeat(INTERACT_CODE_MAX_CHARS + 1), "utf8");

    const fileRes = await readInteractCodeFile(tooLong);
    expect(fileRes.ok).toBe(false);
    if (!fileRes.ok) expect(fileRes.error).toContain(String(INTERACT_CODE_MAX_CHARS));

    const hugeChunks = Array.from({ length: 100 }, () => Buffer.alloc(16 * 1024, 0x61));
    const stdin = makeChunkedStdin(hugeChunks);
    const stdinRes = await readInteractCodeFile("-", { stdin });
    expect(stdinRes.ok).toBe(false);
    if (!stdinRes.ok) expect(stdinRes.error).toContain(String(INTERACT_CODE_MAX_CHARS));
    expect(stdin.destroyed).toBe(true);
    expect(stdin.chunksYielded).toBeLessThan(10);
  });

  test("refuses missing files, directories, invalid UTF-8, and unreadable files cleanly", async () => {
    const dir = makeTempDir();
    const missing = join(dir, "missing.js");
    const badUtf8 = join(dir, "binary.bin");
    writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0x00, 0x01]));

    const missingRes = await readInteractCodeFile(missing);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.error).toContain("file not found");

    const dirRes = await readInteractCodeFile(dir);
    expect(dirRes.ok).toBe(false);
    if (!dirRes.ok) expect(dirRes.error).toContain("directory");

    const binRes = await readInteractCodeFile(badUtf8);
    expect(binRes.ok).toBe(false);
    if (!binRes.ok) expect(binRes.error).toContain("UTF-8");

    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      const unreadable = join(dir, "secret.js");
      writeFileSync(unreadable, "return 1;\n", "utf8");
      chmodSync(unreadable, 0o000);
      try {
        const res = await readInteractCodeFile(unreadable);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error).toContain("permission denied");
      } finally {
        chmodSync(unreadable, 0o600);
      }
    }
  });

  test("handles non-regular POSIX streams safely without hanging", async () => {
    if (process.platform === "win32") return;

    const devNullRes = await readInteractCodeFile("/dev/null");
    expect(devNullRes.ok).toBe(false);
    if (!devNullRes.ok) expect(devNullRes.error).toContain("non-empty");

    const devZeroRes = await readInteractCodeFile("/dev/zero");
    expect(devZeroRes.ok).toBe(false);
    if (!devZeroRes.ok) expect(devZeroRes.error).toContain(String(INTERACT_CODE_MAX_CHARS));
  });
});

describe("lusor-local interact --code-file", () => {
  test("refuses mutual exclusion, duplicate --code-file, and missing address or --id", async () => {
    const dir = makeTempDir();
    const scriptPath = join(dir, "valid.js");
    writeFileSync(scriptPath, "return 1;\n", "utf8");

    const cases: Array<{ argv: string[]; expectedText: string }> = [
      { argv: ["interact", "app://settings", "--code", "return 1;", "--code-file", scriptPath], expectedText: "pass one of" },
      { argv: ["interact", "app://settings", "--direct", '{"type":"state"}', "--code-file", scriptPath], expectedText: "pass one of" },
      { argv: ["interact", "app://settings", "--prompt", "open", "--code-file", scriptPath], expectedText: "pass one of" },
      { argv: ["interact", "--id", FAKE_SESSION_ID, "--stop", "--code-file", scriptPath], expectedText: "--stop takes only" },
      { argv: ["interact", "app://settings", "--code-file", scriptPath, "--code-file", scriptPath], expectedText: "given more than once" },
      { argv: ["interact", "--code-file", scriptPath], expectedText: "a --code-file turn needs an address" },
    ];

    for (const { argv, expectedText } of cases) {
      const { code, stdout } = await runMainCaptured(argv);
      expect(code).toBe(2);
      const parsed = JSON.parse(stdout) as { success: boolean; error: string };
      expect(parsed.success).toBe(false);
      expect(parsed.error).toContain("bad_request:");
      expect(parsed.error).toContain(expectedText);
    }
  });

  test("refuses missing, directory, empty, and oversized --code-file with exit code 2", async () => {
    const dir = makeTempDir();
    const empty = join(dir, "empty.js");
    const huge = join(dir, "huge.js");
    writeFileSync(empty, " \n", "utf8");
    writeFileSync(huge, "a".repeat(INTERACT_CODE_MAX_CHARS + 1), "utf8");

    for (const pathArg of [join(dir, "missing.js"), dir, empty, huge, ""]) {
      const { code, stdout } = await runMainCaptured(["interact", "app://settings", "--code-file", pathArg]);
      expect(code).toBe(2);
      const parsed = JSON.parse(stdout) as { success: boolean; error: string };
      expect(parsed.success).toBe(false);
      expect(parsed.error).toContain("bad_request:");
      expect(parsed.error).toContain("--code-file");
    }
  });

  test("loads valid --code-file from disk and piped stdin before session lookup", async () => {
    const dir = makeTempDir();
    const artifacts = join(dir, "artifacts");
    const scriptPath = join(dir, "valid.js");
    writeFileSync(scriptPath, "\uFEFFconst snap = await phone.snapshot();\r\nreturn snap.seq;\r\n", "utf8");

    const fileRun = await runMainCaptured([
      "interact",
      "--id",
      FAKE_SESSION_ID,
      "--artifacts",
      artifacts,
      "--code-file",
      scriptPath,
    ]);
    expect(fileRun.code).toBe(2);
    const fileParsed = JSON.parse(fileRun.stdout) as { error: string };
    expect(fileParsed.error).toContain("not_found:");

    const okStdin = Bun.spawnSync(
      ["bun", "run", "src/lusor-local.ts", "interact", "--id", FAKE_SESSION_ID, "--artifacts", artifacts, "--code-file", "-"],
      {
        cwd: AGENT_SERVICE_DIR,
        stdin: Buffer.from("const snap = await phone.snapshot();\nreturn snap.elements.length;\n", "utf8"),
      },
    );
    expect(okStdin.exitCode).toBe(2);
    const okStdinJson = JSON.parse(okStdin.stdout.toString()) as { error: string };
    expect(okStdinJson.error).toContain("not_found:");

    const emptyStdin = Bun.spawnSync(
      ["bun", "run", "src/lusor-local.ts", "interact", "app://settings", "--code-file", "-"],
      {
        cwd: AGENT_SERVICE_DIR,
        stdin: Buffer.from("   \n", "utf8"),
      },
    );
    expect(emptyStdin.exitCode).toBe(2);
    const emptyStdinJson = JSON.parse(emptyStdin.stdout.toString()) as { error: string };
    expect(emptyStdinJson.error).toContain("bad_request:");
    expect(emptyStdinJson.error).toContain("--code-file");
  });

  test("--help documents --code-file and direct state vs phone.snapshot() fields", async () => {
    const { code, stdout } = await runMainCaptured(["--help"]);
    expect(code).toBe(0);
    expect(stdout).toContain("--code-file <path");
    expect(stdout).toContain("Windows .cmd");
    expect(stdout).toContain("phone.snapshot()");
    expect(stdout).not.toContain("page.snapshot()");
    expect(stdout).toContain("{ref, frame, text, desc, id, class, value}");
    expect(stdout).toContain("{seq, app, title, elements}");
    expect(stdout).toContain("{ref, type, text, desc, res, box}");
  });
});
