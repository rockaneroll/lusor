import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";
import type { BunPlugin } from "bun";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const harness = join(root, "../../apps/agent-service");
const checkout = resolve(root, "../..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> };
const dependencies = Object.keys(pkg.dependencies);

function fail(message: string): never {
  console.error(`build: ${message}`);
  process.exit(1);
}

for (const [name, spec] of Object.entries(pkg.dependencies)) {
  if (!/^[\^~]?\d+\.\d+\.\d+$/.test(spec)) fail(`dependency ${name}@${spec} is not a version from the npm registry`);
}

for (const dir of [join(root, "../local"), harness]) {
  if (spawnSync("bun", ["install", "--frozen-lockfile"], { cwd: dir, stdio: "inherit" }).status !== 0) fail(`bun install failed in ${dir}`);
}

// Bun inlines a bundled module's __dirname as the build machine's path; import.meta.dirname resolves where the package is installed.
const portableSource: BunPlugin = {
  name: "portable-source",
  setup(build) {
    build.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
      const text = (await Bun.file(path).text()).replaceAll("__dirname", "import.meta.dirname");
      return { contents: path.endsWith("/lusor-local.ts") ? text.replaceAll("lusor-local", "lusor") : text, loader: "ts" };
    });
  },
};

rmSync(dist, { recursive: true, force: true });
const result = await Bun.build({
  entrypoints: [join(root, "src/cli.ts")],
  outdir: dist,
  target: "node",
  format: "esm",
  splitting: true,
  external: dependencies.flatMap((name) => [name, `${name}/*`]),
  plugins: [portableSource],
});
if (!result.success) fail(result.logs.join("\n"));

copyFileSync(join(harness, "config.toml"), join(dist, "config.toml"));
cpSync(join(harness, "skills"), join(dist, "skills"), { recursive: true });
for (const file of ["agent-guidelines.md", "platform/android.md", "platform/ios.md"]) {
  if (!statSync(join(dist, "skills", file), { throwIfNoEntry: false })?.isFile()) {
    fail(`dist/skills/${file} is missing`);
  }
}
chmodSync(join(dist, "cli.js"), 0o755);

const allowed = new Set([...dependencies, ...builtinModules]);
for (const file of readdirSync(dist).filter((name) => name.endsWith(".js"))) {
  const text = readFileSync(join(dist, file), "utf8");
  const imports = /^(?:import\b|export\b|\})[^"'\n]*["']([^"']+)["'];?$|\b(?:import|__require)\(\s*["']([^"']+)["']\s*\)/gm;
  for (const match of text.matchAll(imports)) {
    const specifier = match[1] ?? match[2]!;
    if (specifier.startsWith(".") || specifier.startsWith("node:")) continue;
    const parts = specifier.split("/");
    const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
    if (!allowed.has(name)) fail(`dist/${file} imports ${specifier}, which package.json does not list`);
  }
  if (/lusor-local(?!\.ts)/.test(text)) fail(`dist/${file} still names lusor-local`);
  if (text.includes(checkout)) fail(`dist/${file} holds the build machine's path ${checkout}`);
}
console.log(`build: ${result.outputs.map((output) => output.path.slice(root.length + 1)).join(", ")}`);
