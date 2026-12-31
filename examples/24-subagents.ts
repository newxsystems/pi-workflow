// Example 24: subagents. An agent hands parts of its work to other agents, waits for their answers, and goes on.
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
  defineTool,
  defineWorkflow,
  openHost,
  type AgentDefinition,
  type ExecutionOperation,
  type Host,
  type RunId,
  type RunInfo,
} from "../src/index.ts";

const Text = obj({ text: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-24.sqlite");

/** What the scripted model does with a prompt: a list of rounds, each a list of calls, and then its answer. */
type Call = { tool: string; args: { [key: string]: string } };
type Script = { rounds: Call[][]; answer?: string };

const script = (value: Script): string => JSON.stringify(value);
const works = (id: string): Call => ({ tool: "work", args: { id } });
const asks = (agent: string, task: string, name?: string): Call => ({
  tool: "subagent",
  args: { agent, task, ...(name === undefined ? {} : { name }) },
});

/** Everything the work tool did, in order, and how many of its calls ran at the same time. */
const done: string[] = [];
let working = 0;
let mostWorking = 0;

const work = defineTool({
  name: "work",
  description: "Work for a moment, standing in for a real tool.",
  parameters: obj({ id: str() }),
  async execute(args) {
    done.push(`start ${args.id}`);
    working++;
    mostWorking = Math.max(mostWorking, working);
    await delay(500);
    working--;
    done.push(`end ${args.id}`);
    return { output: [{ type: "text", text: `worked on ${args.id}` }] };
  },
});

const helper = defineAgent({
  name: "helper",
  description: "Does one piece of work and reports it",
  tools: [work],
  reminders: true,
});

const lead = defineAgent({
  name: "lead",
  instructions: "You lead. Give the pieces of work to your helpers.",
  subagents: { agents: ["helper"], atOnce: 2, total: 5 },
});

/** One helper at a time, so that two calls take longer than a short step limit. */
const patient = defineAgent({ name: "patient", subagents: { agents: ["helper"], atOnce: 1, total: 2 } });

const job = defineWorkflow({
  name: "subagents-job",
  version: 1,
  input: obj({ agent: str(), prompt: str() }),
  async run(ctx, input) {
    const answer = await ctx.agent("lead", {
      agent: input.agent,
      prompt: input.prompt,
      schema: Text,
      timeoutMs: input.agent === "patient" ? 900 : 10_000,
    });
    return { text: answer.text };
  },
});

console.log("Example 24: subagents");
await mkdir(dataDir, { recursive: true });
await cleanup();

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 200 }, (): FauxResponseStep => respond));

/** Follows the script in the newest prompt. A lead's script has no answer: it answers with every tool result it got. */
function respond(context: TranscriptContext) {
  const start = context.messages.findLastIndex((message) => message.role === "user");
  const prompt = context.messages[start];
  const { rounds, answer } = JSON.parse(prompt === undefined ? "" : contentText(prompt.content)) as Script; // written by script()
  const since = context.messages.slice(start + 1);
  const round = rounds[since.filter((message) => message.role === "assistant").length];
  if (round !== undefined) {
    return fauxAssistantMessage(round.map((call) => fauxToolCall(call.tool, call.args)), { stopReason: "toolUse" });
  }
  const results = since.flatMap((message) => (message.role === "toolResult" ? [contentText(message.content)] : []));
  const prompts = context.messages.filter((message) => message.role === "user").length;
  const call = answer === undefined
    ? fauxToolCall("finish", { value: { text: results.join(" | ") } })
    : fauxToolCall("finish", { value: { answer: `${answer} (prompt ${prompts})` } });
  return fauxAssistantMessage([call], { stopReason: "toolUse" });
}

const opened = (agents: AgentDefinition[]): Promise<Host> =>
  openHost({
    database,
    workflows: [job],
    agents,
    models,
    defaultModel: { provider: "faux", modelId: faux.getModel().id },
    // One slot: the lead holds it, and its subagents need none.
    limits: { agents: 1 },
    onReport: (report) => {
      throw new Error(`Unexpected report ${report.kind}: ${String("error" in report ? report.error : "")}`);
    },
  });

