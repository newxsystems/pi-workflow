// Example 23: pause and resume. A paused run stops where it is, with its child runs and sessions, and goes on from there.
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
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineSchedule,
  defineTool,
  defineWorkflow,
  openHost,
  type Host,
  type PauseResult,
  type RunId,
  type RunInfo,
} from "../src/index.ts";

const Text = obj({ text: str() });
const Id = obj({ id: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-23.sqlite");

/** Everything the tools and inline steps did, in order. */
const done: string[] = [];

const work = defineTool({
  name: "work",
  description: "Work for a moment, standing in for a real tool.",
  parameters: Id,
  async execute(args) {
    done.push(`start ${args.id}`);
    await delay(300);
    done.push(`end ${args.id}`);
    return { output: [{ type: "text", text: `worked on ${args.id}` }] };
  },
});

const worker = defineAgent({
  name: "worker",
  instructions: "You are the example agent. Answer through the finish tool.",
  tools: [work],
});

/** One agent step: the prompt says which calls the scripted model makes, round by round. */
const agent = defineWorkflow({
  name: "pause-agent",
  version: 1,
  input: obj({ rounds: str() }),
  async run(ctx, input) {
    const answer = await ctx.agent("work", {
      agent: "worker",
      prompt: `rounds: ${input.rounds}`,
      schema: Text,
      timeoutMs: 3_000,
    });
    return { text: answer.text };
  },
});

const steps = defineWorkflow({
  name: "pause-steps",
  version: 1,
  input: Id,
  async run(ctx, input) {
    for (const name of ["first", "second"]) {
      await ctx.step(name, async () => {
        done.push(`start ${input.id}-${name}`);
        await delay(300);
        done.push(`end ${input.id}-${name}`);
        return name;
      });
    }
    return { id: input.id };
  },
});

const parent = defineWorkflow({
  name: "pause-parent",
  version: 1,
  input: Id,
  async run(ctx, input) {
    await ctx.child("child", steps, { id: input.id });
    return { id: input.id };
  },
});

const waits = defineWorkflow({
  name: "pause-waits",
  version: 1,
  input: Id,
  async run(ctx) {
    const answer = await ctx.waitFor("person", { schema: Text });
    return { text: answer.kind === "value" ? answer.value.text : "nobody answered" };
  },
});

/** A sleep that the workflow asks for while a step still runs beside it. */
const beside = defineWorkflow({
  name: "pause-beside",
  version: 1,
  input: Id,
  async run(ctx, input) {
    await Promise.all([
      ctx.step("step", async () => {
        done.push(`start ${input.id}`);
        await delay(300);
        return input.id;
      }),
      ctx.sleep("sleep", 1_500),
    ]);
    return { id: input.id };
  },
});

const polls: number[] = [];
const schedule = defineSchedule({
  name: "every-second",
  everyMs: 1_000,
  poll: ({ now }) => {
    polls.push(now);
    return [];
  },
});

console.log("Example 23: pause and resume");
await mkdir(dataDir, { recursive: true });
await cleanup();

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 100 }, (): FauxResponseStep => (context: TranscriptContext) => {
  const prompt = context.messages.findLast((message) => message.role === "user");
  const rounds = (prompt === undefined ? "" : contentText(prompt.content)).replace(/^rounds: /, "").split(" ");
  const round = rounds[context.messages.filter((message) => message.role === "assistant").length];
  const calls = round === undefined
    ? [fauxToolCall("finish", { value: { text: rounds.join(" ") } })]
    : round.split("+").map((id) => fauxToolCall("work", { id }));
  return fauxAssistantMessage(calls, { stopReason: "toolUse" });
}));

const opened = (): Promise<Host> =>
  openHost({
    database,
    workflows: [agent, steps, parent, waits, beside],
    agents: [worker],
    schedules: [schedule],
    models,
    defaultModel: { provider: "faux", modelId: faux.getModel().id },
    limits: { agents: 1 },
    onReport: (report) => {
      throw new Error(`Unexpected report ${report.kind}: ${String("error" in report ? report.error : "")}`);
    },
  });

