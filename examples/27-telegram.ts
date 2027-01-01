// Example 27: a Telegram bot. A mention starts a session, a reply goes on with it, and a run can write by itself.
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
const GROUP = -100;
const SECRET = "example-telegram-secret";
const TOKEN = "42:example-bot-token";
const Text = obj({ text: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-27.sqlite");

// Telegram, as far as this example needs it: it knows the bot's name, keeps what is sent, and once asks to slow down.
type Sent = { id: number; chat: number; text: string; replyTo: number | undefined };
const sent: Sent[] = [];
const seen: number[] = [];
let messageIds = 1_000;
let limited = false;
const fakeTelegram = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += String(chunk)));
  request.on("end", () => {
    const answer = (status: number, value: JsonValue): void => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    };
    if (request.url === `/bot${TOKEN}/getMe`) return answer(200, { ok: true, result: { id: 42, username: "Pi_Example_Bot" } });
    if (request.url === `/bot${TOKEN}/setMessageReaction`) {
      seen.push((JSON.parse(body) as { message_id: number }).message_id); // our own request
      return answer(200, { ok: true, result: true });
    }
    if (request.url !== `/bot${TOKEN}/sendMessage`) return answer(404, { ok: false, description: "Not Found" });
    if (!limited) {
      limited = true;
      return answer(429, { ok: false, description: "Too Many Requests", parameters: { retry_after: 1 } });
    }
    const params = JSON.parse(body) as { chat_id: number; text: string; reply_parameters?: { message_id: number } }; // our own request
    const message = { id: ++messageIds, chat: params.chat_id, text: params.text, replyTo: params.reply_parameters?.message_id };
    sent.push(message);
    answer(200, { ok: true, result: { message_id: message.id, chat: { id: message.chat } } });
  });
});
await new Promise<void>((resolve) => fakeTelegram.listen(0, "127.0.0.1", resolve));

/** The person who writes "slowly" has time to write more before this tool ends. */
let letGo = false;
let slowCalls = 0;
const slow = defineTool({
  name: "slow",
  description: "Take a moment.",
  parameters: obj({}),
  async execute(_args, _api, context) {
    slowCalls++;
    await until("the slow tool to be let go", () => letGo || context.abortSignal?.aborted === true);
    return { output: [{ type: "text", text: "done" }] };
  },
});

const chat = defineWorkflow({
  name: "chat",
  version: 1,
  input: TelegramMessage,
  async run(ctx, message) {
    const answer = await ctx.agent("answer", {
      agent: message.agent ?? "operator",
      session: "chat",
      prompt: message.text,
      schema: Text,
      ...(message.session === undefined ? {} : { continues: message.session }),
    });
    await ctx.send("reply", { via: bot, text: answer.text, session: "chat" });
    return answer.text;
  },
});

const bot: Telegram = telegram({
  path: "/hooks/telegram",
  token: () => TOKEN,
  secret: () => SECRET,
  allow: [OWNER],
  home: OWNER,
  onMention: chat,
  api: `http://127.0.0.1:${(fakeTelegram.address() as AddressInfo).port}`, // a TCP server has an address and a port
});

/** A job that nobody asked for in Telegram: workflow code sends a notice, its agent a message of its own. */
const job = defineWorkflow({
  name: "job",
  version: 1,
  input: obj({ notice: str() }),
  async run(ctx, input) {
    await ctx.send("notice", { via: bot, text: input.notice });
    return ctx.agent("report", { agent: "reporter", prompt: "report", schema: Text });
  },
});

// The scripted model answers with all that was written to it, without quotes and details: what the session knows.
const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 100 }, (): FauxResponseStep => (context: TranscriptContext) => {
  const lines = context.messages.flatMap((message) =>
    message.role === "user"
      ? wordsOf(contentText(message.content))
      : []);
  const last = context.messages.at(-1);
  const first = last?.role === "user" ? lines.at(-1) : undefined;
  const call = first === "slowly"
    ? fauxToolCall("slow", {})
    : first === "report"
      ? fauxToolCall("send_message", { text: "I found something." })
      : fauxToolCall("finish", { value: { text: lines.join(" | ") } });
  return fauxAssistantMessage([call], { stopReason: "toolUse" });
}));

