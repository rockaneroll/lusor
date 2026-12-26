#!/usr/bin/env node
/**
 * Zero-hardware starter verification for phone-cli.
 *
 * Checks:
 * 1. `skill show` returns the built-in phone skill markdown.
 * 2. `mcp` responds to JSON-RPC 2.0 `initialize` and `tools/list` with all 11 tools.
 * 3. `doctor --json` returns valid structured readiness JSON even with no phone attached.
 *
 * Override the CLI command with PHONE_CLI_CMD (default: "npx -y phone-cli@0.1.0").
 */

import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const DEFAULT_CLI_ARGV = ["npx", "-y", "phone-cli@0.1.0"];
const DEFAULT_TIMEOUT_MS = 60_000;

export const EXPECTED_MCP_TOOLS = [
  "phone_devices",
  "phone_doctor",
  "phone_snapshot",
  "phone_tap",
  "phone_type",
  "phone_swipe",
  "phone_scroll",
  "phone_press",
  "phone_open",
  "phone_screenshot",
  "phone_cdp",
];

/**
 * Splits a PHONE_CLI_CMD override into [command, ...args].
 * Accepts a JSON string array or a whitespace-separated command string.
 * @param {string | undefined} raw
 * @returns {string[]}
 */
export function resolveCliArgv(raw = process.env.PHONE_CLI_CMD) {
  if (!raw || !raw.trim()) {
    return [...DEFAULT_CLI_ARGV];
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((part) => typeof part === "string" && part.length > 0)) {
      throw new Error("PHONE_CLI_CMD JSON array must contain non-empty strings.");
    }
    return parsed;
  }
  return trimmed.split(/\s+/);
}

/**
 * Runs a child command with optional stdin input and timeout.
 * @param {string[]} argv
 * @param {{ stdin?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
export function runCommand(argv, options = {}) {
  const [command, ...args] = argv;
  const timeoutMs = options.timeoutMs ?? Number(process.env.PHONE_CLI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${argv.join(" ")}`));
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

/**
 * Verifies `skill show`, `mcp` (11 tools), and `doctor --json` with no connected phone.
 * @param {string[]} [cliArgv]
 */
export async function verifyNoPhone(cliArgv = resolveCliArgv()) {
  console.log(`Using CLI: ${cliArgv.join(" ")}`);

  const skillRes = await runCommand([...cliArgv, "skill", "show"]);
  if (skillRes.code !== 0) {
    throw new Error(`skill show failed (exit ${skillRes.code}): ${skillRes.stderr || skillRes.stdout}`);
  }
  if (!skillRes.stdout.includes("name: phone") || !skillRes.stdout.includes("phone snapshot")) {
    throw new Error("skill show output did not include expected phone skill content.");
  }
  console.log(`PASS 1/3 skill show (${skillRes.stdout.trim().split("\n").length} lines)`);

  const mcpInput = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "phone-cli-starter", version: "0.1.0" },
      },
    }),
    JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    }),
  ].join("\n") + "\n";

  const mcpRes = await runCommand([...cliArgv, "mcp"], { stdin: mcpInput });
  if (mcpRes.code !== 0) {
    throw new Error(`mcp exited with ${mcpRes.code}: ${mcpRes.stderr || mcpRes.stdout}`);
  }

  const messages = mcpRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));

  const initMsg = messages.find((msg) => msg.id === 1);
  if (!initMsg?.result?.serverInfo?.name) {
    throw new Error(`mcp initialize response missing serverInfo: ${mcpRes.stdout}`);
  }

  const listMsg = messages.find((msg) => msg.id === 2);
  const tools = listMsg?.result?.tools;
  if (!Array.isArray(tools)) {
    throw new Error(`mcp tools/list response missing tools array: ${mcpRes.stdout}`);
  }

  const toolNames = tools.map((tool) => tool.name);
  const missingTools = EXPECTED_MCP_TOOLS.filter((name) => !toolNames.includes(name));
  if (toolNames.length !== EXPECTED_MCP_TOOLS.length || missingTools.length > 0) {
    throw new Error(
      `Expected ${EXPECTED_MCP_TOOLS.length} MCP tools (${EXPECTED_MCP_TOOLS.join(", ")}), got ${toolNames.length} (${toolNames.join(", ")})`,
    );
  }
  console.log(
    `PASS 2/3 mcp (${initMsg.result.serverInfo.name} ${initMsg.result.serverInfo.version ?? ""}: ${toolNames.length} tools)`.replace(/\s+:/, ":"),
  );

  const doctorRes = await runCommand([...cliArgv, "doctor", "--json"]);
  let doctor;
  try {
    doctor = JSON.parse(doctorRes.stdout);
  } catch (err) {
    throw new Error(`doctor --json did not return valid JSON (exit ${doctorRes.code}): ${doctorRes.stdout || doctorRes.stderr}`);
  }

  if (
    typeof doctor.ok !== "boolean" ||
    typeof doctor.platform !== "string" ||
    !Array.isArray(doctor.checks) ||
    typeof doctor.ready !== "object" ||
    doctor.ready === null
  ) {
    throw new Error(`doctor --json payload missing required fields: ${doctorRes.stdout}`);
  }

  const readyTargets = Object.entries(doctor.ready)
    .filter(([, value]) => value === true)
    .map(([key]) => key);
  const readyLabel = readyTargets.length > 0 ? readyTargets.join(", ") : "none attached";
  console.log(
    `PASS 3/3 doctor --json (version=${doctor.version ?? "unknown"}, platform=${doctor.platform}, checks=${doctor.checks.length}, ready=${readyLabel})`,
  );

  console.log("All 3 zero-hardware checks passed.");
  return {
    skillLines: skillRes.stdout.trim().split("\n").length,
    mcpServer: initMsg.result.serverInfo,
    mcpTools: toolNames,
    doctor,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  verifyNoPhone().catch((err) => {
    console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
