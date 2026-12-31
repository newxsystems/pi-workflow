// Example 29: settings. Models, limits and an interval live in the database and change while the host runs.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { int, obj, oneOf, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineSchedule,
  defineSetting,
  defineWorkflow,
  manageTools,
  openHost,
  serveHttp,
  ThinkingLevel,
  type Host,
  type HostReport,
} from "../src/index.ts";

const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-29.sqlite");

const writerModel = defineSetting({
  name: "writer.model", description: "The writer's model", schema: str(), default: "faux/small",
  agents: { schema: oneOf(["faux/small", "faux/big"]), waitMs: 3_600_000 },
});
const writerThinking = defineSetting({
  name: "writer.thinking", description: "How hard the writer thinks", schema: ThinkingLevel, default: "low",
});
const slots = defineSetting({ name: "agents", description: "The most agents at once", schema: int(), default: 1 });
const every = defineSetting({ name: "orders.every", description: "Milliseconds between polls", schema: int(), default: 1_000 });
const atOnce = defineSetting({ name: "orders.active", description: "The most orders at once", schema: int(), default: 1 });
const perPoll = (max: number) => defineSetting({
  name: "orders.per-poll", description: "The most orders one poll offers", schema: int({ minimum: 0, maximum: max }), default: 0,
});
let offered = perPoll(100);

const Text = obj({ text: str() });
const writer = defineAgent({ name: "writer", model: writerModel, thinking: writerThinking });
const write = defineWorkflow({
  name: "write", version: 1, input: obj({}),
  run: async (ctx) => (await ctx.agent("write", { agent: "writer", prompt: "Write.", schema: Text })).text,
});
const manager = defineAgent({
  name: "manager",
  tools: [manageTools.listSettings, manageTools.changeSetting, manageTools.undoSetting, manageTools.measureSetting, manageTools.measureWork],
});
const manage = defineWorkflow({
  name: "manage", version: 1, input: obj({}),
  run: async (ctx) => (await ctx.agent("manage", { agent: "manager", prompt: "Look after the settings.", schema: Text })).text,
});
const order = defineWorkflow({
  name: "order", version: 1, input: obj({}),
  run: async (ctx) => (await ctx.waitFor("done")).kind,
});
let next = 0;
const orders = defineSchedule({
  name: "orders", everyMs: every, maxActive: atOnce,
  poll: () => Array.from({ length: offered.get() }, () => ({ workflow: order, key: `order-${++next}`, input: {} })),
});

const models = createModels();
const faux = fauxProvider({ models: [{ id: "small", reasoning: true }, { id: "big", reasoning: true }] });
models.setProvider(faux.provider);
let working = 0;
let mostWorking = 0;
const writing = Array.from({ length: 100 }, () => async () => {
  mostWorking = Math.max(mostWorking, ++working);
  await delay(300);
  working--;
  return fauxAssistantMessage([fauxToolCall("finish", { value: { text: "written" } })], { stopReason: "toolUse" });
});
faux.setResponses(writing);