console.log("Example 27: Telegram");
await mkdir(dataDir, { recursive: true });
await cleanup();
let { host, http } = await open();
let updates = 0;
try {
  // 1. A mention starts a session, and the answer replies to it. Nothing else does anything.
  equal("a wrong secret", (await write({ text: "@pi_example_bot hello", secret: "wrong" })).status, 401);
  equal("a stranger", (await write({ from: 8, text: "@pi_example_bot hello" })).status, 204);
  equal("a plain message", (await write({ text: "hello all" })).status, 204);
  const hello = await write({ text: "@pi_example_bot hello" });
  const first = await answerTo(hello.message);
  equal("the first answer", first.text, "@pi_example_bot hello");
  equal("all runs", (await host.runs.list()).runs.length, 1);
  equal("messages shown as seen", seen, [hello.message]);
  const tags = (await host.runs.execution(hello.run))?.runs[0]?.tags;
  equal("who asked", tags?.["asked-by"], `telegram:${OWNER}`);
  console.log("a mention of the owner was answered, also past a rate limit; a stranger and a plain message did nothing");

  // 2. A reply goes on with the session. A second one, written while its agent works, joins it.
  const slowly = await write({ text: "slowly", to: first.id });
  equal("a reply at rest", slowly.result, "started");
  await until("the slow tool", () => slowCalls === 1);
  const also = await write({ text: "and this", to: first.id });
  equal("a reply at work", [also.result, also.run], ["joined", slowly.run]);
  await until("the sign for both replies", () => [slowly, also].every((one) => seen.includes(one.message)));
  const again = await write({ text: "and this", to: first.id, message: also.message });
  equal("a repeated delivery", again.result, "known");
  letGo = true;
  const second = await answerTo(slowly.message);
  equal("the second answer", second.text, "@pi_example_bot hello | slowly | and this");
  await ended(slowly.run);
  console.log("a reply went on with the session; one more joined it at work, and its second delivery changed nothing");

  // 3. After a restart, two replies at the same moment, to an old message, are still one conversation.
  await close();
  ({ host, http } = await open());
  letGo = false;
  const both = await Promise.all([write({ text: "slowly", to: first.id }), write({ text: "slowly", to: first.id })]);
  equal("replies together", new Set(both.map((one) => one.run)).size, 1);
  equal("one run started", both.filter((one) => one.result === "started").length, 1);
  letGo = true;
  await ended(both[0].run);
  equal("the answer to both", sent.at(-1)?.text, "@pi_example_bot hello | slowly | and this | slowly | slowly");
  console.log("two replies at once, after a restart and to an old message, became one run at the end of the conversation");

  // 4. A job writes to the owner by itself. A reply to its agent goes to that agent; one to a notice starts fresh.
  const notice = `The job ended.\n${"x".repeat(5_000)}`;
  const { id } = await host.runs.start(job, "job", { notice });
  await ended(id);
  const [part1, part2, found] = sent.slice(-3);
  if (part1 === undefined || part2 === undefined || found === undefined) throw new Error("The job sent too little");
  equal("where the job wrote", [part1.chat, part2.chat, found.chat], [OWNER, OWNER, OWNER]);
  equal("the notice", `${part1.text}\n${part2.text}`.replaceAll("\n", ""), notice.replaceAll("\n", ""));
  const more = await write({ chat: OWNER, text: "what is it?", to: found.id });
  equal("the reporter's answer", (await answerTo(more.message)).text, "report | what is it?");
  const why = await write({ chat: OWNER, text: "why?", to: part2.id });
  equal("the answer about the notice", (await answerTo(why.message)).text, "why?");
  const prompt = (await firstPrompt(why.run)) ?? "";
  if (!/^<telegram_message conversation="new" from="Ada" [^>]*>\n<replies_to from="you" [^>]*>\nx/.test(prompt)) throw new Error(`The notice is not quoted: ${prompt.slice(0, 80)}`);
  console.log("a job wrote by itself, its long text in two parts; replies found its agent, or started fresh from the notice");

  // 5. A reply that joined a run is not lost when that run is cancelled before its agent read it.
  letGo = false;
  const calls = slowCalls;
  const doomed = await write({ text: "slowly", to: first.id });
  await until("the slow tool", () => slowCalls === calls + 1);
  equal("a reply at work", (await write({ text: "read me later", to: first.id })).result, "joined");
  await host.runs.cancel(doomed.run);
  letGo = true;
  const next = await write({ text: "hello again", to: first.id });
  equal("a reply after the cancel", next.result, "started");
  equal("the end of the answer", (await answerTo(next.message)).text.split(" | ").slice(-3), ["slowly", "read me later", "hello again"]);
  await ended(next.run);
  console.log("a reply that a cancelled run had not read went along with the next one");
} finally {
  await close();
  fakeTelegram.close();
}

