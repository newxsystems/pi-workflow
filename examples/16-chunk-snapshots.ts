// Example 16: chunk workspace snapshots. A directory checkpoint of a workspace that is not a git repository; a branch
// restores it before its first live step, and a second checkpoint copies only the chunks that changed. The workspaces
// live in a fresh folder under the system's temporary directory, never inside this repository.
import { execFile } from "node:child_process";
import { mkdir, readFile, readlink, readdir, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineWorkflow,
  openHost,
  serveHttp,
  type EnvironmentDefinition,
  type EnvironmentReference,
  type Host,
  type HttpServer,
  type RunId,
  type RunInfo,
  type Runs,
  type SnapshotOptions,
  type WorkspaceHandle,
} from "../src/index.ts";

type Checkpoint = { method: string; files: number; bytes: number; manifest: string };

const Text = obj({ text: str() });

const TOKEN = "example-16-token";
const runCli = promisify(execFile);
const dataDir = join(import.meta.dirname, "..", "data");
const workDir = join(dataDir, "example-16");
const database = join(workDir, "example-16.sqlite");
const fixtureRoot = join(tmpdir(), "pi-workflows-example-16");
const realRoot = join(fixtureRoot, "workspaces");
const mountRoot = join(fixtureRoot, "mount");
const objectRoot = `${database}.snapshots/chunks/objects`;
const BIG_BYTES = 4 * 1024 * 1024 + 128 * 1024;
/** What the research workspace's onRestore writes: the same bytes as docs/a.txt, so it adds no chunk of its own. */
const RESTORE_TEXT = "one\\ntwo\\n";

console.log("Example 16: chunk workspace snapshots");

const mounted = (workspace: string): string => join(mountRoot, workspace);
const executionDir = (executionId: number, workspace: string): string => join(realRoot, String(executionId), workspace);

/**
 * The example's own environment kind: a fresh host directory per execution and workspace, mounted at a stable path,
 * so the same workspace name is a different folder in every execution. Both live outside this repository.
 */
function directoryEnvironment(): EnvironmentDefinition {
  return {
    kind: "dir",
    freshWorkspace: true,
    async check(reference, scope) {
      if (reference.kind !== "dir") return `a dir environment has kind "dir", not "${reference.kind}"`;
      const workspace = reference["workspace"];
      if (typeof workspace !== "string" || !/^[a-z0-9-]{1,32}$/.test(workspace)) {
        return `workspace "${String(workspace)}" must match [a-z0-9-]{1,32}`;
      }
      const real = executionDir(scope.executionId, workspace);
      await mkdir(real, { recursive: true });
      await mount(workspace, real);
      return undefined;
    },
    create(reference, scope) {
      const workspace = reference["workspace"];
      if (typeof workspace !== "string") throw new Error("a dir environment needs a workspace name");
      return new NodeExecutionEnv({ cwd: executionDir(scope.executionId, workspace) });
    },
  };
}

/** Points one workspace's stable path at the execution's own directory, like a volume mounted at a fixed path. */
async function mount(workspace: string, real: string): Promise<void> {
  await mkdir(mountRoot, { recursive: true });
  const link = mounted(workspace);
  if (await readlink(link).then((target) => target === real, () => false)) return;
  const temp = `${link}.${String(Date.now())}`;
  await symlink(real, temp, "dir");
  await rename(temp, link);
}

const RESEARCH: EnvironmentReference = { kind: "dir", workspace: "research" };
const SLOW: EnvironmentReference = { kind: "dir", workspace: "slow" };
const snapshots: Record<string, SnapshotOptions> = {
  research: {
    method: "chunks",
    path: mounted("research"),
    maxBytes: 64 * 1024 * 1024,
    exclude: ["node_modules"],
    onRestore: ["node", "-e", `require('node:fs').writeFileSync('restored.txt', '${RESTORE_TEXT}')`],
  },
  slow: {
    method: "chunks",
    path: mounted("slow"),
    maxBytes: 64 * 1024 * 1024,
    exclude: ["node_modules"],
    onRestore: [
      "node", "-e",
      "require('node:fs').writeFileSync('../restore-started.txt', '1'); " +
        "setTimeout(() => require('node:fs').writeFileSync('slow.txt', 'slow done\\n'), 2000)",
    ],
  },
};

/** A session in the workspace, so a branch can tell the workspace was used and must restore it (MB2 rule 7). */
const worker = defineAgent({
  name: "worker",
  instructions: "You are example 16. Look at the workspace, then finish.",
  environmentTools: ["read", "bash"],
  maxTurns: 5,
});

