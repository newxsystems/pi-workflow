// Example 17: retention of snapshot data. Pins, drops, a discard on completion, the window shown by a dry-run prune,
// data deleted by hand recorded as missing, and the catalog. The workspaces live under the system's temporary directory
// and are removed at the end.
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, readlink, rename, rm, symlink } from "node:fs/promises";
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
  type SnapshotList,
  type SnapshotOptions,
  type WorkspaceHandle,
} from "../src/index.ts";

const Text = obj({ text: str() });
const TOKEN = "example-17-token";
const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const runCli = promisify(execFile);
const dataDir = join(import.meta.dirname, "..", "data");
const workDir = join(dataDir, "example-17");
const database = join(workDir, "example-17.sqlite");
const catalogFile = `${database}.snapshots/catalog.json`;
const gitStore = `${database}.snapshots/git/repo.git`;
const chunkManifests = `${database}.snapshots/chunks/manifests`;
const chunkObjects = `${database}.snapshots/chunks/objects`;
const fixtureRoot = join(tmpdir(), "pi-workflows-example-17");
const realRoot = join(fixtureRoot, "workspaces");
const mountRoot = join(fixtureRoot, "mount");

console.log("Example 17: retention of snapshot data");

const mounted = (workspace: string): string => join(mountRoot, workspace);
const executionDir = (executionId: number, workspace: string): string => join(realRoot, String(executionId), workspace);

/** A folder-based environment kind: a fresh host directory per execution and workspace, at a stable mount path. */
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
const REPO: EnvironmentReference = { kind: "dir", workspace: "repo" };
const snapshots: Record<string, SnapshotOptions> = {
  research: {
    method: "chunks",
    path: mounted("research"),
    maxBytes: 64 * 1024 * 1024,
    exclude: ["node_modules"],
    onRestore: ["node", "-e", "require('node:fs').writeFileSync('restored.txt', 'restored\\n')"],
  },
  repo: { method: "git", path: mounted("repo"), maxBytes: 64 * 1024 * 1024 },
};

/** A session in the research workspace, so a branch of this run needs that workspace restored. */
const worker = defineAgent({
  name: "worker",
  instructions: "You are example 17. Look at the workspace, then finish.",
  environmentTools: ["read", "bash"],
  maxTurns: 4,
});

/** The demo run fails after its checkpoints when the example asks it to, and discards its data when asked. */
let failNext = false;
let discardNext = false;

const demo = defineWorkflow({
  name: "mb4-demo",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.step("setup", async ({ workspace }) => setup(await workspace(RESEARCH), await workspace(REPO), input.id));
    await ctx.agent("inspect", {
      agent: "worker",
      session: "main",
      prompt: `[inspect] ${input.id}`,
      schema: Text,
      environment: RESEARCH,
    });
    await ctx.checkpoint("after-research", { environment: RESEARCH });
    await ctx.checkpoint("after-repo", { environment: REPO });
    if (discardNext) await ctx.discardSnapshots();
    if (failNext) throw new Error(`the example fails ${input.id} after its checkpoints`);
    return { id: input.id };
  },
});

/** A run that never ends, so a drop can be refused for it. */
const hang = defineWorkflow({
  name: "mb4-hang",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.step("mark", () => ({ id: input.id }));
    // A checkpoint, so the run has snapshot data while it waits and its drop must be refused for that reason.
    await ctx.checkpoint("before-hang", { environment: RESEARCH });
    await ctx.waitFor("never", { timeoutMs: 60_000 });
    return { id: input.id };
  },
});

const workflows = [demo, hang];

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
    snapshotRetention: { days: RETENTION_DAYS },
    models,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 1 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });

let host = await opened();
let api = await serveHttp(host, { port: 0, token: TOKEN });
try {
  // 1. A failed source run with data in both a chunks and a git workspace.
  const sourceA = await failedRun(host, "A-1");
  const listA = await host.snapshots.list();
  console.log(`source A ${sourceA} in the list: ${JSON.stringify(listA.executions.find((row) => row.execution === sourceA))}`);
  const dryA = await host.snapshots.prune({ dryRun: true });
  console.log(`prune --dry-run: would remove ${dryA.removed.length} executions (${dryA.bytes} bytes), kept ${dryA.kept.length}`);
  if (dryA.removed.some((entry) => entry.execution === sourceA)) {
    throw new Error("A dry run would remove an execution inside the retention window");
  }
  const keptA = dryA.kept.find((entry) => entry.execution === sourceA);
  if (keptA === undefined) throw new Error("A dry run does not keep a fresh execution");
  const endedA = listA.executions.find((row) => row.execution === sourceA)?.endedAt ?? 0;
  if (keptA.removalAt !== endedA + RETENTION_DAYS * DAY_MS) {
    throw new Error(`The removal date ${keptA.removalAt} is not the window after the end ${endedA}`);
  }

  // 2. Pinning keeps the data; drop is refused while pinned, and removes it after unpin.
  console.log(`pin A: ${JSON.stringify(await host.snapshots.pin(sourceA))}`);
  // A real prune leaves a pinned run out of both lists, exactly as a dry run does.
  const prunedPinned = await host.snapshots.prune({});
  if (prunedPinned.removed.some((entry) => entry.execution === sourceA) || prunedPinned.kept.some((entry) => entry.execution === sourceA)) {
    throw new Error("A real prune listed a pinned run");
  }
  const refusedPinned = await host.snapshots.drop(sourceA);
  console.log(`drop while pinned: ${JSON.stringify(refusedPinned)}`);
  if (refusedPinned.result !== "refused") throw new Error("A pinned run could be dropped");
  console.log(`unpin A: ${JSON.stringify(await host.snapshots.unpin(sourceA))}`);
  const chunksBefore = await objectCount(chunkObjects);
  const dropped = await host.snapshots.drop(sourceA);
  console.log(`drop A: ${JSON.stringify(dropped)}; chunks ${chunksBefore} -> ${await objectCount(chunkObjects)}`);
  if (dropped.result !== "removed" || dropped.bytes <= 0) throw new Error("Dropping the run did not report removed bytes");
  if (await gitHasRefs(sourceA)) throw new Error("The dropped execution still has git refs");
  if (await chunkManifestExists(sourceA)) throw new Error("The dropped execution still has a chunk manifest");
  if ((await objectCount(chunkObjects)) >= chunksBefore) throw new Error("The drop did not sweep A's own chunk");

  // 3. A branch that needs the dropped data is refused; one from before any workspace use still runs.
  const refusedBranch = await host.runs.branch(sourceA, { from: "after-repo" });
  console.log(`branch after the drop: ${JSON.stringify(refusedBranch)}`);
  if (refusedBranch.result !== "refused" || !refusedBranch.message.includes("snapshot data was removed on")) {
    throw new Error(`Branching after a drop answered ${JSON.stringify(refusedBranch)}`);
  }
  const branchFromSetup = await host.runs.branch(sourceA, { from: "setup" });
  console.log(`branch from setup: ${JSON.stringify(branchFromSetup)}`);
  if (branchFromSetup.result !== "started") throw new Error("A branch needing no workspace was refused");
  await completed(host.runs, branchFromSetup.id, "the branch from before any workspace use");

  // 4. ctx.discardSnapshots on a completed run removes its data; on a failed one the window applies.
  const discarded = await completedRun(host, "B-1", { discard: true, fail: false });
  await until("the discarded execution to be recorded", async () => {
    const row = await rowOf(host, discarded);
    return row?.removedWhy === "discard" ? row : undefined;
  });
  console.log(`B ${discarded} discarded: ${JSON.stringify(await rowOf(host, discarded))}`);
  const keptFailed = await failedRun(host, "C-1", { discard: true });
  const rowC = await rowOf(host, keptFailed);
  console.log(`C ${keptFailed} (discard, then failed): ${JSON.stringify(rowC)}`);
  if (rowC?.removedAt !== null) throw new Error("A failed run lost its snapshot data through the discard mark");

  // 5. A drop is refused for a run that has not ended.
  const hanging = await host.runs.start(hang, "D-1", { id: "D-1" });
  await until("the hanging run to wait", async () => {
    const run = await host.runs.get(hanging.id);
    return run?.status === "waiting" ? run : undefined;
  });
  const refusedRunning = await host.snapshots.drop(hanging.id);
  console.log(`drop while waiting: ${JSON.stringify(refusedRunning)}`);
  if (refusedRunning.result !== "refused") throw new Error("A waiting run could be dropped");
  await host.runs.cancel(hanging.id);

  // 6. Data deleted by hand is recorded as missing by the next prune.
  const missingRun = await failedRun(host, "E-1");
  await rm(join(chunkManifests, String(missingRun)), { recursive: true, force: true });
  const prunedE = await host.snapshots.prune({});
  console.log(
    `prune after deleting E's manifest: removed ${prunedE.removed.map((entry) => `${entry.execution}:${entry.why}`).join(", ")}`,
  );
  const rowE = await rowOf(host, missingRun);
  if (rowE?.removedWhy !== "missing") throw new Error(`Deleting a manifest by hand was recorded as ${String(rowE?.removedWhy)}`);

  // 7. The host closed and opened after the refs of an execution are deleted, then the open prune finishes the job.
  const halfDropped = await failedRun(host, "F-1");
  const refs = await gitRefs(halfDropped);
  await api.close();
  await host.close();
  for (const ref of refs) await runCli("git", ["--git-dir", gitStore, "update-ref", "-d", ref]);
  console.log(`deleted ${refs.length} git refs of F ${halfDropped} by hand while the host was closed`);
  host = await opened();
  api = await serveHttp(host, { port: 0, token: TOKEN });
  const rowF = await until("the open prune to record the missing data", async () => {
    const row = await rowOf(host, halfDropped);
    return row !== undefined && row.removedAt !== null ? row : undefined;
  }, 15_000);
  console.log(`F ${halfDropped} after the open prune: ${JSON.stringify(rowF)}`);
  if (rowF.removedWhy !== "missing") throw new Error(`The open prune recorded F as ${String(rowF.removedWhy)}`);

  // 8. The list, the catalog file, show and the event log.
  const list = await host.snapshots.list();
  console.log(`snapshots list:\n${JSON.stringify(list, null, 2)}`);
  // The catalog is the host's JSON copy; the example reads it as data.
  const catalog = JSON.parse(await readFile(catalogFile, "utf8")) as {
    version?: number;
    retentionDays?: number;
    executions?: { execution: number }[];
  };
  console.log(`catalog: version=${String(catalog.version)} retentionDays=${String(catalog.retentionDays)} executions=${(catalog.executions ?? []).length}`);
  if (catalog.retentionDays !== RETENTION_DAYS) throw new Error("The catalog does not name the retention window");
  const removedRow = list.executions.find((row) => row.execution === sourceA);
  if (removedRow?.removedWhy !== "drop") throw new Error("The list does not show the dropped execution");
  // The CLI's own routes: the list and a dry-run prune over HTTP.
  const cliList = parseCliJson(await cliSnapshots(api, ["list"]));
  console.log(`cli snapshots list: ${cliList.executions.length} executions, retention ${cliList.retentionDays} days`);
  if (cliList.executions.length !== list.executions.length) throw new Error("The CLI list differs from the host's list");
  const cliPrune = parseCliJson(await cliSnapshots(api, ["prune", "--dry-run"]));
  console.log(`cli snapshots prune --dry-run: would remove ${cliPrune.removed.length} (${cliPrune.bytes} bytes)`);
  if (!cliPrune.dryRun) throw new Error("The CLI prune without --dry-run applied changes");
  const show = await showExecution(api, sourceA);
  console.log(`show ${sourceA}:\n${show}`);
  if (!show.includes("snapshot data removed on") || !show.includes("(drop)")) {
    throw new Error("show does not print the removal line");
  }
  const events = (await host.runs.events(sourceA, { limit: 200 }))?.events ?? [];
  const removedEvent = events.find((event) => event.type === "snapshots.removed");
  console.log(`snapshots.removed event: ${JSON.stringify(removedEvent)}`);
  if (removedEvent === undefined || removedEvent.type !== "snapshots.removed" || removedEvent.why !== "drop") {
    throw new Error("The execution's event log has no snapshots.removed event for its drop");
  }
} finally {
  await api.close();
  await host.close();
  await cleanup();
}

