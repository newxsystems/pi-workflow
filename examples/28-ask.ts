// Example 28: asking a person. Agents and workflows wait for an answer in Telegram, without a slot and without losing time.
import { mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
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
  serveHttp,
  telegram,
  TelegramMessage,
  type Host,
  type HttpServer,
  type RunId,
  type Telegram,
} from "../src/index.ts";

const OWNER = 7;
const SECRET = "example-telegram-secret";
const TOKEN = "42:example-bot-token";
const TIME_LIMIT_MS = 1_500;
const SLOW_QUESTION = "Which one?";
const Text = obj({ text: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-28.sqlite");

// Telegram, as far as this example needs it: it keeps what is sent, with the buttons that are still there.
type Sent = { id: number; text: string; buttons: string[] };
const sent: Sent[] = [];
const toasts: string[] = [];
let ids = 1_000;
let slowPosts = 0;
const fakeTelegram = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += String(chunk)));
  request.on("end", async () => {
    const params = JSON.parse(body) as { // our own request
      text?: string;
      message_id?: number;
      reply_markup?: { inline_keyboard: { text: string }[][] };
    };
    const method = request.url?.split("/").at(-1);
    let result: JsonValue = true;
    if (method === "sendMessage" && params.text === SLOW_QUESTION) {
      slowPosts++;
      await delay(400);
    }
    if (method === "sendMessage") {
      const buttons = (params.reply_markup?.inline_keyboard ?? []).flat().map((button) => button.text);
      sent.push({ id: ++ids, text: params.text ?? "", buttons });
      result = { message_id: ids, chat: { id: OWNER } };
    }
    if (method === "answerCallbackQuery") toasts.push(params.text ?? "");
    if (method === "editMessageReplyMarkup") sent.find((message) => message.id === params.message_id)?.buttons.splice(0);
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result }));
  });
});
await new Promise<void>((resolve) => fakeTelegram.listen(0, "127.0.0.1", resolve));

const chat = defineWorkflow({ name: "chat", version: 1, input: TelegramMessage, run: async (_ctx, message) => message.text });

const bot: Telegram = telegram({
  path: "/hooks/telegram",
  token: () => TOKEN,
  secret: () => SECRET,
  allow: [OWNER],
  home: OWNER,
  onMention: chat,
  api: `http://127.0.0.1:${(fakeTelegram.address() as AddressInfo).port}`, // a TCP server has an address and a port
});

/** A tool that still works while a question is open. */
const measure = defineTool({
  name: "measure",
  description: "Measure something. Takes a moment.",
  parameters: obj({}),
  async execute(_args, _api, context) {
    await delay(800, undefined, { signal: context.abortSignal });
    return { output: [{ type: "text", text: "measured" }] };
  },
});

/** One agent step; its agent asks or not, as the prompt says. */
const work = defineWorkflow({
  name: "work",
  version: 1,
  input: obj({ prompt: str() }),
  async run(ctx, input) {
    // A step that is paused beside a working tool looks once a second whether it rests, and that second is its own time.
    const timeoutMs = input.prompt === "ask beside work" ? 10_000 : TIME_LIMIT_MS;
    return (await ctx.agent("work", { agent: "operator", prompt: input.prompt, schema: Text, timeoutMs })).text;
  },
});

/** Workflow code asks; here as a child of the run below. */
const approval = defineWorkflow({
  name: "approval",
  version: 1,
  input: obj({ what: str() }),
  async run(ctx, input) {
    const answer = await ctx.ask("publish", { via: bot, question: `Publish ${input.what}?`, choices: ["yes", "no"] });
    return answer.kind === "value" ? answer.value : null;
  },
});
const release = defineWorkflow({
  name: "release",
  version: 1,
  input: obj({ what: str() }),
  run: (ctx, input) => ctx.child("approval", approval, input),
});
const hurry = defineWorkflow({
  name: "hurry",
  version: 1,
  input: obj({}),
  run: async (ctx) => (await ctx.ask("now", { via: bot, question: "Now?", choices: ["yes"], timeoutMs: 200 })).kind,
});

