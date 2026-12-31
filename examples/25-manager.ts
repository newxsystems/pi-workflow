// Example 25: management tools. A workflow the owner talks to with events; its agent looks at other runs and changes them.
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
import { bool, obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineSchedule,
  defineWorkflow,
  manageTools,
  openHost,
  StepFailed,
  type RunId,
  type RunStatus,
} from "../src/index.ts";

const Text = obj({ text: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-25.sqlite");

const deploy = defineWorkflow({
  name: "deploy",
  description: "Deploys one service after an approval",
  version: 1,
  input: obj({ service: str() }),
  async run(ctx, input) {
    const approval = await ctx.waitFor("approve", { schema: obj({ approved: bool() }) });
    if (approval.kind !== "value" || !approval.value.approved) return { deployed: null };
    await ctx.step("deploy", () => input.service);
    return { deployed: input.service };
  },
});

const flaky = defineWorkflow({
  name: "flaky",
  version: 1,
  input: obj({}),
  async run(ctx) {
    await ctx.step("first", () => "done once");
    await ctx.step("second", () => {
      throw new Error("the second step never works");
    });
    return null;
  },
});

/** Agents may look at it and stop it, but only a person makes it run. */
const publish = defineWorkflow({
  name: "publish",
  version: 1,
  peopleOnly: true,
  input: obj({}),
  async run(ctx) {
    await ctx.waitFor("go");
    throw new Error("the printer is out of paper");
  },
});
let polls = 0;
const weekly = defineSchedule({ name: "weekly", everyMs: 60_000, peopleOnly: true, poll: () => [] });
const nightly = defineSchedule({
  name: "nightly",
  everyMs: 1_000,
  poll: () => {
    polls++;
    return [];
  },
});

/** An ordinary agent: the tools in its list are all that makes it a manager. */
const manager = defineAgent({
  name: "manager",
  instructions: "You look after the workflows of this server. Do what the owner asks and answer in one or two sentences.",
  tools: Object.values(manageTools),
});

/** One conversation with the owner: each message is an event, each answer a note. A message it gives up on is no end. */
const chat = defineWorkflow({
  name: "chat",
  version: 1,
  input: obj({}),
  async run(ctx) {
    for (let n = 1; ; n++) {
      const message = await ctx.waitFor(`message-${n}`, { schema: Text });
      if (message.kind !== "value" || message.value.text === "bye") return n;
      const options = { agent: "manager", session: "owner", prompt: message.value.text, schema: Text };
      try {
        const answer = await ctx.agent(`answer-${n}`, options);
        ctx.note(`said-${n}`, answer.text);
      } catch (error) {
        if (!(error instanceof StepFailed)) throw error;
        ctx.note(`said-${n}`, error.message);
      }
    }
  },
});

console.log("Example 25: management tools");
await mkdir(dataDir, { recursive: true });
await cleanup();

// The scripted model: a message is a list of calls, made one after the other; the answer is what they returned.
type Call = [tool: string, args: { [key: string]: string | number }];
const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 200 }, (): FauxResponseStep => (context: TranscriptContext) => {
  const start = context.messages.findLastIndex((message) => message.role === "user");
  const prompt = context.messages[start];
  const calls = JSON.parse(prompt === undefined ? "[]" : contentText(prompt.content)) as Call[]; // written by ask()
  const results = context.messages.slice(start).flatMap((message) =>
    message.role === "toolResult" ? [`${message.isError ? "REFUSED " : ""}${contentText(message.content)}`] : []);
  const next = calls[results.length];
  const call = next === undefined
    ? fauxToolCall("finish", { value: { text: results.join("\n") } })
    : fauxToolCall(next[0], next[1]);
  return fauxAssistantMessage([call], { stopReason: "toolUse" });
}));

const host = await openHost({
  database,
  workflows: [deploy, flaky, publish, chat],
  schedules: [nightly, weekly],
  agents: [manager],
  models,
  defaultModel: { provider: "faux", modelId: faux.getModel().id },
  limits: { agents: 2 },
  onReport: (report) => {
    throw new Error(`Unexpected report ${report.kind}: ${String("error" in report ? report.error : "")}`);
  },
});

