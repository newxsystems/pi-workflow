// Example 03: records after the host reopens. Tags, a note, a caught step failure, two child runs and a delivered event.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { bool, obj, str } from "@earendil-works/pi-schema";
import {
  defineWorkflow,
  openHost,
  StepFailed,
  type ExecutionRun,
  type RunId,
  type RunInfo,
  type Runs,
  type WorkflowEvent,
} from "../src/index.ts";

const DAY = 24 * 60 * 60 * 1_000;
const Text = obj({ text: str() });
const Approval = obj({ approved: bool() });

const review = defineWorkflow({
  name: "records-review",
  version: 1,
  input: obj({ id: str() }),
  tags: { stage: "review", team: "records" },
  async run(ctx, input) {
    const written = await ctx.agent("write", {
      session: "writer",
      prompt: `[writer] ${input.id}`,
      schema: Text,
      tags: { role: "writer", team: "records" },
    });
    return { text: written.text };
  },
});

const records = defineWorkflow({
  name: "records",
  version: 1,
  input: obj({ id: str() }),
  tags: { team: "records", stage: "records" },
  async run(ctx, input) {
    ctx.tag({ phase: "started" });
    ctx.note("started", { id: input.id });
    const plan = await ctx.agent("plan", {
      session: "planner",
      prompt: `[planner] ${input.id}`,
      schema: Text,
      tags: { role: "planner" },
    });
    let caught = "";
    try {
      await ctx.step("flaky", () => {
        throw new Error("expected step failure");
      });
    } catch (error) {
      caught = error instanceof StepFailed ? error.key : "not a StepFailed";
      ctx.note("caught", { key: caught });
    }
    const children = await Promise.all([
      ctx.child("child-a", review, { id: `${input.id}-a` }),
      ctx.child("child-b", review, { id: `${input.id}-b` }),
    ]);
    const code = await ctx.agent("code", {
      session: "coder",
      prompt: `[coder] ${plan.text}`,
      schema: Text,
      tags: { role: "coder" },
    });
    const approval = await ctx.waitFor("approve", { schema: Approval, timeoutMs: DAY });
    await Promise.race([
      ctx.waitFor("leftover", { schema: Approval, timeoutMs: DAY }),
      ctx.agent("last", {
        session: "coder",
        prompt: `[coder] finish ${code.text}`,
        schema: Text,
        tags: { role: "coder" },
      }),
    ]);
    ctx.tag({ phase: "done" });
    ctx.note("finished", {
      approved: approval.kind === "value" && approval.value.approved,
      caught,
    });
    return {
      text: code.text,
      children: children.map((child) => child.text),
      approved: approval.kind === "value" && approval.value.approved,
    };
  },
});

console.log("Example 03: records survive close and reopen");

const model = createModels();
const faux = fauxProvider();
model.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 100 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  await delay(10);
  if (prompt.includes("[planner]")) return finish({ text: "a plan" });
  if (prompt.includes("[coder]")) return finish({ text: "some code" });
  if (prompt.includes("[writer]")) return finish({ text: `review: ${firstLine(prompt)}` });
  return finish({ text: "ok" });
});
faux.setResponses(responses);

const dir = join(import.meta.dirname, "..", "data");
const database = join(dir, "example-03.sqlite");
await mkdir(dir, { recursive: true });
await cleanup(database);

const host = await openHost({
  database,
  workflows: [records, review],
  models: model,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 2 },
  onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
});

let runId: RunId | undefined;
try {
  const run = await host.runs.start(
    records,
    "R-1",
    { id: "R-1" },
    { tags: { env: "example" }, trigger: { kind: "manual", name: "records-example" } },
  );
  runId = run.id;
  await until("the run to park", async () => {
    const current = await host.runs.get(run.id);
    return current?.status === "waiting" ? current : undefined;
  });
  const delivery = await host.runs.deliver(run.id, "approve", { approved: true }, { by: "reviewer" });
  console.log(`delivery: ${delivery.result}`);
  const done = await completed(host.runs, run.id, "records run");
  console.log("result:", JSON.stringify(done.result));
} finally {
  await host.close();
}