/** Builds both workspaces of one execution: a chunks tree with its own file, and a git repository with its own commit. */
async function setup(research: WorkspaceHandle, repo: WorkspaceHandle, id: string): Promise<null> {
  await required(research, ["mkdir", "-p", `${mounted("research")}/notes`, `${mounted("research")}/node_modules/x`], "mkdir failed");
  await research.writeFile(`${mounted("research")}/notes/${id}.txt`, `research ${id}\n`);
  await research.writeFile(`${mounted("research")}/readme.md`, "example 17\n");
  await research.writeFile(`${mounted("research")}/node_modules/x/index.js`, "excluded\n");
  await required(repo, ["git", "-C", mounted("repo"), "init", "-q"], "git init failed");
  await repo.writeFile(`${mounted("repo")}/data.txt`, `repo ${id}\n`);
  await required(repo, ["git", "-C", mounted("repo"), "add", "-A"], "git add failed");
  await required(
    repo,
    ["git", "-C", mounted("repo"), "-c", "user.name=example", "-c", "user.email=example@localhost", "commit", "-qm", id],
    "git commit failed",
  );
  return null;
}

async function required(handle: WorkspaceHandle, argv: readonly string[], what: string): Promise<string> {
  const result = await handle.exec(argv);
  if (result.exitCode !== 0) throw new Error(`${what}: ${result.output.trim() || `exit code ${result.exitCode}`}`);
  return result.output;
}

