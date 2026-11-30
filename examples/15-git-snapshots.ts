// Example 15: git workspace snapshots. A directory checkpoint captures a workspace; a branch restores it before its
// first live step, exactly as the checkpoint left it, and its next checkpoint is incremental. The workspaces live in a
// fresh folder outside this repository, so no workspace can walk into the repository that runs the example.
import { execFile } from "node:child_process";
import { mkdir, readFile, readlink, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineWorkflow,
  dockerEnvironment,
  localEnvironment,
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

type Checkpoint = { workspace: string; bytes: number; head: string | null; branch: string | null };

const Text = obj({ text: str() });
const TOKEN = "example-15-token";
const image = process.env["M6_DOCKER_IMAGE"] ?? "node:24";
const runCli = promisify(execFile);
const dataDir = join(import.meta.dirname, "..", "data");
const workDir = join(dataDir, "example-15");
const database = join(workDir, "example-15.sqlite");
// Outside this repository: a workspace under it could be emptied or captured by accident, however git is pinned.
const fixtureRoot = join(tmpdir(), "pi-workflows-example-15");
const realRoot = join(fixtureRoot, "workspaces");
const mountRoot = join(fixtureRoot, "mount");

console.log("Example 15: git workspace snapshots");

/** One workspace's stable path: the folder the checkpoint's `path` names, as a volume is mounted at /workspace. */
const mounted = (workspace: string): string => join(mountRoot, workspace);
/** The folder one execution really works in, under the temporary fixture; the stable path points here. */
const executionDir = (executionId: number, workspace: string): string => join(realRoot, String(executionId), workspace);

/**
 * The example's own environment kind: a fresh host directory per execution and workspace, mounted at a stable path.
 * The stable path is a symbolic link, because `openHost` fixes one repository path per workspace name and a
 * container mounts one volume path the same way. Both live outside this repository.
 * shortcut: one execution per workspace is live at a time, which is all this example does; a concurrent kind would
 * give each execution its own mount.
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

const REPO: EnvironmentReference = { kind: "dir", workspace: "repo" };
const SLOW: EnvironmentReference = { kind: "dir", workspace: "slow" };
const OTHER: EnvironmentReference = { kind: "dir", workspace: "other" };
const DOCKER: EnvironmentReference = { kind: "docker", image, workspace: "drepo" };
const RESTORE_FILE = "require('node:fs').writeFileSync('restored.txt', 'from-onRestore\\n')";

const snapshots: Record<string, SnapshotOptions> = {
  repo: { method: "git", path: mounted("repo"), maxBytes: 4 * 1024 * 1024, onRestore: ["node", "-e", RESTORE_FILE] },
  // A restore whose onRestore marks its start and then takes two seconds, so the host can close inside it.
  slow: {
    method: "git",
    path: mounted("slow"),
    maxBytes: 4 * 1024 * 1024,
    onRestore: [
      "node", "-e",
      `require('node:fs').writeFileSync('../restore-started.txt', '1'); setTimeout(() => { ${RESTORE_FILE} }, 2000)`,
    ],
  },
  drepo: { method: "git", path: "/workspace", maxBytes: 4 * 1024 * 1024, onRestore: ["node", "-e", RESTORE_FILE] },
};

const coder = defineAgent({
  name: "coder",
  instructions: "You are example 15. Edit the repository with the tools, then finish.",
  environmentTools: ["read", "write", "edit", "bash"],
  maxTurns: 10,
});

/** The source run fails at its check step; the branch that starts there runs the same step live. */
let failCheck = true;

/** The agent's one edit: a tracked change staged, an untracked file, a deletion, and an ignored file. */
const EDIT =
  "printf 'three\\n' >> a.txt && printf 'untracked\\n' > u.txt && printf 'ignored\\n' > ignored.txt && " +
  "rm del.txt && git add a.txt";

/** One workflow body for every workspace: initialize, edit, checkpoint, fail or verify, change, checkpoint again. */
function demoWorkflow(name: string, reference: EnvironmentReference, path: string) {
  return defineWorkflow({
    name,
    version: 1,
    input: obj({ id: str() }),
    async run(ctx, input) {
      await ctx.step("init", async ({ workspace }) => initialize(await workspace(reference), path));
      await ctx.agent("edit", {
        agent: "coder",
        session: "coder",
        prompt: `[edit ${name}] ${input.id}`,
        schema: Text,
        environment: reference,
      });
      await ctx.checkpoint("after-edit", { environment: reference });
      const state = await ctx.step("check", async ({ workspace }) => {
        if (failCheck) throw new Error(`the example fails ${name} at this step`);
        return verify(await workspace(reference), path);
      });
      await ctx.step("change", async ({ workspace }) => {
        const handle = await workspace(reference);
        const notes = await handle.readFile(`${path}/notes.txt`);
        await handle.writeFile(`${path}/notes.txt`, `${notes}one more line\n`);
        return null;
      });
      // The branch's first own checkpoint is a full bundle; the next one is incremental against it.
      await ctx.checkpoint("incremental", { environment: reference });
      await ctx.step("change-2", async ({ workspace }) => {
        const handle = await workspace(reference);
        const notes = await handle.readFile(`${path}/notes.txt`);
        await handle.writeFile(`${path}/notes.txt`, `${notes}and another one\n`);
        return null;
      });
      await ctx.checkpoint("follow-up", { environment: reference });
      return state;
    },
  });
}

// Refusals: a workspace with no snapshots entry, and a kind that cannot snapshot.
const noConfig = defineWorkflow({
  name: "mb2-no-config",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    const problem = await ctx.checkpoint("after-edit", { environment: OTHER }).then(
      () => "no error",
      (error: unknown) => String(error),
    );
    return { id: input.id, problem };
  },
});

