// Example 13: checkpoints and branching. A failed run is branched from its failing operation; everything before it is
// reused without running again, its session continues in a fork, and the old execution stays as it was.
import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineWorkflow,
  localEnvironment,
  openHost,
  serveHttp,
  type Execution,
  type Host,
  type HttpServer,
  type RunId,
  type RunInfo,
  type Runs,
  type SessionsResult,
} from "../src/index.ts";

const Text = obj({ text: str() });
const TOKEN = "example-13-token";
const runCli = promisify(execFile);

const dir = join(import.meta.dirname, "..", "data");

// A child that does nothing interesting: it is reused whole by the branch.
const note = defineWorkflow({
  name: "branch-note",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.step("note", () => ({ id: input.id }));
    return { id: input.id };
  },
});

/** How often the reusable step ran; a branch must not run it again. */
let saveRuns = 0;

// Two agent turns on one session around a checkpoint, a step, a child and a wait. The second turn gives up in the
// source run, so the run fails after the checkpoint.
const demo = defineWorkflow({
  name: "branch-demo",
  version: 1,
  input: obj({ id: str() }),
  tags: { team: "example" },
  async run(ctx, input) {
    const plan = await ctx.agent("plan", { session: "main", prompt: `[plan] ${input.id}`, schema: Text });
    await ctx.checkpoint("after-plan");
    await ctx.step("save", () => {
      saveRuns++;
      return { saved: input.id, plan: plan.text };
    });
    await ctx.child("child", note, { id: input.id });
    const pause = await ctx.waitFor("pause", { timeoutMs: 10 });
    const code = await ctx.agent("code", { session: "main", prompt: `[code] ${input.id}`, schema: Text });
    return { id: input.id, plan: plan.text, code: code.text, pause: pause.kind };
  },
});

// A source with an environment: a branch cannot restore a workspace, so it is refused.
const withEnv = defineWorkflow({
  name: "branch-env",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.agent("work", {
      session: "env",
      prompt: `[env] ${input.id}`,
      schema: Text,
      environment: { kind: "local", cwd: dir },
    });
    return { id: input.id };
  },
});

// A parent with no session of its own whose child runs an agent in an environment: the refusal covers the whole
// execution, not only its top-level run.
const envChild = defineWorkflow({
  name: "branch-env-child",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.agent("work", {
      session: "env",
      prompt: `[env] ${input.id}`,
      schema: Text,
      environment: { kind: "local", cwd: dir },
    });
    return { id: input.id };
  },
});

const envParent = defineWorkflow({
  name: "branch-env-parent",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.step("prepare", () => ({ id: input.id }));
    await ctx.child("child", envChild, { id: input.id });
    return { id: input.id };
  },
});

// A source whose second agent step ends unanswered: its 100 ms limit passes while the scripted model still works.
const slow = defineWorkflow({
  name: "branch-slow",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    const plan = await ctx.agent("plan", { session: "main", prompt: `[plan] ${input.id}`, schema: Text });
    const answered = await ctx.agent("slow", {
      session: "main",
      prompt: `[slow] ${input.id}`,
      schema: Text,
      timeoutMs: 100,
    });
    return { plan: plan.text, slow: answered.text };
  },
});

// A source that never ends, so branching it is refused.
const hang = defineWorkflow({
  name: "branch-hang",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.waitFor("never", { timeoutMs: 60_000 });
    return { id: input.id };
  },
});

console.log("Example 13: checkpoints and branching");

const database = join(dir, "example-13.sqlite");
await mkdir(dir, { recursive: true });
await cleanup(database);

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
let codeFails = false;
let slowFails = false;
let planCalls = 0;
/** One entry per code turn the model answered, in order: whether the transcript held the plan turn of that session. */
const codeTurns: { planSeen: boolean }[] = [];
const responses: FauxResponseStep[] = Array.from({ length: 200 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  await delay(20);
  if (prompt.includes("[plan]")) {
    planCalls++;
    return finish({ text: "plan written" });
  }
  if (prompt.includes("[code]")) {
    codeTurns.push({
      planSeen: context.messages.some((message) => message.role === "user" && contentText(message.content).includes("[plan]")),
    });
    if (codeFails) {
      return fauxAssistantMessage(
        fauxToolCall("give_up", {
          reason: "the example refuses the first code turn",
          attempted: "one code turn",
          evidence: "the scripted model was told to give up",
        }),
        { stopReason: "toolUse" },
      );
    }
    return finish({ text: "code written" });
  }
  if (prompt.includes("[slow]")) {
    if (slowFails) {
      // The step's 100 ms limit passes while this answer is on its way, so the step ends without an answer.
      await delay(400);
      return finish({ text: "too late" });
    }
    return finish({ text: "slow written" });
  }
  return finish({ text: "done" });
});
faux.setResponses(responses);

