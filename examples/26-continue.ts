// Example 26: continuing sessions. A later run goes on with a copy of an earlier run's session, which stays as it was.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineTool,
  defineWorkflow,
  openHost,
  StepFailed,
  type EnvironmentDefinition,
  type Host,
  type RunId,
  type RunInfo,
  type SessionInfo,
} from "../src/index.ts";

const Text = obj({ text: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-26.sqlite");

const slow = defineTool({
  name: "slow",
  description: "Take a moment.",
  parameters: obj({}),
  async execute() {
    await delay(700);
    return { output: [{ type: "text", text: "done" }] };
  },
});

const clerk = defineAgent({ name: "clerk", tools: [slow] });

/** Workspaces that belong to one run each, as Docker's do. */
const own: EnvironmentDefinition = {
  kind: "own",
  freshWorkspace: true,
  check: async () => undefined,
  create: () => new NodeExecutionEnv({ cwd: dataDir }),
};

/** One question to the clerk, in a new session or as the next one of an old session. */
const question = defineWorkflow({
  name: "question",
  version: 1,
  input: obj({ text: str(), continues: opt(num()), agent: opt(str()), own: opt(bool()) }),
  async run(ctx, input) {
    try {
      const answer = await ctx.agent("answer", {
        agent: input.agent ?? "clerk",
        session: "talk",
        prompt: input.text,
        schema: Text,
        ...(input.continues === undefined ? {} : { continues: input.continues }),
        ...(input.own === true ? { environment: { kind: "own", workspace: "desk" } } : {}),
      });
      return answer.text;
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      return error.message;
    }
  },
});

console.log("Example 26: continuing sessions");
await mkdir(dataDir, { recursive: true });
await cleanup();

// The scripted model answers with every question it can see, so an answer shows what the session remembers.
const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 100 }, (): FauxResponseStep => (context: TranscriptContext) => {
  const questions = context.messages.flatMap((message) => (message.role === "user" ? [contentText(message.content)] : []));
  const last = context.messages.at(-1);
  const call = questions.at(-1) === "slowly" && last?.role === "user"
    ? fauxToolCall("slow", {})
    : fauxToolCall("finish", { value: { text: questions.join(", ") } });
  return fauxAssistantMessage([call], { stopReason: "toolUse" });
}));

const opened = (): Promise<Host> =>
  openHost({
    database,
    workflows: [question],
    agents: [clerk],
    environments: { own },
    models,
    defaultModel: { provider: "faux", modelId: faux.getModel().id },
    limits: { agents: 2 },
    onReport: (report) => {
      throw new Error(`Unexpected report ${report.kind}: ${String("error" in report ? report.error : "")}`);
    },
  });

let host = await opened();
let asked = 0;
try {
  // 1. Three runs, one conversation. A restart in between changes nothing.
  const first = await ask({ text: "one" });
  const second = await ask({ text: "two", continues: first.session.conversationId });
  await host.close();
  host = await opened();
  const third = await ask({ text: "three", continues: second.session.conversationId });
  expect("the third answer", third.said, "one, two, three");
  check(third.session.continues === second.session.conversationId, "the session does not say what it continues");
  check(first.session.continues === null, "the first session says that it continues another");
  check(third.session.usage.totalTokens < first.session.usage.totalTokens * 4, "the copy counts the cost of its source");
  console.log("the third run knew what was said in the first two, also after a restart");

  // 2. The source stays as it was, so another run can go on from the same point.
  const other = await ask({ text: "another two", continues: first.session.conversationId });
  expect("the other second answer", other.said, "one, another two");
  const source = await host.runs.messages(first.session.conversationId);
  check(source?.filter((message) => message.role === "user").length === 1, "the source session was changed");
  console.log("a second copy of the first session began at the same point; the source did not change");

  // 3. What cannot be continued fails its step with the reason.
  const working = await host.runs.start(question, "working", { text: "slowly" });
  let busy: SessionInfo | undefined;
  await until("the slow session to work", async () => {
    busy = await sessionOf(working.id);
    return (await host.runs.events(working.id))?.events.some((event) => event.type === "op.created") === true && busy !== undefined;
  });
  await delay(200);
  const desk = await ask({ text: "at my desk", own: true });
  const refusals = [
    await ask({ text: "x", continues: 999_999 }),
    await ask({ text: "x", continues: working.id }),
    await ask({ text: "x", continues: first.session.conversationId, agent: "default" }),
    await ask({ text: "x", continues: busy?.conversationId ?? 0 }),
    await ask({ text: "x", continues: desk.session.conversationId }),
  ].map((run) => JSON.stringify(run.said));
  for (const [index, part] of ["no session 999999", `no session ${working.id}`, "keeps agent", "still working", "only its own run has"].entries()) {
    check(refusals[index]?.includes(part) === true, `refusal ${index} is ${refusals[index]}`);
  }
  const moved = await ask({ text: "and again", continues: desk.session.conversationId, own: true });
  expect("the answer in a new workspace", moved.said, "at my desk, and again");
  await ended(working.id);
  const after = await ask({ text: "again", continues: busy?.conversationId ?? 0 });
  expect("the answer after the slow one", after.said, "slowly, again");
  console.log("an unknown session, another agent, a session at work and one with its own workspace were refused");
} finally {
  await host.close();
}

async function ask(input: { text: string; continues?: number; agent?: string; own?: boolean }) {
  const { id } = await host.runs.start(question, `question-${++asked}`, input);
  const run = await ended(id);
  const session = await sessionOf(id);
  if (run.status !== "completed" || session === undefined) throw new Error(`Run ${id} is ${run.status}: ${run.error ?? ""}`);
  return { said: run.result, session };
}

async function sessionOf(id: RunId): Promise<SessionInfo | undefined> {
  return (await host.runs.sessions(id))?.groups[0]?.sessions[0];
}

async function ended(id: RunId): Promise<RunInfo> {
  let run: RunInfo | undefined;
  await until(`run ${id} to end`, async () => {
    run = await host.runs.get(id);
    return run !== undefined && run.status !== "running" && run.status !== "waiting";
  });
  if (run === undefined) throw new Error(`Run ${id} is gone`);
  return run;
}

async function until(what: string, ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

function check(holds: boolean, problem: string): void {
  if (!holds) throw new Error(problem);
}

function expect(what: string, actual: unknown, wanted: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${what} is ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`);
  }
}

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