/** The source run fails at its check step; the branch that starts there runs the same step live. */
let failCheck = true;

function demoWorkflow(name: string, reference: EnvironmentReference, extraFile: string) {
  const workspaceName = reference["workspace"];
  if (typeof workspaceName !== "string") throw new Error("the example's workspaces need names");
  const path = mounted(workspaceName);
  return defineWorkflow({
    name,
    version: 1,
    input: obj({ id: str() }),
    async run(ctx) {
      await ctx.step("setup", async ({ workspace }) => setup(await workspace(reference), path));
      await ctx.agent("inspect", {
        agent: "worker",
        session: "main",
        prompt: `[inspect] ${workspaceName}`,
        schema: Text,
        environment: reference,
      });
      await ctx.checkpoint("after-setup", { environment: reference });
      const state = await ctx.step("check", async ({ workspace }) => {
        if (failCheck) throw new Error(`the example fails ${name} at this step`);
        return verify(await workspace(reference), path, extraFile);
      });
      await ctx.step("change", async ({ workspace }) => {
        const handle = await workspace(reference);
        await handle.writeFile(`${path}/docs/a.txt`, "one\ntwo\nthree\n");
        return null;
      });
      await ctx.checkpoint("after-change", { environment: reference });
      return state;
    },
  });
}

const research = demoWorkflow("mb3-research", RESEARCH, "restored.txt");
const slow = demoWorkflow("mb3-slow", SLOW, "slow.txt");
const workflows = [research, slow];

await mkdir(dataDir, { recursive: true });
await cleanup();
await mkdir(workDir, { recursive: true });

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 20 }, () => async (_context: TranscriptContext) => {
  await delay(5);
  return fauxAssistantMessage(fauxToolCall("finish", { value: { text: "looked" } }), { stopReason: "toolUse" });
});
faux.setResponses(responses);

const opened = (): Promise<Host> =>
  openHost({
    database,
    workflows,
    agents: [worker],
    environments: { dir: directoryEnvironment() },
    snapshots,
    models,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 1 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });

let host = await opened();
let api = await serveHttp(host, { port: 0, token: TOKEN });
try {
  // 1. A source run: a tree with nested folders, a link, an executable, a large file and an excluded folder.
  failCheck = true;
  const sourceA = await host.runs.start(research, "A-1", { id: "A-1" });
  await failed(host.runs, sourceA.id, "the source run");
  failCheck = false;
  const setupA = await checkpointOf(host, sourceA.id, "after-setup");
  console.log(`source ${sourceA.id} checkpoint after-setup: ${JSON.stringify(setupA)}`);
  if (setupA.method !== "chunks" || setupA.files !== 4) {
    throw new Error(`The source checkpoint is ${JSON.stringify(setupA)}, not a chunks snapshot of four files`);
  }
  const before = await objectCount(objectRoot);
  console.log(`chunks in the store after the first checkpoint: ${before}`);

  // 2. The branch restores the tree exactly, without the excluded folder, and with onRestore run.
  const branchA = await branchOf(host.runs, sourceA.id, "check");
  const stateA = resultOf(await completed(host.runs, branchA, "the branch of the source run"));
  console.log(`branch ${branchA} result: ${JSON.stringify(stateA)}`);
  check(stateA, "one\ntwo\n");
  const after = await objectCount(objectRoot);
  console.log(`chunks in the store after the branch's second checkpoint: ${after}; copied by it: ${after - before}`);
  if (after - before !== 1) {
    throw new Error(`The branch's second checkpoint copied ${after - before} chunks, not the one that changed`);
  }

  // 3. The host closed and opened while a restore of another workspace was under way.
  failCheck = true;
  const sourceB = await host.runs.start(slow, "B-1", { id: "B-1" });
  await failed(host.runs, sourceB.id, "the slow source run");
  failCheck = false;
  const branchB = await branchOf(host.runs, sourceB.id, "check");
  await until("the branch's onRestore to start", async () => {
    const marker = join(realRoot, String(branchB), "restore-started.txt");
    return readFile(marker, "utf8").catch(() => undefined);
  });
  await api.close();
  await host.close();
  host = await opened();
  api = await serveHttp(host, { port: 0, token: TOKEN });
  const resumedB = await completed(host.runs, branchB, "the branch after a restart in its restore");
  console.log(`branch ${branchB} after a restart in its restore: ${JSON.stringify(resultOf(resumedB))}`);
  check(resultOf(resumedB), "slow done\n");
  const restored = ((await host.runs.events(branchB, { limit: 500 }))?.events ?? []).filter(
    (event) => event.type === "workspace.restored",
  );
  console.log(`workspace.restored events of ${branchB}: ${restored.length}`);
  if (restored.length !== 1) throw new Error(`The interrupted restore left ${restored.length} workspace.restored events`);

  // 4. A chunk deleted by hand makes a restore fail with "snapshot data missing".
  failCheck = true;
  const sourceC = await host.runs.start(research, "C-1", { id: "C-1" });
  await failed(host.runs, sourceC.id, "the third source run");
  failCheck = false;
  const chunks = await objectFiles(objectRoot);
  if (chunks.length === 0) throw new Error("The chunk store holds no object to delete");
  await rm(chunks[0] ?? "", { force: true });
  console.log(`deleted the chunk ${chunks[0] ?? ""} by hand`);
  const branchC = await branchOf(host.runs, sourceC.id, "check");
  const failedC = await failed(host.runs, branchC, "the branch of the third source");
  console.log(`branch ${branchC} failed: ${failedC.error ?? "no error"}`);
  if (!(failedC.error ?? "").includes("snapshot data missing")) {
    throw new Error(`The branch failed with ${JSON.stringify(failedC.error)}, not a missing snapshot`);
  }

  // 5. What `show` prints for the source and its branch, with the method.
  const showSource = await showExecution(api, sourceA.id);
  const showBranch = await showExecution(api, branchA);
  console.log(`show ${sourceA.id}:\n${showSource}`);
  console.log(`show ${branchA}:\n${showBranch}`);
  for (const expected of [
    `branch-of=${sourceA.id}@check`,
    "checkpoint after-setup reused",
    "restore wf:restore:research completed",
    "checkpoint after-change completed",
    "method=chunks workspace=research",
  ]) {
    if (!showBranch.includes(expected)) throw new Error(`show of the branch lacks "${expected}"`);
  }
  if (!showSource.includes("method=chunks workspace=research")) {
    throw new Error("show of the source lacks its chunks checkpoint");
  }
} finally {
  await api.close();
  await host.close();
  await cleanup();
}

/** Builds the tree the checkpoint records: nested folders, a link, an executable, a large file and an excluded one. */
async function setup(handle: WorkspaceHandle, path: string): Promise<null> {
  await required(handle, ["mkdir", "-p", `${path}/docs/deep`, `${path}/bin`, `${path}/node_modules/pkg`], "Could not make folders");
  await handle.writeFile(`${path}/docs/a.txt`, "one\ntwo\n");
  await handle.writeFile(`${path}/docs/deep/b.txt`, "deep\n");
  await handle.writeFile(`${path}/bin/run.sh`, "#!/bin/sh\necho hi\n");
  await handle.writeFile(`${path}/node_modules/pkg/index.js`, "excluded\n");
  // A large file: more than one chunk, with a pattern the check can look at.
  const big = Buffer.alloc(BIG_BYTES);
  for (let index = 0; index < big.length; index++) big[index] = "0123456789abcdef".charCodeAt(index % 16);
  await handle.writeFile(`${path}/big.bin`, big);
  await required(handle, ["chmod", "755", `${path}/bin/run.sh`], "Could not mark the script executable");
  await required(handle, ["ln", "-s", "docs/a.txt", `${path}/link.txt`], "Could not make the link");
  return null;
}

/** What the restored tree must be: contents, the link, the executable bit, the large file, the excluded folder. */
async function verify(handle: WorkspaceHandle, path: string, extraFile: string): Promise<Record<string, string>> {
  return {
    a: await handle.readFile(`${path}/docs/a.txt`),
    b: await handle.readFile(`${path}/docs/deep/b.txt`),
    // readlink ends its line with one newline; the target may end in other whitespace, so only that newline goes.
    link: withoutOneNewline(await required(handle, ["readlink", `${path}/link.txt`], "No link")),
    executable: (await succeeded(handle, ["test", "-x", `${path}/bin/run.sh`])) ? "yes" : "no",
    bigSize: ((await required(handle, ["wc", "-c", `${path}/big.bin`], "No large file")).trim().split(/\s+/)[0] ?? ""),
    bigHead: (await required(handle, ["head", "-c", "32", `${path}/big.bin`], "No large file")).trim(),
    excluded: (await succeeded(handle, ["test", "-d", `${path}/node_modules`])) ? "present" : "missing",
    extra: await handle.readFile(`${path}/${extraFile}`).catch(() => "missing"),
  };
}