const opened = (): Promise<Host> =>
  openHost({
    database,
    workflows: [demo, note, slow, withEnv, envParent, envChild, hang],
    environments: { local: localEnvironment({ env: [] }) },
    models,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 1 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });

let host = await opened();
let api = await serveHttp(host, { port: 0, token: TOKEN });
try {
  // 1. A source run that fails at the code turn, after its checkpoint.
  codeFails = true;
  const sourceA = await host.runs.start(demo, "A-1", { id: "A-1" }, {
    tags: { source: "example" },
    trigger: { kind: "manual", name: "example" },
  });
  const failedA = await until("the source run to fail", async () => {
    const run = await host.runs.get(sourceA.id);
    return run?.status === "failed" ? run : undefined;
  });
  codeFails = false;
  console.log(`source ${sourceA.id} failed: ${failedA.error ?? "no error"}`);
  const beforeA = JSON.stringify(await snapshot(host, sourceA.id));
  const saveRunsBefore = saveRuns;
  const codeTurnsBefore = codeTurns.length;
  const planCallsBefore = planCalls;

  // 2. Branch from the failing key: everything before it is reused, it and the rest run live.
  const branchA = await branchOf(host.runs, sourceA.id, "code");
  const doneA = await completed(host.runs, branchA, "the branch of the source run");
  console.log(`branch ${branchA} completed: ${JSON.stringify(doneA.result)}`);
  const codeCalls = codeTurns.length - codeTurnsBefore;
  console.log(`branch ${branchA} made ${codeCalls} model call(s); ${planCalls - planCallsBefore} for the reused plan step`);
  if (codeCalls !== 1) throw new Error(`The branch made ${codeCalls} model calls, not one for its live code step`);
  if (planCalls !== planCallsBefore) throw new Error("The branch called the model for the reused plan step again");
  if (saveRuns !== saveRunsBefore) throw new Error("The branch ran the reused step again");
  if (codeTurns[codeTurnsBefore]?.planSeen !== true) {
    throw new Error("The branch's code turn did not see the plan turn of its session");
  }

  // 3. The branch's session is a fork that continues the old transcript, and its cost stays with the source.
  const sourceSessions = await host.runs.sessions(sourceA.id);
  const branchSessions = await host.runs.sessions(branchA);
  const sourceSession = sourceSessions?.groups[0]?.sessions[0];
  const branchSession = branchSessions?.groups[0]?.sessions[0];
  if (sourceSession === undefined || branchSession === undefined) throw new Error("A session is missing");
  console.log(
    `sessions: source ${sourceSession.conversationId} (${sourceSession.usage.totalTokens} tokens), ` +
      `branch ${branchSession.conversationId} (${branchSession.usage.totalTokens} tokens)`,
  );
  if (sourceSession.conversationId === branchSession.conversationId) {
    throw new Error("The branch reused the source conversation instead of forking it");
  }
  if (branchSession.usage.totalTokens >= sourceSession.usage.totalTokens) {
    throw new Error("The branch's session carries the cost of the reused plan step");
  }
  const fork = await host.runs.transcript(branchSession.conversationId, { limit: 100 });
  const forkText = JSON.stringify(fork.entries);
  const sourceFork = await host.runs.transcript(sourceSession.conversationId, { limit: 100 });
  const sourceText = JSON.stringify(sourceFork.entries);
  if (!sourceText.includes("the example refuses the first code turn")) {
    throw new Error("The source transcript lacks its failed code turn");
  }
  if (!forkText.includes("[plan] A-1") || !forkText.includes("plan written")) {
    throw new Error("The fork does not hold the plan turn of the source session");
  }
  if (forkText.includes("the example refuses the first code turn")) {
    throw new Error("The fork holds the failed code attempt that the branch runs live again");
  }
  console.log(`fork ${branchSession.conversationId} holds the plan turn and not the failed code attempt`);

  // 4. The source execution is untouched by the branch.
  const afterA = JSON.stringify(await snapshot(host, sourceA.id));
  console.log(`source ${sourceA.id} unchanged by the branch: ${afterA === beforeA ? "yes" : "no"}`);
  if (afterA !== beforeA) throw new Error("The branch changed the source execution");

  // 5. A second branch from the same point is the same run (I9), also through the HTTP route.
  const again = await fetch(`${api.url}/runs/${sourceA.id}/branch`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ from: "code" }),
  });
  const againAnswer = (await again.json()) as { id?: number; started?: boolean };
  console.log(`second branch: id=${againAnswer.id ?? "-"} started=${String(againAnswer.started)}`);
  if (againAnswer.id !== branchA || againAnswer.started !== false) {
    throw new Error("A second branch from the same point did not return the first branch");
  }

  // 6. Refusals: a run that has not ended, a child run, an unknown key, a run with an environment.
  const running = await host.runs.start(hang, "H-1", { id: "H-1" });
  await until("the hanging run to wait", async () => {
    const run = await host.runs.get(running.id);
    return run?.status === "waiting" ? run : undefined;
  });
  const refusals: [string, Awaited<ReturnType<Runs["branch"]>>][] = [];
  refusals.push(["running run", await host.runs.branch(running.id, { from: "never" })]);
  const tree = await host.runs.execution(sourceA.id);
  const childId = tree?.runs[0]?.children[0]?.id;
  if (childId === undefined) throw new Error("The source execution has no child run");
  refusals.push(["child run", await host.runs.branch(childId, { from: "note" })]);
  refusals.push(["unknown key", await host.runs.branch(sourceA.id, { from: "no-such-key" })]);
  const envRun = await host.runs.start(withEnv, "E-1", { id: "E-1" });
  await completed(host.runs, envRun.id, "the environment run");
  refusals.push(["run with an environment", await host.runs.branch(envRun.id, { from: "work" })]);
  const envParentRun = await host.runs.start(envParent, "EP-1", { id: "EP-1" });
  await completed(host.runs, envParentRun.id, "the parent run with an environment child");
  refusals.push(["run whose child has an environment", await host.runs.branch(envParentRun.id, { from: "child" })]);
  for (const [what, answer] of refusals) {
    if (answer.result !== "refused") throw new Error(`Branching a ${what} was not refused: ${answer.result}`);
    console.log(`refused (${what}): ${answer.message}`);
  }
  await host.runs.cancel(running.id);

  // 7. The index shows the link in both directions.
  await until("the index to catch up", async () => {
    const info = await host.search.info();
    return info.index.pending === 0 && info.index.indexed !== null && info.index.indexed >= 4 ? info : undefined;
  }, 20_000);
  const rows = (await host.search.executions({ workflow: "branch-demo", limit: 10 })).executions;
  const branchRow = rows.find((row) => row.id === branchA);
  const sourceRow = rows.find((row) => row.id === sourceA.id);
  console.log(
    `search: branch ${branchA} branch-of=${branchRow?.branchOf ?? "-"}@${branchRow?.branchAt ?? "-"}, ` +
      `source ${sourceA.id} branched-by=${sourceRow?.branchedBy ?? "-"}`,
  );
  if (branchRow?.branchOf !== sourceA.id || branchRow.branchAt !== "code" || sourceRow?.branchedBy !== branchA) {
    throw new Error("The index does not show the branch link in both directions");
  }

  // 8. A second source, branched and then restarted before its live work could finish.
  codeFails = true;
  const sourceB = await host.runs.start(demo, "B-1", { id: "B-1" });
  await until("the second source run to fail", async () => {
    const run = await host.runs.get(sourceB.id);
    return run?.status === "failed" ? run : undefined;
  });
  codeFails = false;
  const planCallsBeforeB = planCalls;
  const branchB = await branchOf(host.runs, sourceB.id, "code");
  // Close as soon as the branch's start commit returned, so its live work is interrupted or not yet begun.
  await api.close();
  await host.close();
  host = await opened();
  api = await serveHttp(host, { port: 0, token: TOKEN });
  const resumedB = await host.runs.get(branchB);
  console.log(`host closed and opened after the branch start; branch ${branchB} reads ${resumedB?.status ?? "-"}`);
  const doneB = await completed(host.runs, branchB, "the branch after a restart");
  console.log(`branch ${branchB} completed after the restart: ${JSON.stringify(doneB.result)}`);
  if (planCalls !== planCallsBeforeB) throw new Error("The restarted branch called the model for the reused plan step again");

  // 9. A source whose agent step ends unanswered: the placed prompt still ends the fork before it.
  slowFails = true;
  const sourceC = await host.runs.start(slow, "C-1", { id: "C-1" });
  const failedC = await until("the slow source to fail", async () => {
    const run = await host.runs.get(sourceC.id);
    return run?.status === "failed" ? run : undefined;
  });
  slowFails = false;
  console.log(`source ${sourceC.id} failed without an answer: ${failedC.error ?? "no error"}`);
  const branchC = await branchOf(host.runs, sourceC.id, "slow");
  const doneC = await completed(host.runs, branchC, "the branch of the unanswered step");
  console.log(`branch ${branchC} completed: ${JSON.stringify(doneC.result)}`);
  const slowSource = (await host.runs.sessions(sourceC.id))?.groups[0]?.sessions[0];
  const slowBranch = (await host.runs.sessions(branchC))?.groups[0]?.sessions[0];
  if (slowSource === undefined || slowBranch === undefined) throw new Error("A slow session is missing");
  const slowSourceEntries = (await host.runs.transcript(slowSource.conversationId, { limit: 100 })).entries;
  const slowForkEntries = (await host.runs.transcript(slowBranch.conversationId, { limit: 100 })).entries;
  // The branch's live step asks the same prompt again, so the attempt itself is what must be missing: its entry.
  const failedAttempt = slowSourceEntries.find((entry) => JSON.stringify(entry).includes("[slow] C-1"));
  if (failedAttempt === undefined) throw new Error("The source transcript lacks its unanswered attempt");
  if (!JSON.stringify(slowForkEntries).includes("[plan] C-1")) {
    throw new Error("The fork of the unanswered step lost the plan turn");
  }
  if (slowForkEntries.some((entry) => entry.id === failedAttempt.id)) {
    throw new Error("The fork holds the unanswered attempt that the branch runs live again");
  }
  console.log(`fork ${slowBranch.conversationId} holds the plan turn and not entry ${failedAttempt.id} of the unanswered attempt`);

  // 10. What `show` prints for both executions.
  const showSource = await showExecution(api, sourceA.id);
  const showBranch = await showExecution(api, branchA);
  console.log(`show ${sourceA.id}:\n${showSource}`);
  console.log(`show ${branchA}:\n${showBranch}`);
  for (const expected of [
    `branch-of=${sourceA.id}@code`,
    "checkpoint after-plan reused",
    "step save reused",
    "child child reused",
    "wait pause reused",
    "agent plan reused",
    "agent code completed",
    `reused-from=${sourceA.id}`,
  ]) {
    if (!showBranch.includes(expected)) throw new Error(`show of the branch lacks "${expected}"`);
  }
  if (!showSource.includes("checkpoint after-plan completed")) {
    throw new Error("show of the source lacks its completed checkpoint");
  }
} finally {
  await api.close();
  await host.close();
  await cleanup(database);
}