// 1. A subagent must exist and say what it is good for.
for (const agents of [[lead], [lead, defineAgent({ name: "helper", tools: [work] })]]) {
  const problem = await opened(agents).then(
    () => "nothing",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  check(problem.includes('"helper"'), `the wrong subagents were answered with ${problem}`);
}
console.log("a subagent that is not defined, or has no description, refuses to start");

let host = await opened([lead, patient, helper]);
try {
  // 2. Three calls in one answer: two work at once, the third waits. Then one more call by name, and two too many.
  const piece = (id: string): string => script({ rounds: [[works(id)]], answer: `did ${id}` });
  const team = await start("team", "lead", [
    [asks("helper", piece("a")), asks("helper", piece("b")), asks("helper", piece("c"), "third")],
    [asks("helper", piece("d"), "third")],
    [asks("helper", piece("e")), asks("helper", piece("f"))],
  ]);
  const text = await answerOf(team);
  check(mostWorking === 2, `${mostWorking} subagents worked at once`);
  for (const id of ["a", "b", "c", "d", "e"]) check(count(`start ${id}`) === 1, `${id} did not run exactly once`);
  check(count("start f") === 0, "a call above the total ran");
  check(text.includes('"helper-1"') && text.includes('"helper-2"') && text.includes("did a (prompt 1)"), text);
  check(text.includes("did d (prompt 2)"), `the named subagent did not keep its conversation: ${text}`);
  check(text.includes("All 5 subagent calls"), `the sixth call was not refused: ${text}`);
  const subagents = await subagentsOf(team);
  check(subagents.length === 5, `the execution shows ${subagents.length} subagents`);
  check(subagents.every((op) => op.parent === "lead" && op.status === "completed"), JSON.stringify(subagents));
  const sessions = await sessionsOf(team);
  check(sessions.length === 5 && sessions.some((session) => session.session === "lead/third"), JSON.stringify(sessions));
  const offered = sessions.find((session) => session.session === "lead/third")?.tools ?? [];
  check(!offered.includes("remind") && !offered.includes("subagent"), `a subagent was offered ${offered.join(", ")}`);
  console.log("three subagents worked two at a time beside one agent slot; one was asked again; the sixth call was refused");

  // 3. A subagent that fails is an error result of its call only.
  const mixed = await answerOf(await start("mixed", "lead", [
    [
      asks("helper", script({ rounds: [[{ tool: "give_up", args: { reason: "no way in", attempted: "all", evidence: "none" } }]] })),
      asks("helper", piece("g")),
    ],
  ]));
  check(mixed.includes("failed: no way in") && mixed.includes("did g"), mixed);
  console.log("one subagent failed, the other answered, and the lead got both");

  // 4. Two subagents in a row take longer than the lead's limit, which stands still while it waits for them.
  await answerOf(await start("patient", "patient", [[asks("helper", piece("h")), asks("helper", piece("i"))]]));
  console.log("the lead's time limit did not count the time its subagents worked");

  // 5. A pause and a restart while subagents work: each goes on once, and the lead gets both answers.
  const two = (id: string): string => script({ rounds: [[works(`${id}1`)], [works(`${id}2`)]], answer: `did ${id}` });
  const paused = await start("paused", "lead", [[asks("helper", two("j")), asks("helper", two("k"))]]);
  await until("both subagents to work", () => count("start j1") === 1 && count("start k1") === 1);
  await host.runs.pause(paused);
  await delay(1_200);
  check(count("end j1") === 1 && count("start j2") === 0 && count("start k2") === 0, "a paused subagent went on");
  await host.close();
  host = await opened([lead, patient, helper]);
  await delay(300);
  check(count("start j2") === 0, "a paused subagent went on after the restart");
  await host.runs.resume(paused);
  const resumed = await answerOf(paused);
  check(resumed.includes("did j") && resumed.includes("did k"), resumed);
  for (const id of ["j1", "j2", "k1", "k2"]) check(count(`start ${id}`) === 1, `${id} did not run exactly once`);
  console.log("paused, restarted and resumed: every tool call of the subagents ran once");

  // 6. A cancel ends the subagents before the lead, and their transcripts stay.
  const cancelled = await start("cancelled", "lead", [[asks("helper", two("l")), asks("helper", two("m"))]]);
  await until("the subagents to work", () => count("start l1") === 1 && count("start m1") === 1);
  await host.runs.cancel(cancelled);
  await until("the cancel", async () => (await host.runs.get(cancelled))?.status === "cancelled");
  const ended = ((await host.runs.events(cancelled))?.events ?? []).flatMap((event) => (event.type === "op.ended" ? [event.key] : []));
  check(ended.length === 3 && ended[2] === "lead", `the steps ended in the order ${ended.join(", ")}`);
  check((await sessionsOf(cancelled)).length === 3, "a cancelled subagent's session is gone");
  await delay(700);
  check(count("start l2") === 0 && count("start m2") === 0, "a cancelled subagent went on");
  console.log("the cancel ended both subagents, then the lead; their sessions are kept");
} finally {
  await host.close();
}

async function start(key: string, agent: string, rounds: Call[][]): Promise<RunId> {
  return (await host.runs.start(job, key, { agent, prompt: script({ rounds }) })).id;
}

async function answerOf(id: RunId): Promise<string> {
  let run: RunInfo | undefined;
  await until(`run ${id} to end`, async () => {
    run = await host.runs.get(id);
    return run !== undefined && run.status !== "running" && run.status !== "waiting";
  });
  if (run?.status !== "completed") throw new Error(`Run ${id} is ${String(run?.status)}: ${run?.error ?? ""}`);
  return JSON.stringify(run.result).replaceAll("\\", "");
}

async function subagentsOf(id: RunId): Promise<ExecutionOperation[]> {
  return ((await host.runs.execution(id))?.runs[0]?.operations ?? []).filter((op) => op.kind === "subagent");
}

async function sessionsOf(id: RunId) {
  return (await host.runs.sessions(id))?.groups.flatMap((group) => group.sessions) ?? [];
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

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