const noKind = defineWorkflow({
  name: "mb2-local",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    const problem = await ctx
      .checkpoint("after-edit", { environment: { kind: "local", cwd: workDir } })
      .then(() => "no error", (error: unknown) => String(error));
    return { id: input.id, problem };
  },
});

// A workspace used by an agent, then a failure, with no directory checkpoint after the use: branching is refused.
const uncheckpointed = defineWorkflow({
  name: "mb2-uncheckpointed",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.step("init", async ({ workspace }) => initialize(await workspace(REPO), mounted("repo")));
    await ctx.agent("use", {
      agent: "coder",
      session: "coder",
      prompt: `[edit mb2-uncheckpointed] ${input.id}`,
      schema: Text,
      environment: REPO,
    });
    await ctx.step("fail", () => {
      throw new Error("the example fails after the workspace use");
    });
    return { id: input.id };
  },
});

const demo = demoWorkflow("mb2-demo", REPO, mounted("repo"));
const slow = demoWorkflow("mb2-slow", SLOW, mounted("slow"));
const dockerDemo = demoWorkflow("mb2-docker", DOCKER, "/workspace");
const workflows = [demo, slow, dockerDemo, noConfig, noKind, uncheckpointed];
const agents = [coder];

await mkdir(dataDir, { recursive: true });
await cleanup();
await mkdir(workDir, { recursive: true });

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
let edits = 0;
const responses: FauxResponseStep[] = Array.from({ length: 100 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  const last = context.messages.at(-1);
  const tool = last?.role === "toolResult" ? last : undefined;
  await delay(10);
  if (prompt.includes("[edit")) {
    if (tool !== undefined) return finish({ text: "edited" });
    edits++;
    return fauxAssistantMessage(fauxToolCall("bash", { command: EDIT }), { stopReason: "toolUse" });
  }
  return finish({ text: "ok" });
});
faux.setResponses(responses);

// Docker is optional: with it the same capture and restore run against the docker kind too.
const dockerProbe = dockerEnvironment({ images: [image], network: "none" });
const dockerReady = (await dockerProbe.check(
  { kind: "docker", image, workspace: "drepo" },
  // A probe has no database, execution or conversation; it only asks Docker and the image list.
  { databaseId: "example-15-probe", executionId: 1, conversationId: 1 as never },
)) === undefined;

const opened = (): Promise<Host> =>
  openHost({
    database,
    workflows,
    agents,
    environments: {
      dir: directoryEnvironment(),
      local: localEnvironment({ env: [] }),
      docker: dockerEnvironment({ images: [image], network: "none", keepDays: 0 }),
    },
    snapshots,
    models,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 1 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });

let host = await opened();
let api = await serveHttp(host, { port: 0, token: TOKEN });
const workspaceRuns: RunId[] = [];
try {
  // 1. A source run: a repository with a commit, a scripted agent that edits it, a checkpoint, then a failure.
  failCheck = true;
  const source = await host.runs.start(demo, "S-1", { id: "S-1" });
  const failed = await until("the source run to fail", async () => {
    const run = await host.runs.get(source.id);
    return run?.status === "failed" ? run : undefined;
  });
  failCheck = false;
  console.log(`source ${source.id} failed at its check step: ${failed.error ?? "no error"}`);
  const afterEdit = await checkpointOf(host, source.id, "after-edit");
  const sourceState = await sourceWorkspace(source.id, afterEdit);
  console.log(`source checkpoint after-edit: ${JSON.stringify(afterEdit)}`);
  console.log(`source workspace: ${JSON.stringify(sourceState)}`);

  // 2. The branch from the failing step restores the workspace before its first live step.
  const editsBefore = edits;
  const branch = await branchOf(host.runs, source.id, "check");
  const done = await completed(host.runs, branch, "the branch of the source run");
  const state = resultOf(done);
  console.log(`branch ${branch} result: ${JSON.stringify(state)}`);
  check(state);
  if (edits !== editsBefore) throw new Error("The branch ran the reused edit step again");
  const incremental = await checkpointOf(host, branch, "incremental");
  const followUp = await checkpointOf(host, branch, "follow-up");
  console.log(`branch checkpoints: first own ${JSON.stringify(incremental)}, next ${JSON.stringify(followUp)}`);
  if (followUp.bytes >= incremental.bytes) {
    throw new Error(`The branch's next checkpoint (${followUp.bytes}) is not smaller than its first own one (${incremental.bytes})`);
  }

  // 3. The source's own workspace, at its real path, is unchanged.
  const untouched = await sourceWorkspace(source.id, afterEdit);
  console.log(`source ${source.id} workspace after the branch: ${JSON.stringify(untouched)}`);
  if (JSON.stringify(untouched) !== JSON.stringify(sourceState)) {
    throw new Error("The branch changed the source's workspace");
  }

  // 4. The records: snapshot.created, workspace.restored, and the step values.
  const events = (await host.runs.events(branch, { limit: 500 }))?.events ?? [];
  const created = events.find((event) => event.type === "snapshot.created");
  const restored = events.find((event) => event.type === "workspace.restored");
  console.log(`branch events: ${JSON.stringify([created, restored])}`);
  if (created === undefined || created.type !== "snapshot.created" || created.workspace !== "repo") {
    throw new Error("The branch has no snapshot.created event of workspace repo");
  }
  if (restored === undefined || restored.type !== "workspace.restored" || restored.from !== "after-edit") {
    throw new Error("The branch has no workspace.restored event from after-edit");
  }
  if (restored.sourceRun !== source.id) throw new Error("The restore names another source run");

  // 5. Refusals: no checkpoint after the last use, a workspace without snapshots, a local environment.
  const uncheckpointedRun = await host.runs.start(uncheckpointed, "U-1", { id: "U-1" });
  await until("the uncheckpointed run to fail", async () => {
    const run = await host.runs.get(uncheckpointedRun.id);
    return run?.status === "failed" ? run : undefined;
  });
  const refused = await host.runs.branch(uncheckpointedRun.id, { from: "fail" });
  if (refused.result !== "refused") throw new Error(`Branching without a checkpoint was not refused: ${refused.result}`);
  console.log(`refused (no checkpoint after the use): ${refused.message}`);
  const noConfigRun = await completed(host.runs, (await host.runs.start(noConfig, "N-1", { id: "N-1" })).id, "the no-config run");
  console.log(`refused (workspace without snapshots): ${resultOf(noConfigRun).problem}`);
  const noKindRun = await completed(host.runs, (await host.runs.start(noKind, "L-1", { id: "L-1" })).id, "the local run");
  console.log(`refused (local environment): ${resultOf(noKindRun).problem}`);

  // 6. The host closed and opened in the middle of a branch's restore, then the same workspace, still correct.
  failCheck = true;
  const slowSource = await host.runs.start(slow, "C-1", { id: "C-1" });
  await until("the slow source run to fail", async () => {
    const run = await host.runs.get(slowSource.id);
    return run?.status === "failed" ? run : undefined;
  });
  failCheck = false;
  const slowBranch = await branchOf(host.runs, slowSource.id, "check");
  // Its onRestore writes a marker and then takes two seconds: the close lands after the restore, before its end.
  await until("the branch's onRestore to start", async () => {
    const marker = join(realRoot, String(slowBranch), "restore-started.txt");
    return readFile(marker, "utf8").catch(() => undefined);
  });
  await api.close();
  await host.close();
  host = await opened();
  api = await serveHttp(host, { port: 0, token: TOKEN });
  const resumed = await completed(host.runs, slowBranch, "the branch after a restart in its restore");
  console.log(`branch ${slowBranch} after a restart in its restore: ${JSON.stringify(resultOf(resumed))}`);
  check(resultOf(resumed));
  const slowEvents = (await host.runs.events(slowBranch, { limit: 500 }))?.events ?? [];
  const restores = slowEvents.filter((event) => event.type === "workspace.restored");
  console.log(`workspace.restored events of ${slowBranch}: ${restores.length}`);
  if (restores.length !== 1) throw new Error(`The interrupted restore left ${restores.length} workspace.restored events`);

  // 7. One capture and one restore against the docker kind, when Docker and the image are here.
  if (dockerReady) {
    failCheck = true;
    const dockerSource = await host.runs.start(dockerDemo, "D-1", { id: "D-1" });
    workspaceRuns.push(dockerSource.id);
    await until("the docker source run to fail", async () => {
      const run = await host.runs.get(dockerSource.id);
      return run?.status === "failed" ? run : undefined;
    });
    failCheck = false;
    const dockerCheckpoint = await checkpointOf(host, dockerSource.id, "after-edit");
    const dockerBranch = await branchOf(host.runs, dockerSource.id, "check");
    workspaceRuns.push(dockerBranch);
    const dockerDone = await completed(host.runs, dockerBranch, "the branch of the docker source run", 120_000);
    const dockerState = resultOf(dockerDone);
    console.log(`docker branch ${dockerBranch} result: ${JSON.stringify(dockerState)}`);
    if (dockerState.branch !== dockerCheckpoint.branch || dockerState.head !== dockerCheckpoint.head) {
      throw new Error("The docker workspace was not restored at its recorded HEAD and branch");
    }
    check(dockerState);
  } else {
    console.log("Skipped the docker part: Docker or the image is not present");
  }

  // 8. What `show` prints for the source and the branch.
  const showSource = await showExecution(api, source.id);
  const showBranch = await showExecution(api, branch);
  console.log(`show ${source.id}:\n${showSource}`);
  console.log(`show ${branch}:\n${showBranch}`);
  for (const expected of [
    `branch-of=${source.id}@check`,
    "checkpoint after-edit reused",
    "restore wf:restore:repo completed",
    "checkpoint incremental completed",
    "checkpoint follow-up completed",
    `workspace=repo bytes=${afterEdit.bytes}`,
    `workspace=repo bytes=${followUp.bytes}`,
  ]) {
    if (!showBranch.includes(expected)) throw new Error(`show of the branch lacks "${expected}"`);
  }
  if (
    !showSource.includes("checkpoint after-edit completed") ||
    !showSource.includes(`workspace=repo bytes=${afterEdit.bytes}`)
  ) {
    throw new Error("show of the source lacks its directory checkpoint");
  }
  if (showSource.includes("restore wf:restore:repo")) throw new Error("show of the source lists a restore it never ran");
} finally {
  try {
    for (const id of workspaceRuns) {
      try {
        await host.removeWorkspaces(id);
      } catch (error) {
        console.log(`could not remove the workspaces of ${id}: ${String(error)}`);
      }
    }
  } finally {
    await api.close();
    await host.close();
    await cleanup();
  }
}