/** What people wrote in the messages of a prompt; a prompt that is no Telegram message counts as it is. */
function wordsOf(prompt: string): string[] {
  if (!prompt.includes("<telegram_message")) return [prompt];
  return [...prompt.matchAll(/<text>\n([^]*?)\n<\/text>/g)].map(([, words = ""]) => words);
}

async function open(): Promise<{ host: Host; http: HttpServer }> {
  const host = await openHost({
    database,
    workflows: [chat, job],
    agents: [
      defineAgent({ name: "operator", tools: [slow, bot.sendMessage] }),
      defineAgent({ name: "reporter", tools: [bot.sendMessage] }),
    ],
    models,
    defaultModel: { provider: "faux", modelId: faux.getModel().id },
    limits: { agents: 2 },
    onReport: (report) => {
      throw new Error(`Unexpected report ${report.kind}: ${String("error" in report ? report.error : "")}`);
    },
  });
  return { host, http: await serveHttp(host, { port: 0, token: "example-token", webhooks: [bot.webhook] }) };
}

async function close(): Promise<void> {
  await http.close();
  await host.close();
}

/** One message in Telegram, delivered to the webhook. */
async function write(options: { text: string; from?: number; chat?: number; to?: number; message?: number; secret?: string }) {
  const message = options.message ?? ++messageIds;
  const replied = sent.find((one) => one.id === options.to);
  const response = await fetch(`${http.url}/hooks/telegram`, {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": options.secret ?? SECRET },
    body: JSON.stringify({
      update_id: ++updates,
      message: {
        message_id: message,
        date: 1_798_000_000 + message,
        from: { id: options.from ?? OWNER, first_name: "Ada" },
        chat: { id: options.chat ?? GROUP },
        text: options.text,
        ...(options.text.startsWith("@") ? { entities: [{ type: "mention", offset: 0, length: options.text.indexOf(" ") }] } : {}),
        ...(replied === undefined ? {} : { reply_to_message: { message_id: replied.id, from: { id: 42 }, text: replied.text } }),
      },
    }),
  });
  const body = response.status === 202 ? await response.json() as { id: RunId; result?: string } : undefined; // the host's answer
  return { status: response.status, message, run: body?.id ?? (0 as RunId), result: body?.result }; // 0 is no run
}

async function answerTo(message: number): Promise<Sent> {
  let found: Sent | undefined;
  await until(`an answer to message ${message}`, () => {
    found = sent.find((one) => one.replyTo === message);
    return found !== undefined;
  });
  if (found === undefined) throw new Error("unreachable");
  return found;
}

async function firstPrompt(id: RunId): Promise<string | undefined> {
  const session = (await host.runs.sessions(id))?.groups[0]?.sessions[0];
  const messages = session === undefined ? [] : await host.runs.messages(session.conversationId) ?? [];
  const first = messages.find((message) => message.role === "user");
  return first?.role === "user" ? contentText(first.content) : undefined;
}

async function ended(id: RunId): Promise<void> {
  await until(`run ${id} to complete`, async () => {
    const run = await host.runs.get(id);
    if (run?.status === "failed" || run?.status === "cancelled") throw new Error(`Run ${id} ${run.status}: ${run.error ?? ""}`);
    return run?.status === "completed";
  });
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
