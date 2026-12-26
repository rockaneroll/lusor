import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INTERACT_CODE_MAX_CHARS } from "../../../apps/agent-service/src/lusor-local.js";

const CLI_DIR = resolve(import.meta.dir, "..");
const FAKE_LOCAL_ID = `local-${randomUUID()}`;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lusor-cli-code-file-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function runCli(
  argv: string[],
  options: { stdin?: string; env?: Record<string, string | undefined> } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  if (options.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  const proc = Bun.spawn(["bun", "run", "src/cli.ts", ...argv], {
    cwd: CLI_DIR,
    env,
    stdin: options.stdin !== undefined ? Buffer.from(options.stdin, "utf8") : undefined,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

describe("lusor cli interact --code-file", () => {
  test("--help documents --code-file and direct state vs phone.snapshot() field names", async () => {
    const { exitCode, stdout } = await runCli(["--help"]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("--code-file <path");
    expect(stdout).toContain("Windows .cmd");
    expect(stdout).toContain("phone.snapshot()");
    expect(stdout).toContain("{ref, frame, text, desc, id, class, value}");
    expect(stdout).toContain("{seq, app, title, elements}");
    expect(stdout).toContain("{ref, type, text, desc, res, box}");
  });

  test("--cloud reads --code-file from disk and stdin and posts it as code", async () => {
    const dir = makeTempDir();
    const scriptPath = join(dir, "multiline.js");
    const fileScript = 'const snap = await phone.snapshot();\r\nreturn snap.elements.length;\r\n';
    writeFileSync(scriptPath, `\uFEFF${fileScript}`, "utf8");

    const received: Array<{ method: string; path: string; body: unknown }> = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "POST") {
          const body = await req.json();
          received.push({ method: req.method, path: url.pathname, body });
          const id = url.pathname === "/v1/interact" ? "sess-cloud-1" : url.pathname.split("/").at(-1);
          return Response.json({ id, status: "processing" });
        }
        if (req.method === "GET" && url.pathname.startsWith("/v1/interact/")) {
          return Response.json(
            { id: url.pathname.split("/").at(-1), status: "completed", output: "3", error: null },
            { headers: { "x-lusor-interact-output-kind": "code" } },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const apiEnv = {
        LUSOR_API_URL: `http://127.0.0.1:${server.port}`,
        LUSOR_API_KEY: "test-api-key",
        LUSOR_NO_STAR_NUDGE: "1",
      };

      const fileRes = await runCli(["interact", "app://settings", "--code-file", scriptPath, "--cloud"], {
        env: apiEnv,
      });
      expect(fileRes.exitCode).toBe(0);
      expect(JSON.parse(fileRes.stdout)).toMatchObject({
        id: "sess-cloud-1",
        status: "completed",
        output: "3",
        outputKind: "code",
      });
      expect(received[0]).toEqual({
        method: "POST",
        path: "/v1/interact",
        body: { code: fileScript, url: "app://settings" },
      });

      const stdinScript = "const s = await phone.snapshot();\nreturn s.app;\n";
      const stdinRes = await runCli(["interact", "--id", "sess-cloud-1", "--code-file", "-", "--cloud"], {
        env: apiEnv,
        stdin: `\uFEFF${stdinScript}`,
      });
      expect(stdinRes.exitCode).toBe(0);
      expect(received[1]).toEqual({
        method: "POST",
        path: "/v1/interact/sess-cloud-1",
        body: { code: stdinScript },
      });
    } finally {
      server.stop(true);
    }
  });

  test("--cloud refuses invalid --code-file combinations and inputs before hitting the API", async () => {
    const dir = makeTempDir();
    const valid = join(dir, "valid.js");
    const empty = join(dir, "empty.js");
    const huge = join(dir, "huge.js");
    writeFileSync(valid, "return 1;\n", "utf8");
    writeFileSync(empty, "  \n", "utf8");
    writeFileSync(huge, "x".repeat(INTERACT_CODE_MAX_CHARS + 1), "utf8");

    const cases: Array<{ argv: string[]; stdin?: string; expectedText: string }> = [
      { argv: ["interact", "app://settings", "--code", "return 1;", "--code-file", valid, "--cloud"], expectedText: "pass one of" },
      { argv: ["interact", "app://settings", "--direct", '{"type":"state"}', "--code-file", valid, "--cloud"], expectedText: "pass one of" },
      { argv: ["interact", "app://settings", "--prompt", "open", "--code-file", valid, "--cloud"], expectedText: "pass one of" },
      { argv: ["interact", "--id", "sess-1", "--stop", "--code-file", valid, "--cloud"], expectedText: "--stop takes only" },
      { argv: ["interact", "app://settings", "--code-file", valid, "--code-file", valid, "--cloud"], expectedText: "given more than once" },
      { argv: ["interact", "--code-file", valid, "--cloud"], expectedText: "a --code-file turn needs an address" },
      { argv: ["interact", "app://settings", "--code-file", join(dir, "missing.js"), "--cloud"], expectedText: "file not found" },
      { argv: ["interact", "app://settings", "--code-file", dir, "--cloud"], expectedText: "directory" },
      { argv: ["interact", "app://settings", "--code-file", empty, "--cloud"], expectedText: "non-empty" },
      { argv: ["interact", "app://settings", "--code-file", huge, "--cloud"], expectedText: String(INTERACT_CODE_MAX_CHARS) },
      { argv: ["interact", "app://settings", "--code-file", "-", "--cloud"], stdin: " \r\n", expectedText: "non-empty" },
    ];

    for (const { argv, stdin, expectedText } of cases) {
      const res = await runCli(argv, { stdin, env: { LUSOR_API_KEY: undefined } });
      expect(res.exitCode).toBe(2);
      const parsed = JSON.parse(res.stdout) as { success: boolean; error: string };
      expect(parsed.success).toBe(false);
      expect(parsed.error).toContain("bad_request:");
      expect(parsed.error).toContain(expectedText);
    }
  });

  test("local mode forwards --code-file and stdin unchanged to lusor-local", async () => {
    const dir = makeTempDir();
    const artifacts = join(dir, "artifacts");

    const okStdin = await runCli(
      ["interact", "--id", FAKE_LOCAL_ID, "--artifacts", artifacts, "--code-file", "-"],
      { stdin: "const snap = await phone.snapshot();\nreturn snap.seq;\n" },
    );
    expect(okStdin.exitCode).toBe(2);
    expect(JSON.parse(okStdin.stdout)).toMatchObject({
      success: false,
      error: expect.stringContaining("not_found:"),
    });

    const emptyStdin = await runCli(["interact", "app://settings", "--code-file", "-"], {
      stdin: "   \n",
    });
    expect(emptyStdin.exitCode).toBe(2);
    expect(JSON.parse(emptyStdin.stdout)).toMatchObject({
      success: false,
      error: expect.stringContaining("bad_request: --code-file must contain a non-empty script"),
    });
  });
});