let host = await opened();
try {
  // 1. A pause while a tool runs: the tool finishes, the next call waits, and the only slot is free for another run.
  const one = await host.runs.start(agent, "one", { rounds: "a b" });
  await until("tool a to start", () => done.includes("start a"));
  expect("the pause", await host.runs.pause(one.id, { by: "amir" }), { result: "paused", changed: true });
  expect("a second pause", await host.runs.pause(one.id), { result: "paused", changed: false });
  const other = await host.runs.start(agent, "other", { rounds: "x" });
  await completed(other.id);
  check(done.includes("end a"), "the running tool did not finish");
  check(!done.includes("start b"), "a new tool call started while the run was paused");
  const held = await host.runs.get(one.id);
  check(held?.status === "waiting" && held.paused?.by === "amir", `the paused run says ${JSON.stringify(held)}`);
  console.log("paused during tool a: a finished, b waits, and another run used the only slot");

  // 2. The step has a limit of 3 seconds and stays paused for longer. Its time does not run.
  await delay(3_200);
  expect("the resume", await host.runs.resume(one.id, { by: "amir" }), { result: "resumed", changed: true });
  expect("a second resume", await host.runs.resume(one.id), { result: "resumed", changed: false });
  await completed(one.id);
  check(count("start a") === 1 && count("start b") === 1, "a tool call ran twice");
  console.log("resumed after more than the step's time limit: b ran once and the run completed");

  // 3. Two calls of one answer are both held, and both run once after the resume.
  const two = await host.runs.start(agent, "two", { rounds: "c d+e" });
  await until("tool c to start", () => done.includes("start c"));
  await host.runs.pause(two.id);
  await delay(1_500);
  check(!done.includes("start d") && !done.includes("start e"), "a call of the paused round started");
  await host.runs.resume(two.id);
  await completed(two.id);
  check(count("start d") === 1 && count("start e") === 1, "the held calls did not run exactly once");
  console.log("two held calls of one answer each ran once after the resume");

  // 4. A pause during an inline step, in a run and in a child run: the step's result is stored, the next step waits.
  const plain = await host.runs.start(steps, "plain", { id: "plain" });
  const family = await host.runs.start(parent, "family", { id: "family" });
  await until("both first steps", () => done.includes("start plain-first") && done.includes("start family-first"));
  await Promise.all([host.runs.pause(plain.id), host.runs.pause(family.id)]);
  await delay(600);
  for (const id of ["plain", "family"]) {
    check(done.includes(`end ${id}-first`) && !done.includes(`start ${id}-second`), `${id} did not stop between its steps`);
  }
  const child = (await host.runs.execution(family.id))?.runs[0]?.children[0];
  if (child === undefined) throw new Error("The parent has no child run");
  check(child.paused !== null, "the child run does not show the pause of its execution");
  const refused = await host.runs.pause(child.id);
  check(refused.result === "refused" && refused.message.includes(String(family.id)), "a child run's pause was not refused");
  console.log("a run and a child run stopped between two steps; pausing the child alone is refused");

  // 5. An event delivered while paused is kept. 6. The pause survives closing and opening the host.
  const asks = await host.runs.start(waits, "asks", { id: "asks" });
  await until("the wait", async () => (await host.runs.get(asks.id))?.status === "waiting");
  await host.runs.pause(asks.id);
  expect("the delivery", await host.runs.deliver(asks.id, "person", { text: "hello" }), { result: "delivered" });
  await host.close();
  host = await opened();
  await delay(300);
  for (const id of [plain.id, family.id, asks.id]) {
    const run = await host.runs.get(id);
    check(run?.status === "waiting" && run.paused !== null, `run ${id} is not paused after the reopen`);
  }
  for (const id of [plain.id, family.id, asks.id]) await host.runs.resume(id);
  await Promise.all([completed(plain.id), completed(family.id)]);
  check(count("start plain-first") === 1 && count("start family-second") === 1, "an inline step ran twice");
  const answered = await completed(asks.id);
  expect("the delivered event", answered.result, { text: "hello" });
  console.log("three paused runs survived a restart; the event delivered while paused arrived after the resume");

  // 7. A sleep keeps its time, also one the run had not stored yet when it was paused.
  const slept = await host.runs.start(beside, "beside", { id: "beside" });
  await until("the step beside the sleep", () => done.includes("start beside"));
  await host.runs.pause(slept.id);
  await delay(1_800);
  await host.runs.resume(slept.id);
  const resumedAt = Date.now();
  await completed(slept.id);
  check(Date.now() - resumedAt < 1_000, `the sleep went on for ${Date.now() - resumedAt} ms after the resume`);
  console.log("a sleep that ended while the run was paused did not start again");

  // 8. A paused run can be cancelled, which is final.
  const cancelled = await host.runs.start(waits, "cancelled", { id: "cancelled" });
  await host.runs.pause(cancelled.id);
  await host.runs.cancel(cancelled.id);
  await until("the cancel", async () => (await host.runs.get(cancelled.id))?.status === "cancelled");
  check((await host.runs.resume(cancelled.id)).result === "refused", "a cancelled run could be resumed");
  check((await host.runs.get(cancelled.id))?.paused === null, "a cancelled run still says that it is paused");
  const events = (await host.runs.events(one.id))?.events.map((event) => event.type) ?? [];
  check(events.includes("run.paused") && events.includes("run.resumed"), "the pause or the resume has no event");
  console.log("a paused run was cancelled, and its resume refused");

  // 9. A paused schedule does not poll; the ticks it missed become one tick at the resume.
  await until("a first poll", () => polls.length > 0);
  expect("the schedule's pause", await host.schedules.pause("every-second"), { result: "paused", changed: true });
  check((await host.schedules.list())[0]?.paused !== null, "the list does not show the paused schedule");
  await delay(300);
  const before = polls.length;
  await delay(2_500);
  check(polls.length === before, "a paused schedule polled");
  await host.schedules.resume("every-second");
  await until("the tick at the resume", () => polls.length > before);
  check(polls.length === before + 1, `${polls.length - before} ticks ran at the resume`);
  console.log("a paused schedule did not poll, and ticked once at the resume");
  const unknown: PauseResult = await host.schedules.pause("nothing");
  expect("an unknown schedule", unknown, { result: "not_found" });
} finally {
  await host.close();
}

async function completed(id: RunId): Promise<RunInfo> {
  let run: RunInfo | undefined;
  await until(`run ${id} to end`, async () => {
    run = await host.runs.get(id);
    return run !== undefined && run.status !== "running" && run.status !== "waiting";
  });
  if (run?.status !== "completed") throw new Error(`Run ${id} is ${String(run?.status)}: ${run?.error ?? ""}`);
  return run;
}

async function until(what: string, ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

function count(entry: string): number {
  return done.filter((line) => line === entry).length;
}

function check(holds: boolean, problem: string): void {
  if (!holds) throw new Error(problem);
}

function expect(what: string, actual: unknown, wanted: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${what} answered ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`);
  }
}

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