/** Creates a repository with a commit and the files the agent will change, through the workspace handle. */
async function initialize(handle: WorkspaceHandle, path: string): Promise<null> {
  await git(handle, path, ["init", "-q"]);
  await handle.writeFile(`${path}/.gitignore`, "ignored.txt\nrestored.txt\n");
  await handle.writeFile(`${path}/a.txt`, "one\ntwo\n");
  await handle.writeFile(`${path}/del.txt`, "delete me\n");
  await handle.writeFile(`${path}/notes.txt`, "a line of notes\nthe second line\n".repeat(60));
  await git(handle, path, ["add", "-A"]);
  await git(handle, path, ["-c", "user.name=example", "-c", "user.email=example@localhost", "commit", "-qm", "init"]);
  // A remote with a user, a password, a query and a fragment: the reference keeps only scheme, host and path (I17).
  await git(handle, path, ["remote", "add", "origin", "https://user:secret@example.com/team/repo.git?token=abc#frag"]);
  return null;
}

/** What the restored workspace must look like: files, staged and unstaged changes, HEAD, branch, ignored files. */
async function verify(handle: WorkspaceHandle, path: string): Promise<Record<string, string>> {
  return {
    status: await git(handle, path, ["status", "--porcelain"]),
    head: await git(handle, path, ["rev-parse", "HEAD"]),
    branch: await git(handle, path, ["symbolic-ref", "--short", "HEAD"]),
    committed: await git(handle, path, ["show", "HEAD:a.txt"]),
    content: await handle.readFile(`${path}/a.txt`),
    untracked: await readOrMissing(handle, `${path}/u.txt`),
    ignored: await readOrMissing(handle, `${path}/ignored.txt`),
    restored: await readOrMissing(handle, `${path}/restored.txt`),
    origin: await git(handle, path, ["remote", "get-url", "origin"]),
  };
}