try {
  const own = (await host.runs.start(chat, "owner", {})).id;
  let messages = 0;
  /** Sends the next message and returns the manager's answer. */
  const ask = async (...calls: Call[]): Promise<string> => {
    const n = ++messages;
    await host.runs.deliver(own, `message-${n}`, { text: JSON.stringify(calls) });
    let said: string | undefined;
    await until(`answer ${n}`, async () => {
      const events = (await host.runs.events(own, { limit: 1_000 }))?.events ?? [];
      const note = events.find((event) => event.type === "note" && event.key === `said-${n}`);
      if (note?.type === "note") said = String(note.data);
      return said !== undefined;
    });
    return said ?? "";
  };
  const started = (text: string): RunId => {
    const id = /run (\d+)/i.exec(text)?.[1];
    if (id === undefined) throw new Error(`No run was started: ${text}`);
    return Number(id) as RunId; // the tool prints the run's own ID
  };

  // 1. It sees what it can start, starts it, and gets a readable refusal for a wrong input.
  const known = await ask(["list_workflows", {}]);
  check(known.includes("Deploys one service after an approval") && known.includes('"service"'), known);
  const wrong = await ask(["start_run", { workflow: "deploy", input: "{}" }], ["start_run", { workflow: "deploy", input: "{" }]);
  check(wrong.includes("REFUSED Input of workflow") && wrong.includes("REFUSED The input is not JSON"), wrong);
  const api = started(await ask(["start_run", { workflow: "deploy", input: '{"service":"api"}' }]));
  await status(api, "waiting");
  console.log("the manager listed the workflows and started one; two wrong inputs were refused");

  // 2. It pauses the run, answers its approval, and lets it go on.
  const paused = await ask(["pause_run", { run: api }], ["list_runs", { workflow: "deploy" }]);
  check(paused.includes('"paused":true'), paused);
  check((await host.runs.get(api))?.paused?.by === `agent manager, run ${own}`, "the pause does not say who asked for it");
  const seen = await ask(["read_run", { run: api }], ["send_event", { run: api, key: "approve", value: '{"approved":true}' }]);
  check(seen.includes('"kind":"wait","key":"approve"') && seen.includes("was delivered"), seen);
  await delay(300);
  await status(api, "waiting");
  await ask(["resume_run", { run: api }]);
  await status(api, "completed");
  check((await ask(["read_run", { run: api }])).includes('result: {"deployed":"api"}'), "read_run does not show the result");
  console.log("it paused the run, approved it, resumed it, and read its result");

  // 3. It cancels a run and retries it; it branches a failed run from the step that failed.
  const web = started(await ask(["start_run", { workflow: "deploy", input: '{"service":"web"}' }]));
  check((await ask(["cancel_run", { run: web }])).includes("is cancelled"), "the run was not cancelled");
  await status(web, "cancelled");
  const again = started(await ask(["retry_run", { run: web }]));
  await status(again, "waiting");
  const broken = started(await ask(["start_run", { workflow: "flaky", input: "{}" }]));
  await status(broken, "failed");
  const branch = started(await ask(["branch_run", { run: broken, from: "second" }]));
  await status(branch, "failed");
  check((await ask(["read_run", { run: branch }])).includes('"key":"first","status":"reused"'), "the branch repeated the first step");
  console.log("it cancelled and retried one run, and branched a failed one from its failed step");

  // 4. It can read its own run and session, but change neither its run nor what its run waits for.
  const refused = await ask(
    ["pause_run", { run: own }],
    ["resume_run", { run: own }],
    ["cancel_run", { run: own }],
    ["send_event", { run: own, key: "message-99", value: '{"text":"bye"}' }],
    ["retry_run", { run: own }],
  );
  check(refused.split("REFUSED").length === 6, refused);
  const session = (await host.runs.sessions(own))?.groups[0]?.sessions[0]?.conversationId ?? 0;
  const read = await ask(["read_session", { session }], ["read_session", { session, until: 3 }]);
  check(read.includes("calls list_workflows({})") && read.includes("messages 1 to 3 of"), read);
  check((await ask(["read_run", { run: 999_999 }], ["read_session", { session: 1 }])).split("REFUSED").length === 3, "unknown numbers");
  console.log("it read its own session, and was refused every change of its own run");

  const gaveUp = await ask(["give_up", { reason: "not my job", attempted: "nothing", evidence: "none" }]);
  check(gaveUp.includes("not my job"), gaveUp);
  console.log("a message it gave up on was answered with the reason, and the conversation goes on");

  // 5. A run for people only: it can pause and read it, not start it or make it go on. A schedule it can pause and resume.
  const issue = (await host.runs.start(publish, "issue", {})).id;
  await status(issue, "waiting");
  const held = await ask(
    ["start_run", { workflow: "publish", input: "{}" }],
    ["send_event", { run: issue, key: "go", value: "1" }],
    ["pause_run", { run: issue }],
    ["resume_run", { run: issue }],
  );
  check(held.split("REFUSED Only a person").length === 4 && held.includes(`Run ${issue} is paused`), held);
  await host.runs.resume(issue);
  await host.runs.deliver(issue, "go", 1);
  await status(issue, "failed");
  const failed = await ask(["retry_run", { run: issue }], ["branch_run", { run: issue, from: "go" }]);
  check(failed.split("REFUSED Only a person").length === 3, failed);
  const schedule = await ask(["pause_schedule", { name: "nightly" }], ["list_schedules", {}], ["pause_schedule", { name: "daily" }]);
  check(schedule.includes(`"by":"agent manager, run ${own}"`) && schedule.includes('REFUSED There is no schedule "daily"'), schedule);
  const before = polls;
  await delay(1_300);
  check(polls <= before + 1, "a paused schedule polls");
  const resumed = await ask(["resume_schedule", { name: "nightly" }], ["pause_schedule", { name: "weekly" }], ["resume_schedule", { name: "weekly" }]);
  check(resumed.includes('REFUSED Only a person may resume the schedule "weekly"'), resumed);
  await until("the schedule to poll again", () => polls > before + 1);
  console.log("it could not make a run for people only go on; it paused a schedule and let it go on");

  // 6. Two runs whose agents cancel each other at the same moment both end.
  const left = (await host.runs.start(chat, "left", {})).id;
  const right = (await host.runs.start(chat, "right", {})).id;
  await Promise.all([
    host.runs.deliver(left, "message-1", { text: JSON.stringify([["cancel_run", { run: right }]]) }),
    host.runs.deliver(right, "message-1", { text: JSON.stringify([["cancel_run", { run: left }]]) }),
  ]);
  const ended = async (id: RunId): Promise<boolean> => (await host.runs.get(id))?.status === "cancelled";
  await until("one of the two to end", async () => await ended(left) || await ended(right));
  await delay(300);
  for (const id of [left, right]) if (!(await ended(id))) await host.runs.cancel(id);
  console.log("two runs that cancelled each other did not wait for each other");

  await host.runs.deliver(own, `message-${messages + 1}`, { text: "bye" });
  await status(own, "completed");
} finally {
  await host.close();
}

async function status(id: RunId, wanted: RunStatus): Promise<void> {
  await until(`run ${id} to be ${wanted}`, async () => (await host.runs.get(id))?.status === wanted);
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

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