const reopened = await openHost({
  database,
  workflows: [records, review],
  models: model,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 2 },
  onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
});

try {
  if (runId === undefined) throw new Error("The example run did not start");
  const tree = await reopened.runs.execution(runId);
  if (tree === undefined) throw new Error(`Execution ${String(runId)} was not found after reopen`);
  console.log("tree:");
  for (const root of tree.runs) printRun(root, 1);

  const sessions = await reopened.runs.sessions(runId);
  if (sessions === undefined) throw new Error(`Sessions of execution ${String(runId)} were not found after reopen`);
  console.log("sessions:");
  for (const group of sessions.groups) {
    console.log(`  run ${group.runId}`);
    for (const session of group.sessions) {
      console.log(
        `    ${session.session} agent=${String(session.agent)} tags=${JSON.stringify(session.tags)} ` +
          `tokens=${session.usage.totalTokens} cost=${session.usage.cost}`,
      );
    }
  }

  const events = await reopened.runs.events(runId, { limit: 200 });
  if (events === undefined) throw new Error(`Events of execution ${String(runId)} were not found after reopen`);
  console.log(`events (${events.events.length}, cursor ${String(events.cursor)}):`);
  for (const event of events.events) console.log(`  ${eventLine(event)}`);
} finally {
  try {
    await reopened.close();
  } finally {
    await cleanup(database);
  }
}

function printRun(run: ExecutionRun, depth: number): void {
  const indent = "  ".repeat(depth);
  console.log(
    `${indent}${run.workflow}@${run.version} run=${run.id} ${run.status} tags=${JSON.stringify(run.tags)} ` +
      `trigger=${run.trigger === null ? "parent" : run.trigger.kind}`,
  );
  for (const operation of run.operations) {
    console.log(
      `${indent}  ${operation.kind} ${operation.key} ${operation.status}` +
        `${operation.session === null ? "" : ` session=${operation.session}`}` +
        `${operation.error === null ? "" : ` error=${operation.error}`}`,
    );
  }
  for (const child of run.children) printRun(child, depth + 1);
}

function eventLine(event: WorkflowEvent): string {
  switch (event.type) {
    case "run.started":
    case "run.cancel-requested":
      return `${event.type} run=${event.runId}`;
    case "run.paused":
    case "run.resumed":
      return `${event.type} run=${event.runId} by=${String(event.by)}`;
    case "run.ended":
      return `${event.type} run=${event.runId} ${event.status}`;
    case "op.created":
      return `${event.type} run=${event.runId} ${event.kind} ${event.key}`;
    case "op.ended":
      return `${event.type} run=${event.runId} ${event.key} ${event.status}`;
    case "step.attempt-failed":
      return `${event.type} run=${event.runId} ${event.key} attempt=${event.attempt}`;
    case "step.ended":
      return `${event.type} run=${event.runId} ${event.key} ${event.status}`;
    case "message.received":
      return `${event.type} run=${event.runId} session=${event.key} by=${event.by}`;
    case "event.delivered":
      return `${event.type} run=${event.runId} ${event.key} by=${String(event.by)}`;
    case "tag.set":
      return `${event.type} run=${event.runId} ${event.key}=${event.value}`;
    case "note":
      return `${event.type} run=${event.runId} ${event.key}`;
    case "reminder.set":
      return `${event.type} run=${event.runId} ${event.key} due=${new Date(event.dueAt).toISOString()}`;
    case "reminder.cancelled":
      return `${event.type} run=${event.runId} ${event.key}`;
    case "reminder.fired":
      return `${event.type} run=${event.runId} ${event.key} turn=${event.turn}`;
    case "snapshot.created":
      return `${event.type} run=${event.runId} ${event.workspace} ${event.key} bytes=${event.bytes}`;
    case "workspace.restored":
      return `${event.type} run=${event.runId} ${event.workspace} from=${event.from} source-run=${event.sourceRun}`;
    case "snapshots.removed":
      return `${event.type} run=${event.runId} ${event.why} bytes=${event.bytes}`;
  }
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

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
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

async function cleanup(database: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