console.log("Example 29: settings");
await mkdir(dataDir, { recursive: true });
await cleanup();
let late = 0;
const realNow = Date.now;
Date.now = () => realNow() + late; // the host reads this clock, so an hour passes at once
const reports: string[] = [];
let runs = 0;
refuses("a setting before the host is open", () => slots.get());
let host = await open();
try {
  // 1. A model and a thinking level count from the next agent step.
  equal("the first writer", await written(), "faux/small low");
  await set("writer.model", "faux/big");
  await set("writer.thinking", "high");
  equal("the next writer", await written(), "faux/big high");
  console.log("the next agent step used the new model and thinking level");

  // 2. The agent slots follow the setting.
  await Promise.all([written(), written()]);
  equal("agents at once before", mostWorking, 1);
  await set("agents", 2);
  await Promise.all([written(), written()]);
  equal("agents at once after", mostWorking, 2);
  console.log("two agents worked at once after the limit was raised");

  // 3. A poll reads a setting itself, and the schedule's own limit is one.
  await set("orders.per-poll", 5);
  await until("one order", async () => await active() === 1);
  await delay(1_200);
  equal("orders at once", await active(), 1);
  await set("orders.active", 3);
  await until("three orders", async () => await active() === 3);
  await set("orders.per-poll", 0);
  console.log("the schedule started more runs after its limit was raised");

  // 4. What does not fit is refused, and changes nothing.
  for (const [name, value] of [
    ["writer.model", "faux/unknown"], ["writer.thinking", "a lot"], ["agents", 0], ["agents", "2"], ["orders.every", 10], ["orders.active", 5_000],
  ] as const) {
    const answer = await host.settings.set(name, value);
    if (answer.result !== "refused") throw new Error(`${name} took ${String(value)}`);
    console.log(`refused: ${answer.message}`);
  }
  equal("an unknown name", (await host.settings.set("nothing", 1)).result, "not_found");

  // 5. Changes survive a restart; one that no longer fits the code is reported, and the default counts.
  await set("orders.per-poll", 50);
  await set("orders.active", 1);
  await host.close();
  refuses("a setting after the host closed", () => slots.get());
  offered = perPoll(10);
  host = await open();
  equal("the slots after a restart", slots.get(), 2);
  equal("a value that fits no more", offered.get(), 0);
  equal("the reports", reports.length, 1);
  console.log(`after a restart: ${reports[0]}`);

  // 6. The same over HTTP, and back to the default.
  const http = await serveHttp(host, { port: 0, token: "example-token" });
  try {
    const call = async (path: string, body?: JsonValue) => fetch(`${http.url}/settings${path}`, {
      headers: { authorization: "Bearer example-token" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    equal("a change over HTTP", (await call("/agents/set", { value: 4, by: "ada" })).status, 200);
    equal("a bad one", (await call("/agents/set", { value: -1 })).status, 422);
    const { settings } = await (await call("")).json() as { settings: { name: string; value: JsonValue; changed: { by: string } | null }[] }; // our API
    const row = settings.find(({ name }) => name === "agents");
    equal("the list", [row?.value, row?.changed?.by], [4, "ada"]);
    equal("a reset", (await call("/agents/reset", {})).status, 200);
    equal("the default", slots.get(), 1);
  } finally {
    await http.close();
  }
  console.log("listed, changed and reset over HTTP");

  // 7. An agent changes only what its rule allows, gives a reason, waits after a change, and can take its own back.
  await host.settings.reset("writer.model");
  const change = (current: string, value: string, name = "writer.model") =>
    ({ tool: "change_setting", args: { name, current: JSON.stringify(current), value: JSON.stringify(value), reason: "The small one is too slow" } });
  let answers = await managed([change("faux/small", "faux/big"), change("low", "high", "writer.thinking")]);
  expect(answers[0], "changed a short time ago");
  expect(answers[1], "only people may change it");
  late = 3_600_000;
  await host.settings.lock("writer.model", { by: "owner" });
  expect((await managed([change("faux/small", "faux/big")]))[0], "a person locked it");
  await host.settings.unlock("writer.model");
  answers = await managed([
    change("faux/big", "faux/small"), change("faux/small", "faux/huge"), change("faux/small", "faux/big"), change("faux/big", "faux/small"),
  ]);
  expect(answers[0], "not the one you gave as current");
  expect(answers[1], "an agent may not set this value");
  expect(answers[2], '"value":"faux/big"');
  expect(answers[3], "changed a short time ago");
  equal("the writer after the agent's change", await written(), "faux/big high");
  await until("the index", async () => (await host.search.summary()).pending === 0);

  // 8. The change is measured by the work before and after it, then taken back.
  answers = await managed([
    { tool: "measure_setting", args: { name: "writer.model" } },
    { tool: "measure_work", args: { hours: 1 } },
    { tool: "undo_setting", args: { name: "writer.model", reason: "It did not help" } },
    { tool: "undo_setting", args: { name: "writer.model", reason: "Once more" } },
  ]);
  expect(answers[0], '"agent":"writer","model":"faux/big","thinking":"high","sessions":1');
  expect(answers[1], '"workflow":"write"');
  expect(answers[2], '"value":"faux/small"');
  expect(answers[3], "an undo already");
  const [undo, made] = await host.settings.changes("writer.model") ?? [];
  equal("the history", [undo?.kind, undo?.agent, made?.to, made?.reason], ["undo", true, "faux/big", "The small one is too slow"]);
  console.log(`the agent's change, by ${made?.by}, was measured and undone`);
} finally {
  Date.now = realNow;
  await host.close();
}

// 9. A setting that is used but not listed would have no value, so the host does not open.
await openHost({ database, workflows: [write, order], agents: [writer], models, defaultModel: writerModel, limits: { agents: 1 } })
  .then(() => { throw new Error("The host opened"); }, (error: Error) => console.log(`not opened: ${error.message}`));

function open(): Promise<Host> {
  return openHost({
    database, workflows: [write, order, manage], agents: [writer, manager], schedules: [orders], models,
    settings: [writerModel, writerThinking, slots, every, atOnce, offered],
    defaultModel: writerModel,
    limits: { agents: slots },
    onReport: (report: HostReport) => {
      if (report.kind !== "settings_error") throw new Error(`Unexpected report ${report.kind}`);
      reports.push(String(report.error));
    },
  });
}

/** Lets the manager make these tool calls, one after the other, and gives the results it read. */
async function managed(calls: { tool: string; args: Record<string, JsonValue> }[]): Promise<string[]> {
  const steps = calls.map(({ tool, args }) => fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" }));
  faux.setResponses([...steps, fauxAssistantMessage([fauxToolCall("finish", { value: { text: "done" } })], { stopReason: "toolUse" })]);
  const { id } = await host.runs.start(manage, `manage-${++runs}`, {});
  await until(`run ${id}`, async () => (await host.runs.get(id))?.status === "completed");
  const session = (await host.runs.sessions(id))?.groups[0]?.sessions[0];
  if (session === undefined) throw new Error("The manager has no session");
  const messages = await host.runs.messages(session.conversationId) ?? [];
  faux.setResponses(writing);
  return messages.flatMap((message) => message.role === "toolResult" ? [contentText(message.content)] : []);
}

function expect(text: string | undefined, part: string): void {
  if (text?.includes(part) !== true) throw new Error(`Expected "${part}" in: ${text}`);
}

/** Runs the writer once, and says which model and thinking level its session had. */
async function written(): Promise<string> {
  const { id } = await host.runs.start(write, `write-${++runs}`, {});
  await until(`run ${id}`, async () => (await host.runs.get(id))?.status === "completed");
  const session = (await host.runs.sessions(id))?.groups[0]?.sessions[0];
  return `${session?.model?.provider}/${session?.model?.modelId} ${session?.thinking}`;
}

async function active(): Promise<number> {
  return (await host.runs.list({ workflow: "order", status: "waiting" })).runs.length;
}

async function set(name: string, value: JsonValue): Promise<void> {
  equal(`setting ${name}`, (await host.settings.set(name, value, { by: "example" })).result, "changed");
}

function refuses(what: string, act: () => unknown): void {
  try {
    act();
  } catch {
    return;
  }
  throw new Error(`${what} was not refused`);
}

async function until(what: string, ready: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

function equal(what: string, actual: unknown, wanted: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) throw new Error(`${what}: ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`);
}

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