// The scripted agents: what each prompt makes them do, by the results they have so far.
type Calls = ReturnType<typeof fauxToolCall>[];
const finish = (text: string): Calls => [fauxToolCall("finish", { value: { text } })];
const begin: Calls = [fauxToolCall("send_message", { text: "I begin." })];
const scripts: Record<string, (results: string[], lastWords: string) => Calls> = {
  "ask nobody": () => finish("done"),
  "ask once": ([sentFirst, answer]) => {
    if (sentFirst === undefined) return begin;
    return answer === undefined ? [fauxToolCall("ask", { question: "Where to?", choices: ["test", "live"] })] : finish(answer);
  },
  "ask twice": (results) => results.length === 0
    ? [fauxToolCall("ask", { question: "First?" }), fauxToolCall("ask", { question: "Second?" })]
    : finish(results.join(" / ")),
  "ask slowly": ([sentFirst, answer], lastWords) => {
    if (sentFirst === undefined) return begin;
    return answer === undefined ? [fauxToolCall("ask", { question: SLOW_QUESTION })] : finish(`${answer} / ${lastWords}`);
  },
  "ask beside work": (results) => results.length === 0
    ? [fauxToolCall("ask", { question: "Meanwhile?" }), fauxToolCall("measure", {})]
    : finish(results.join(" / ")),
  "ask through a scout": ([answer]) =>
    answer === undefined ? [fauxToolCall("subagent", { agent: "scout", task: "scout" })] : finish(answer),
  "scout": ([answer]) => answer === undefined
    ? [fauxToolCall("ask", { question: "Which way?", choices: ["left", "right"] })]
    : [fauxToolCall("finish", { value: { answer } })],
};
const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 100 }, (): FauxResponseStep => (context: TranscriptContext) => {
  const words = context.messages.flatMap((message) => (message.role === "user" ? [contentText(message.content)] : []));
  const results = context.messages.flatMap((message) => (message.role === "toolResult" ? [contentText(message.content)] : []));
  const script = scripts[words[0] ?? ""];
  if (script === undefined) throw new Error(`No script for "${words[0] ?? ""}"`);
  return fauxAssistantMessage(script(results, words.at(-1) ?? ""), { stopReason: "toolUse" });
}));