function withoutOneNewline(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function check(state: Record<string, string>, extra: string): void {
  const expected: [string, string][] = [
    ["a", "one\ntwo\n"],
    ["b", "deep\n"],
    ["link", "docs/a.txt"],
    ["executable", "yes"],
    ["bigSize", String(BIG_BYTES)],
    ["bigHead", "0123456789abcdef0123456789abcdef"],
    ["excluded", "missing"],
    ["extra", extra],
  ];
  for (const [field, value] of expected) {
    if (state[field] !== value) {
      throw new Error(`The restored workspace's ${field} is ${JSON.stringify(state[field])}, not ${JSON.stringify(value)}`);
    }
  }
}

async function required(handle: WorkspaceHandle, argv: readonly string[], what: string): Promise<string> {
  const result = await handle.exec(argv);
  if (result.exitCode !== 0) throw new Error(`${what}: ${result.output.trim() || `exit code ${result.exitCode}`}`);
  return result.output;
}

/** Whether a command succeeds; its output is not used. */
async function succeeded(handle: WorkspaceHandle, argv: readonly string[]): Promise<boolean> {
  return (await handle.exec(argv)).exitCode === 0;
}

/** Every chunk file in the store, so the example can count the chunks one checkpoint copied. */
async function objectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await objectFiles(full)));
    else found.push(full);
  }
  return found.sort();
}

async function objectCount(dir: string): Promise<number> {
  return (await objectFiles(dir)).length;
}

/** The stored value of one directory checkpoint step, from the run's operations. */
async function checkpointOf(current: Host, id: RunId, key: string): Promise<Checkpoint> {
  const execution = await current.runs.execution(id);
  const operation = execution?.runs[0]?.operations.find((candidate) => candidate.key === key);
  const value = operation?.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Run ${id} has no checkpoint "${key}" with a reference`);
  }
  const record = value as Record<string, unknown>; // a stored snapshot reference
  const method = record["method"];
  const files = record["files"];
  const bytes = record["bytes"];
  const manifest = record["manifest"];
  if (typeof method !== "string" || typeof files !== "number" || typeof bytes !== "number" || typeof manifest !== "string") {
    throw new Error(`Checkpoint ${key} of run ${id} is not a chunks reference`);
  }
  return { method, files, bytes, manifest };
}

async function branchOf(runs: Runs, id: RunId, from: string): Promise<RunId> {
  const answer = await runs.branch(id, { from, by: "example" });
  if (answer.result === "refused") throw new Error(`The branch was refused: ${answer.message}`);
  if (answer.result === "not_found") throw new Error(`Run ${id} was not found for branching`);
  console.log(`branch ${answer.id} from ${id} at ${from}: ${answer.started ? "started" : "already started"}`);
  return answer.id;
}

function resultOf(run: RunInfo): Record<string, string> {
  const result = run.result;
  if (typeof result !== "object" || result === null || Array.isArray(result)) throw new Error(`Run ${run.id} has no result`);
  const record = result as Record<string, unknown>; // the workflow's result
  const state: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) if (typeof value === "string") state[key] = value;
  return state;
}

async function showExecution(server: HttpServer, id: RunId): Promise<string> {
  const cli = join(import.meta.dirname, "..", "src", "cli.ts");
  const { stdout } = await runCli(process.execPath, [cli, "show", String(id), "--url", server.url], {
    env: { ...process.env, PI_WORKFLOWS_TOKEN: TOKEN },
  });
  return stdout.trimEnd();
}

async function completed(runs: Runs, id: RunId, what: string, timeoutMs = 30_000): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    if (run?.status === "failed") throw new Error(`${what} failed: ${run.error ?? "no error"}`);
    return run?.status === "completed" ? run : undefined;
  }, timeoutMs);
}

async function failed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} failure`, async () => {
    const run = await runs.get(id);
    if (run?.status === "completed") throw new Error(`${what} completed instead of failing`);
    return run?.status === "failed" ? run : undefined;
  });
}

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 20_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(10);
  }
}

async function cleanup(): Promise<void> {
  await rm(workDir, { recursive: true, force: true });
  await rm(fixtureRoot, { recursive: true, force: true });
}