/** Starts the demo run that fails after its checkpoints, and waits for it to fail. */
async function failedRun(current: Host, id: string, options: { discard?: boolean } = {}): Promise<RunId> {
  failNext = true;
  discardNext = options.discard === true;
  const started = await current.runs.start(demo, id, { id });
  const run = await until(`${id} to fail`, async () => {
    const answer = await current.runs.get(started.id);
    return answer?.status === "failed" ? answer : undefined;
  });
  failNext = false;
  discardNext = false;
  console.log(`run ${id} (${started.id}) failed: ${run.error ?? "no error"}`);
  return started.id;
}

/** Starts the demo run that completes, with or without the discard mark. */
async function completedRun(current: Host, id: string, options: { discard?: boolean; fail?: boolean } = {}): Promise<RunId> {
  failNext = options.fail === true;
  discardNext = options.discard === true;
  const started = await current.runs.start(demo, id, { id });
  const run = await completed(current.runs, started.id, id);
  failNext = false;
  discardNext = false;
  console.log(`run ${id} (${started.id}) completed: ${JSON.stringify(run.result)}`);
  return started.id;
}

/** The retention row of one execution, from the list. */
async function rowOf(current: Host, id: RunId): Promise<SnapshotList["executions"][number] | undefined> {
  const list = await current.snapshots.list();
  return list.executions.find((row) => row.execution === id);
}

/** Whether the workspace's git store still has a ref of this execution. */
async function gitHasRefs(executionId: number): Promise<boolean> {
  const listed = await runCli("git", ["--git-dir", gitStore, "for-each-ref", "--format=%(refname)", `refs/pi/checkpoints/${executionId}`]).catch(() => ({ stdout: "" }));
  return listed.stdout.trim() !== "";
}

/** Every ref the workspace's git store holds for one execution. */
async function gitRefs(executionId: number): Promise<string[]> {
  const { stdout } = await runCli("git", ["--git-dir", gitStore, "for-each-ref", "--format=%(refname)", `refs/pi/checkpoints/${executionId}`]);
  return stdout.split("\n").filter((ref) => ref !== "");
}

/** Every chunk file in the store, so a drop's sweep can be seen. */
async function objectCount(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let count = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) count += await objectCount(join(dir, entry.name));
    else count++;
  }
  return count;
}

async function chunkManifestExists(executionId: number): Promise<boolean> {
  const entries = await readdir(join(chunkManifests, String(executionId)), { recursive: true }).catch(() => [] as string[]);
  return entries.some((name) => name.endsWith(".json"));
}

/** One `snapshots ...` CLI call with --json, against the running server. */
async function cliSnapshots(server: HttpServer, args: string[]): Promise<string> {
  const cli = join(import.meta.dirname, "..", "src", "cli.ts");
  const { stdout } = await runCli(process.execPath, [cli, "snapshots", ...args, "--json", "--url", server.url], {
    env: { ...process.env, PI_WORKFLOWS_TOKEN: TOKEN },
  });
  return stdout;
}

/** The CLI's --json answer as data. */
function parseCliJson(text: string): SnapshotList & { readonly dryRun?: boolean; readonly removed: readonly unknown[]; readonly bytes: number } {
  return JSON.parse(text) as SnapshotList & { readonly dryRun?: boolean; readonly removed: readonly unknown[]; readonly bytes: number };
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