console.log("Example 28: asking a person");
await mkdir(dataDir, { recursive: true });
await cleanup();
let { host, http } = await open();
let presses = 0;
const seen = new Map<string, number>();
let started = 0;
try {
  // 1. While one agent waits longer than its time limit, another works in the only slot. A press answers, once.
  const first = await start("ask once");
  const question = await asked("Where to?");
  equal("the other agent", await resultOf(await start("ask nobody")), "done");
  await delay(TIME_LIMIT_MS + 300);
  equal("a stranger's press", (await press(question.id, 1, 8)).status, 204);
  equal("the press", (await press(question.id, 1)).result, "answered");
  equal("the first result", await resultOf(first), "The answer: live");
  equal("a second press", (await press(question.id, 0)).result, "closed");
  await until("the toasts", () => toasts.length === 2);
  equal("the toasts", toasts, ["Answered.", "This question is closed."]);
  equal("the buttons", question.buttons, []);
  console.log("an agent waited past its time limit while another used the only slot; one press answered it, the next did nothing");

  // 2. Two questions at once, answered in the person's own words, with a restart between the answers.
  const twice = await start("ask twice");
  const [one, two] = [await asked("First?"), await asked("Second?")];
  equal("the second answer", (await write(two.id, "in own words")).result, "answered");
  await http.close();
  await host.close();
  ({ host, http } = await open());
  equal("the first answer", (await write(one.id, "yes")).result, "answered");
  equal("both answers", await resultOf(twice), "The answer: yes / The answer: in own words");
  console.log("two questions of one agent were answered in the person's own words, one after a restart");

  // 3. A reply to another message of the agent takes the place of the answer.
  const other = await start("ask once");
  const again = await asked("Where to?");
  equal("a reply beside the question", (await write(newest("I begin."), "stop it")).result, "joined");
  const said = await resultOf(other);
  if (!String(said).includes("did not answer this question") || !String(said).includes("<text>\nstop it\n</text>")) throw new Error(`The agent got ${String(said)}`);
  equal("a press after it", (await press(again.id, 0)).result, "closed");
  console.log("a reply to another message of the agent ended its question, and the agent read it");

  // A reply that comes while a question is being sent does not wait behind it: the question does not open.
  const slowly = await start("ask slowly");
  await until("the slow question", () => slowPosts === 1);
  equal("a reply before the question opened", (await write(newest("I begin."), "take the first")).result, "joined");
  const both = String(await resultOf(slowly));
  if (!both.startsWith("The person has just written another message") || !both.includes("<text>\ntake the first\n</text>")) throw new Error(`The agent got ${both}`);
  equal("an answer to it", (await press(newest(SLOW_QUESTION), 0)).result, "closed");
  console.log("a question did not open while a reply was waiting to be read");

  // What took the place of an answer is kept when the run is cancelled before the agent read it.
  const dropped = await start("ask once");
  await asked("Where to?");
  await host.runs.pause(dropped);
  equal("a reply during the pause", (await write(newest("I begin."), "use the old one")).result, "joined");
  await host.runs.cancel(dropped);
  await until("the cancel", async () => (await host.runs.get(dropped))?.status === "cancelled");
  const next = await write(newest("I begin."), "and be quick");
  equal("a reply after the cancel", next.result, "started");
  const unread = String(await resultOf(next.id as RunId)); // the host's own run ID
  equal("both replies", [...unread.matchAll(/<text>\n(.*)\n<\/text>/g)].map(([, words]) => words), ["use the old one", "and be quick"]);
  console.log("a reply that a cancelled agent had not read went along with the next one");

  // 4. An answer during a pause counts, and the agent goes on after the resume.
  const held = await start("ask once");
  const paused = await asked("Where to?");
  await host.runs.pause(held);
  equal("the press during the pause", (await press(paused.id, 0)).result, "answered");
  await delay(300);
  equal("the paused run", (await host.runs.get(held))?.status, "waiting");
  await host.runs.resume(held);
  equal("the result after the resume", await resultOf(held), "The answer: test");
  console.log("an answer during a pause was kept for the resume");

  // A pause that ends while another tool still works beside the question changes nothing; the slot is free after that tool.
  const beside = await start("ask beside work");
  const meanwhile = await asked("Meanwhile?");
  await host.runs.pause(beside);
  await delay(100);
  await host.runs.resume(beside);
  equal("the other agent", await resultOf(await start("ask nobody")), "done");
  equal("the press beside the tool", (await press(meanwhile.id, 0)).result, "closed"); // it has no buttons
  equal("the answer beside the tool", (await write(meanwhile.id, "all good")).result, "answered");
  equal("the result beside the tool", await resultOf(beside), "The answer: all good / measured");
  console.log("a tool finished beside an open question, through a pause, and then the slot was free");

  // A subagent asks: its parent gives the only slot back too, and both go on after the answer.
  const through = await start("ask through a scout");
  const way = await asked("Which way?");
  equal("the other agent", await resultOf(await start("ask nobody")), "done");
  await delay(TIME_LIMIT_MS + 300);
  equal("the press for the subagent", (await press(way.id, 0)).result, "answered");
  const brought = String(await resultOf(through));
  if (!brought.endsWith("The answer: left")) throw new Error(`The parent got ${brought}`);
  console.log("a subagent asked: its parent gave its slot back as well, and both went on after the answer");

  // 5. Workflow code asks too, also in a child run, and may stop waiting.
  const { id: releaseId } = await host.runs.start(release, "release", { what: "version 3" });
  const publish = await asked("Publish version 3?");
  equal("the workflow's answer", (await write(publish.id, " Yes ")).result, "answered");
  equal("the release", await resultOf(releaseId), { text: "Yes", choice: "yes", by: `telegram:${OWNER}` });
  const { id: hurryId } = await host.runs.start(hurry, "hurry", {});
  const now = await asked("Now?");
  equal("nobody answered", await resultOf(hurryId), "expired");
  equal("a late press", (await press(now.id, 0)).result, "closed");
  console.log("a child run got its answer, and a workflow that nobody answered went on after its time");
} finally {
  await http.close();
  await host.close();
  fakeTelegram.close();
}

