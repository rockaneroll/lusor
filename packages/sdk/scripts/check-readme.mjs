//   node scripts/check-readme.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const READMES = [join(pkg, "README.md"), join(pkg, "../../README.md")];

const IMPORTS = [
    'import { randomUUID } from "node:crypto";',
    'import Lusor, { Lusor as LusorApi } from "@lusor/sdk";',
    'import type { InteractResult, ListedDevice } from "@lusor/sdk";',
];

const STAND_INS = {
    lusor: "const lusor = new Lusor({ apiKey: process.env.LUSOR_API_KEY! });",
    agent: 'declare const agent: Awaited<ReturnType<typeof lusor.agents.create>>["data"];',
    deviceId: "declare const deviceId: string;",
    id: "declare const id: string;",
    turn: "declare const turn: InteractResult;",
    phone: "declare const phone: ListedDevice;",
};

const REMOVED = `import Lusor from "@lusor/sdk";

const lusor = new Lusor({ apiKey: "lusor_key" });
// @ts-expect-error a phone's calls are on its handle
lusor.devices.tap({ workspaceId: "w", deviceId: "d", x: 1, y: 1 });
// @ts-expect-error a phone's runs are on its handle
lusor.devices.sessions.create({ workspaceId: "w", deviceId: "d", prompt: "p" });
// @ts-expect-error app installs are on a phone's handle
lusor.appInstalls.list({ workspaceId: "w", deviceId: "d" });
// @ts-expect-error a phone's notification settings are on its handle
lusor.notifications.getSettings({ workspaceId: "w", deviceId: "d" });
// @ts-expect-error the handle fills in the workspace and the phone
await lusor.device("d").listApps({ workspaceId: "w", deviceId: "d" });
// @ts-expect-error direct control is interact({ device, direct })
await lusor.device("d").tap({ x: 1, y: 1 });
// @ts-expect-error direct control is interact({ device, direct })
lusor.device("d").getByText("General");
// @ts-expect-error a run's calls are on its handle
lusor.sessions.events({ id: "s" });
// @ts-expect-error the handle fills in the run's id
await lusor.session("s").status({ id: "s" });
// @ts-expect-error live view's signalling is not in the SDK
lusor.sessions.liveView;
// @ts-expect-error the v0 session shape is not in the SDK
lusor.sessions.getLegacy({ id: "s" });
// @ts-expect-error a dataset is made with datasets.create({ sessionId })
lusor.datasets.promote({ id: "s", run_id: "r" });
// @ts-expect-error scrape() and its start and status calls are the way in
lusor.scrapeTasks.create({ url: "app://settings" });
// @ts-expect-error agent() and its start and status calls are the way in
lusor.agentTasks.get({ id: "s" });
// @ts-expect-error crawl() and its start and status calls are the way in
lusor.crawlTasks.get({ id: "s" });
// @ts-expect-error interact() and its start and status calls are the way in
lusor.interactTasks.get({ id: "s" });
// @ts-expect-error map() is the way in
lusor.appMaps.read({ url: "app://settings" });
const task = await lusor.agent({ prompt: "p" });
// @ts-expect-error agent() answers no id: startAgent() returns the run's id
lusor.session(task.id);
// @ts-expect-error a scrape document's id is metadata.scrapeId
lusor.session((await lusor.scrape("app://settings")).id);
const page = await lusor.interact("app://settings");
// @ts-expect-error interact() with an address and no steps answers a scrape document: its id is metadata.scrapeId
lusor.session(page.id);
lusor.session(page.metadata.scrapeId);
lusor.session((await lusor.interact("app://settings", { prompt: "p" })).id);

const [phone] = await lusor.devices.list();
const fields: [string, string | null, boolean] = [phone.id, phone.name, phone.connected];
await lusor.notifications.list({ workspaceId: "w" });
const [run] = await lusor.sessions.list({ limit: 1 });
const runFields: [string, string, string] = [run.id, run.prompt, (await run.status()).status];
const started = await lusor.agents.turns.create({ id: "a", prompt: "p" });
const turnFields: [string, boolean] = [started.id, started.queued];
await lusor.datasets.create({ sessionId: "s", run_id: "r" });
export { fields, runFields, turnFields };
`;

function declared(code) {
    const names = new Set();
    for (const m of code.matchAll(/\b(?:const|let|var)\s+(\{[^}]*\}|\[[^\]]*\]|[A-Za-z_$][\w$]*)/g)) {
        const target = m[1];
        if (!/^[{[]/.test(target)) {
            names.add(target);
            continue;
        }
        for (const part of target.slice(1, -1).split(",")) {
            const name = part.includes(":") ? part.split(":")[1] : part;
            if (name.trim()) names.add(name.trim());
        }
    }
    return names;
}

function moduleOf(block) {
    const lines = block.split("\n");
    const ownImports = lines.filter((line) => line.startsWith("import "));
    const body = lines.filter((line) => !line.startsWith("import ")).join("\n");
    const isType = (line) => line.startsWith("import type ");
    const shared = IMPORTS.filter((line) => !ownImports.some((own) => isType(own) === isType(line) && own.endsWith(line.slice(line.lastIndexOf(" from ")))));
    const own = declared(body);
    const prelude = Object.entries(STAND_INS)
        .filter(([name]) => !own.has(name) && (name === "lusor" || new RegExp(`\\b${name}\\b`).test(body)))
        .map(([, line]) => line);
    return [...ownImports, ...shared, ...prelude, "", body, "export {};", ""].join("\n");
}

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const work = mkdtempSync(join(tmpdir(), "lusor-sdk-readme-"));
try {
    run("npm", ["run", "--silent", "build"], pkg);
    const tarball = run("npm", ["pack", "--silent", "--pack-destination", work], pkg).trim().split("\n").at(-1);
    const installed = join(work, "node_modules/@lusor/sdk");
    mkdirSync(installed, { recursive: true });
    run("tar", ["-xzf", join(work, tarball), "-C", installed, "--strip-components=1"], work);

    const src = join(work, "src");
    mkdirSync(src);
    let count = 0;
    for (const readme of READMES) {
        const blocks = [...readFileSync(readme, "utf8").matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]);
        for (const block of blocks) writeFileSync(join(src, `block-${String(++count).padStart(2, "0")}.ts`), moduleOf(block));
    }
    writeFileSync(join(src, "removed.ts"), REMOVED);
    writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module" }));

    for (const resolution of ["NodeNext", "Bundler"]) {
        const config = join(work, `tsconfig.${resolution}.json`);
        writeFileSync(
            config,
            JSON.stringify({
                compilerOptions: {
                    target: "ES2023",
                    lib: ["ES2023", "DOM"],
                    module: resolution === "Bundler" ? "ESNext" : "NodeNext",
                    moduleResolution: resolution,
                    strict: true,
                    skipLibCheck: false,
                    noEmit: true,
                    types: ["node"],
                    typeRoots: [join(pkg, "node_modules/@types")],
                },
                include: ["src/*.ts"],
            }),
        );
        execFileSync(join(pkg, "node_modules/.bin/tsc"), ["-p", config], { cwd: work, stdio: "inherit" });
        console.log(`${count} README block(s) and the removed calls type-check against ${tarball} (${resolution})`);
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
