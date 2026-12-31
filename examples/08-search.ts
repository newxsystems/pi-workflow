// Example 08: search by type, status, tag and time with paging; sessions; a retry link; an index deleted and rebuilt.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { setTimeout as delay } from "node:timers/promises";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineWorkflow,
  openHost,
  type ExecutionRow,
  type Host,
  type RunId,
  type RunInfo,
  type Runs,
} from "../src/index.ts";

const Text = obj({ text: str() });

// A parent with a session and a child run.
const alpha = defineWorkflow({
  name: "alpha",
  version: 1,
  input: obj({ id: str() }),
  tags: { team: "search", kind: "alpha" },
  async run(ctx, input) {
    ctx.tag({ stage: "started" });
    const answer = await ctx.agent("plan", {
      session: "planner",
      prompt: `[alpha] ${input.id}`,
      schema: Text,
      tags: { role: "planner" },
    });
    const child = await ctx.child("child", gamma, { id: input.id });
    ctx.tag({ stage: "done" });
    return { text: answer.text, child: child.id };
  },
});

// A run that fails after one session, so it keeps its evidence.
const beta = defineWorkflow({
  name: "beta",
  version: 1,
  input: obj({ id: str() }),
  tags: { team: "search", kind: "beta" },
  async run(ctx, input) {
    await ctx.agent("draft", { session: "drafter", prompt: `[beta] ${input.id}`, schema: Text });
    throw new Error(`beta refused ${input.id}`);
  },
});

// A third workflow type, also used as a child.
const gamma = defineWorkflow({
  name: "gamma",
  version: 1,
  input: obj({ id: str() }),
  tags: { team: "search", kind: "gamma" },
  async run(ctx, input) {
    await ctx.step("note", () => ({ id: input.id }));
    return { id: input.id };
  },
});

console.log("Example 08: search, sessions, retry and an index rebuilt from the database");

const model = createModels();
const faux = fauxProvider();
model.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 100 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  await delay(10);
  if (prompt.includes("[alpha]")) return finish({ text: "alpha plan" });
  if (prompt.includes("[beta]")) return finish({ text: "beta draft" });
  return finish({ text: "ok" });
});
faux.setResponses(responses);

const dir = join(import.meta.dirname, "..", "data");
const database = join(dir, "example-08.sqlite");
const indexPath = `${database}.index.sqlite`;
await mkdir(dir, { recursive: true });
await cleanup(database);

const opened = (): Promise<Host> =>
  openHost({
    database,
    workflows: [alpha, beta, gamma],
    models: model,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 2 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });

let host = await opened();
let firstExecutionId: RunId | undefined;
let indexAnswers: { executions: unknown; sessions: unknown; summary: unknown } | undefined;
try {
  const first = await host.runs.start(alpha, "A-1", { id: "A-1" }, {
    tags: { env: "example", priority: "high" },
    trigger: { kind: "webhook", name: "/hooks/demo" },
  });
  firstExecutionId = first.id;
  const second = await host.runs.start(alpha, "A-2", { id: "A-2" }, {
    tags: { env: "example" },
    trigger: { kind: "schedule", name: "hourly" },
  });
  const failed = await host.runs.start(beta, "B-1", { id: "B-1" }, {
    tags: { env: "example" },
    trigger: { kind: "manual", name: "example" },
  });
  const third = await host.runs.start(gamma, "G-1", { id: "G-1" }, { tags: { env: "example" } });
  await completed(host.runs, first.id, "the first alpha run");
  await completed(host.runs, second.id, "the second alpha run");
  const failedInfo = await until("the beta failure", async () => {
    const run = await host.runs.get(failed.id);
    return run?.status === "failed" ? run : undefined;
  });
  await completed(host.runs, third.id, "the gamma run");
  console.log(`beta failed: ${failedInfo.error ?? "no error text"}`);

  await settled(host, 4);

  console.log("by type alpha:", ids((await host.search.executions({ workflow: "alpha" })).executions));
  console.log("by status failed:", ids((await host.search.executions({ status: "failed" })).executions));
  console.log(
    "by tags env=example priority=high:",
    ids((await host.search.executions({ tags: { env: "example", priority: "high" } })).executions),
  );
  const all = (await host.search.executions({ limit: 10 })).executions;
  const created = all.map((execution) => execution.created);
  if (created.length === 0) throw new Error("The index has no executions");
  const times = await host.search.executions({
    since: Math.min(...created) - 1,
    until: Math.max(...created) + 1,
    limit: 10,
  });
  console.log(`by time (${times.executions.length} executions):`, ids(times.executions));

  const pageOne = await host.search.executions({ workflow: "alpha", limit: 1 });
  if (pageOne.cursor === undefined) throw new Error("The first alpha page has no cursor");
  const pageTwo = await host.search.executions({ workflow: "alpha", limit: 1, cursor: pageOne.cursor });
  console.log(`two pages: ${ids(pageOne.executions)} then ${ids(pageTwo.executions)}`);

  const sessions = await host.search.sessions({ execution: first.id });
  console.log("sessions of the first alpha run:");
  for (const session of sessions.sessions) {
    console.log(
      `  ${session.session} agent=${session.agent ?? "-"} ` +
        `model=${session.model === null ? "-" : `${session.model.provider}/${session.model.modelId}`} ` +
        `tokens=${session.tokens} cost=${session.cost}`,
    );
  }

  const retry = await host.runs.retry(failed.id, { by: "example" });
  if (retry.result !== "started") throw new Error(`The retry was refused: ${retry.result}`);
  await until("the retried beta failure", async () => {
    const run = await host.runs.get(retry.id);
    return run?.status === "failed" ? run : undefined;
  });
  await settled(host, 5);
  const betaRuns = await host.search.executions({ workflow: "beta" });
  const oldRun = betaRuns.executions.find((row) => row.id === failed.id);
  const newRun = betaRuns.executions.find((row) => row.id === retry.id);
  console.log(
    `retry: old ${failed.id} retriedBy=${oldRun?.retriedBy ?? "-"}, ` +
      `new ${retry.id} retryOf=${newRun?.retryOf ?? "-"} key=${newRun?.startKey ?? "-"}`,
  );

  indexAnswers = {
    executions: await host.search.executions({ workflow: "alpha" }),
    sessions: await host.search.sessions({ execution: first.id }),
    summary: await host.search.summary({}),
  };
} finally {
  await host.close();
}

await rm(indexPath, { force: true });
await rm(`${indexPath}-wal`, { force: true });
await rm(`${indexPath}-shm`, { force: true });
console.log("index file deleted");

try {
  host = await opened();
  await settled(host, 5);
  const executions = await host.search.executions({ workflow: "alpha" });
  if (firstExecutionId === undefined) throw new Error("The first alpha run was not started");
  const sessions = await host.search.sessions({ execution: firstExecutionId });
  const summary = await host.search.summary({});
  const rebuilt = { executions, sessions, summary };
  console.log("rebuilt answers:", JSON.stringify(rebuilt) === JSON.stringify(indexAnswers) ? "same" : "different");
  if (JSON.stringify(rebuilt) !== JSON.stringify(indexAnswers)) {
    throw new Error("The rebuilt index gives other answers than the first one");
  }
  const info = await host.search.info();
  console.log(
    `info: version=${info.version} database=${info.databaseSize} bytes index=${info.indexSize} bytes ` +
      `indexed=${info.index.indexed ?? "-"} state=${info.index.state} pending=${info.index.pending}`,
  );
} finally {
  try {
    await host.close();
  } finally {
    await cleanup(database);
    await rm(`${indexPath}-wal`, { force: true });
    await rm(`${indexPath}-shm`, { force: true });
  }
}

function ids(rows: readonly ExecutionRow[]): string {
  return rows.map((row) => String(row.id)).join(", ");
}

/** Waits until the index has caught up and holds at least `least` executions. */
async function settled(current: Host, least: number): Promise<void> {
  await until(
    "the index to catch up",
    async () => {
      const info = await current.search.info();
      return info.index.indexed !== null && info.index.indexed >= least && info.index.pending === 0
        ? info
        : undefined;
    },
    20_000,
  );
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    return run?.status === "completed" ? run : undefined;
  });
}

function finish(value: JsonValue) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 15_000,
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