async function open(): Promise<{ host: Host; http: HttpServer }> {
  const host = await openHost({
    database,
    workflows: [chat, work, approval, release, hurry],
    agents: [
      defineAgent({ name: "operator", tools: [bot.sendMessage, bot.ask, measure], subagents: { agents: ["scout"], atOnce: 1, total: 1 } }),
      defineAgent({ name: "scout", description: "Finds the way.", tools: [bot.ask] }),
    ],
    models,
    defaultModel: { provider: "faux", modelId: faux.getModel().id },
    limits: { agents: 1 },
    onReport: (report) => {
      throw new Error(`Unexpected report ${report.kind}: ${String("error" in report ? report.error : "")}`);
    },
  });
  return { host, http: await serveHttp(host, { port: 0, token: "example-token", webhooks: [bot.webhook] }) };
}

async function start(prompt: string): Promise<RunId> {
  return (await host.runs.start(work, `work-${++started}`, { prompt })).id;
}

/** The newest message with this text, once it is sent and its question can be answered. */
async function asked(text: string): Promise<Sent> {
  const before = seen.get(text) ?? 0;
  await until(`the question "${text}"`, () => sent.filter((message) => message.text === text).length > before);
  seen.set(text, before + 1);
  await delay(150);
  const found = sent.filter((message) => message.text === text).at(-1);
  if (found === undefined) throw new Error("unreachable");
  return found;
}

/** The ID of the newest message with this text. */
function newest(text: string): number {
  return sent.filter((message) => message.text === text).at(-1)?.id ?? 0;
}

async function press(message: number, choice: number, from = OWNER) {
  return post({
    callback_query: { id: String(++presses), from: { id: from }, message: { message_id: message, chat: { id: OWNER } }, data: String(choice) },
  });
}

async function write(to: number, text: string) {
  const replied = sent.find((message) => message.id === to);
  return post({
    message: {
      message_id: ++ids,
      from: { id: OWNER, first_name: "Ada" },
      chat: { id: OWNER },
      text,
      reply_to_message: { message_id: to, from: { id: 42 }, text: replied?.text ?? "" },
    },
  });
}

async function post(update: JsonValue): Promise<{ status: number; result: string | undefined; id: number | undefined }> {
  const response = await fetch(`${http.url}/hooks/telegram`, {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": SECRET },
    body: JSON.stringify(update),
  });
  const body = response.status === 202 ? await response.json() as { result?: string; id?: number } : undefined; // the host's answer
  return { status: response.status, result: body?.result, id: body?.id };
}

async function resultOf(id: RunId): Promise<JsonValue | undefined> {
  let result: JsonValue | undefined;
  await until(`run ${id} to complete`, async () => {
    const run = await host.runs.get(id);
    if (run?.status === "failed" || run?.status === "cancelled") throw new Error(`Run ${id} ${run.status}: ${run.error ?? ""}`);
    result = run?.result;
    return run?.status === "completed";
  });
  return result;
}

async function until(what: string, ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

function equal(what: string, actual: unknown, wanted: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${what}: ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`);
  }
}

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