function check(state: Record<string, string>): void {
  const expected: [string, string][] = [
    ["status", "M  a.txt\n D del.txt\n?? u.txt"],
    ["committed", "one\ntwo"],
    ["content", "one\ntwo\nthree\n"],
    ["untracked", "untracked\n"],
    ["ignored", "missing"],
    ["restored", "from-onRestore\n"],
    ["origin", "https://example.com/team/repo.git"],
  ];
  for (const [field, value] of expected) {
    if (state[field] !== value) throw new Error(`The restored workspace's ${field} is ${JSON.stringify(state[field])}, not ${JSON.stringify(value)}`);
  }
  if (state["branch"] === "") throw new Error("The restored workspace has no branch");
  if (state["head"] === "") throw new Error("The restored workspace has no HEAD");
}

/** The workspace as the source execution left it, read at its own real path rather than the stable one. */
async function sourceWorkspace(executionId: number, checkpoint: { head: string | null; branch: string | null }) {
  const path = executionDir(executionId, "repo");
  const run = async (argv: readonly string[]): Promise<string> => {
    const { stdout } = await runCli("git", ["-C", path, ...argv]);
    return stdout.trimEnd();
  };
  return {
    status: await run(["status", "--porcelain"]),
    head: await run(["rev-parse", "HEAD"]),
    branch: await run(["symbolic-ref", "--short", "HEAD"]),
    content: await readFile(join(path, "a.txt"), "utf8"),
    ignored: await readFile(join(path, "ignored.txt"), "utf8").catch(() => "missing"),
    checkpointHead: checkpoint.head,
    checkpointBranch: checkpoint.branch,
  };
}

async function git(handle: WorkspaceHandle, path: string, argv: readonly string[]): Promise<string> {
  const result = await handle.exec(["git", "-C", path, ...argv]);
  if (result.exitCode !== 0) throw new Error(`git ${argv[0] ?? ""} failed: ${result.output.trim()}`);
  return result.output.trim();
}

async function readOrMissing(handle: WorkspaceHandle, path: string): Promise<string> {
  return handle.readFile(path).catch(() => "missing");
}

/** The stored value of one directory checkpoint step, from the run's operations. */
async function checkpointOf(current: Host, id: RunId, key: string): Promise<Checkpoint> {
  const execution = await current.runs.execution(id);
  const operation = execution?.runs[0]?.operations.find((candidate) => candidate.key === key);
  if (operation === undefined) throw new Error(`Run ${id} has no operation "${key}"`);
  const value = operation.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Checkpoint ${key} has no reference`);
  const record = value as Record<string, unknown>; // a stored snapshot reference
  const workspace = record["workspace"];
  const bytes = record["bytes"];
  const head = record["head"];
  const branch = record["branch"];
  if (typeof workspace !== "string" || typeof bytes !== "number") throw new Error(`Checkpoint ${key} has no reference`);
  return {
    workspace,
    bytes,
    head: typeof head === "string" ? head : null,
    branch: typeof branch === "string" ? branch : null,
  };
}

/** Branches one run from `from`, or fails the example with the refusal. */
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
  const record = result as Record<string, unknown>; // the workflow's result schema
  const state: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) if (typeof value === "string") state[key] = value;
  return state;
}

/** The `show` output of one execution, through the command line against the running host. */
async function showExecution(server: HttpServer, id: RunId): Promise<string> {
  const cli = join(import.meta.dirname, "..", "src", "cli.ts");
  const { stdout } = await runCli(process.execPath, [cli, "show", String(id), "--url", server.url], {
    env: { ...process.env, PI_WORKFLOWS_TOKEN: TOKEN },
  });
  return stdout.trimEnd();
}

async function completed(runs: Runs, id: RunId, what: string, timeoutMs = 20_000): Promise<RunInfo> {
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

function finish(value: JsonValue): ReturnType<typeof fauxAssistantMessage> {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}

async function cleanup(): Promise<void> {
  await rm(workDir, { recursive: true, force: true });
  await rm(fixtureRoot, { recursive: true, force: true });
}