function finish(value: Record<string, string>) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}

/** Branches one run from `from`, or fails the example with the refusal. */
async function branchOf(runs: Runs, id: RunId, from: string): Promise<RunId> {
  const answer = await runs.branch(id, { from, by: "example" });
  if (answer.result === "refused") throw new Error(`The branch was refused: ${answer.message}`);
  if (answer.result === "not_found") throw new Error(`Run ${id} was not found for branching`);
  console.log(`branch ${answer.id} from ${id} at ${from}: ${answer.started ? "started" : "already started"}`);
  return answer.id;
}

/** The `show` output of one execution, through the command line against the running host. */
async function showExecution(server: HttpServer, id: RunId): Promise<string> {
  const cli = join(import.meta.dirname, "..", "src", "cli.ts");
  const { stdout } = await runCli(process.execPath, [cli, "show", String(id), "--url", server.url], {
    env: { ...process.env, PI_WORKFLOWS_TOKEN: TOKEN },
  });
  return stdout.trimEnd();
}

/** One execution as the API returns it: the run tree and its sessions, for the unchanged check. */
async function snapshot(current: Host, id: RunId): Promise<{ execution: Execution; sessions: SessionsResult }> {
  const execution = await current.runs.execution(id);
  const sessions = await current.runs.sessions(id);
  if (execution === undefined || sessions === undefined) throw new Error(`Run ${id} is missing`);
  return { execution, sessions };
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    if (run?.status === "failed") throw new Error(`${what} failed: ${run.error ?? "no error"}`);
    return run?.status === "completed" ? run : undefined;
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

async function cleanup(path: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${path}${suffix}`, { force: true });
  }
}
