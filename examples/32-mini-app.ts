// Example 32: an agent sends a page it wrote. A person opens it in Telegram, it reads live figures, and its data is the next message.
import { createHmac } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { obj, opt, str } from "@earendil-works/pi-schema";
import {
  defineAgent, defineWorkflow, manageTools, MiniApp, openHost, serveHttp, telegram, TelegramMessage, type EnvironmentDefinition, type Telegram,
} from "../src/index.ts";

const [HOME, ADA, EVE] = [-7, 7, 8];
const TOKEN = "42:example-bot-token";
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-32.sqlite");
const folder = join(dataDir, "example-32");

// Telegram, as far as this example needs it. It learns of the mini app only after the first message.
type Sent = { text: string; url: string | undefined; replyTo: number | undefined };
const sent: Sent[] = [];
let mainApp = false;
const fakeTelegram = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  const call = JSON.parse(body === "" ? "{}" : body) as { // our own request
    text?: string; reply_markup?: { inline_keyboard: { url?: string }[][] }; reply_parameters?: { message_id: number };
  };
  let result: JsonValue = true;
  if (request.url?.endsWith("/getMe")) result = { id: 42, username: "example_bot", has_main_web_app: mainApp };
  if (request.url?.endsWith("/sendMessage")) {
    sent.push({ text: call.text ?? "", url: call.reply_markup?.inline_keyboard[0]?.[0]?.url, replyTo: call.reply_parameters?.message_id });
    result = { message_id: 100 + sent.length, chat: { id: HOME } };
  }
  response.end(JSON.stringify({ ok: true, result }));
});
await new Promise<void>((resolve) => fakeTelegram.listen(0, "127.0.0.1", resolve));

const here: EnvironmentDefinition = { kind: "here", check: async () => undefined, create: () => new NodeExecutionEnv({ cwd: folder }) };
const from = { kind: "here" };

const chat = defineWorkflow({
  name: "chat",
  version: 1,
  input: TelegramMessage,
  async run(ctx, message) {
    let prompt = message.text;
    for (let n = 1; ; n++) {
      const { text, app } = await ctx.agent(`answer-${n}`, {
        agent: "builder", session: "chat", prompt, schema: obj({ text: str(), app: opt(MiniApp) }), environment: from, miniApp: "app", listens: true,
      });
      await ctx.send(`reply-${n}`, { via: bot, text, session: "chat", ...(app === undefined ? {} : { miniApp: { from, ...app } }) });
      const next = await ctx.nextMessage(`message-${n + 1}`, { session: "chat", timeoutMs: 10_000 });
      if (next.kind === "expired") return n;
      ctx.tag(next.value.tags);
      prompt = next.value.text;
    }
  },
});
const bot: Telegram = telegram({
  path: "/hooks/telegram",
  token: () => TOKEN,
  secret: () => "example-secret",
  allow: [ADA],
  home: HOME,
  onMention: chat,
  api: `http://127.0.0.1:${(fakeTelegram.address() as AddressInfo).port}`, // a TCP server has an address and a port
});

// The scripted agent: a page that loads something from the internet is refused; then the right one. Data from the page is echoed.
let refusal = "";
const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 10 }, (): FauxResponseStep => (context) => {
  const last = context.messages.at(-1);
  const said = context.messages.flatMap((message) => (message.role === "user" ? [contentText(message.content)] : [])).at(-1) ?? "";
  if (last?.role === "toolResult") refusal = contentText(last.content);
  const value: JsonValue = said.includes("<mini_app")
    ? { text: `You sent ${said.split("\n").find((line) => line.startsWith("{")) ?? "nothing"}` }
    : { text: "Here is a page.", app: { path: last?.role === "toolResult" ? "app.html" : "remote.html", title: "Pick hours" } };
  return fauxAssistantMessage([fauxToolCall("finish", { value })], { stopReason: "toolUse" });
}));

console.log("Example 32: mini apps");
await cleanup();
await mkdir(folder, { recursive: true });
await writeFile(join(folder, "remote.html"), `<body><script src="https://cdn.example/x.js"></script></body>`);
await writeFile(join(folder, "app.html"), `<!doctype html><body><button onclick="app.send({ hours: 6 })">6 hours</button></body>`);
const host = await openHost({
  database,
  workflows: [chat],
  agents: [defineAgent({
    name: "builder", environmentTools: ["read"], tools: [manageTools.listRuns, manageTools.pauseRun], miniAppTools: [manageTools.listRuns],
  })],
  environments: { here },
  models,
  defaultModel: { provider: "faux", modelId: faux.getModel().id },
  limits: { agents: 2 },
  onReport: (problem) => {
    throw new Error(`Unexpected report ${problem.kind}: ${String("error" in problem ? problem.error : "")}`);
  },
});
const http = await serveHttp(host, { port: 0, token: "example-token", webhooks: [bot.webhook, ...bot.appWebhooks] });
try {
  // 1. Without a mini app in BotFather the text goes out all the same, and says what is missing.
  await mention(1);
  const first = await message(1);
  if (!refusal.includes("https://cdn.example/x.js")) throw new Error(`The remote page was not refused: ${refusal}`);
  if (first.url !== undefined || !first.text.includes("BotFather")) throw new Error(`Unexpected first message: ${JSON.stringify(first)}`);
  console.log("a page that needs the internet was refused, and a bot without a mini app says so");

  // 2. With one, the message has a button with the page's ID.
  mainApp = true;
  await mention(2);
  const id = /^https:\/\/t\.me\/example_bot\?startapp=([0-9a-f]{32})$/.exec((await message(2)).url ?? "")?.[1];
  if (id === undefined) throw new Error("The message has no button");
  const shell = await fetch(`${http.url}/hooks/telegram/app`);
  const frame = await fetch(`${http.url}/hooks/telegram/app/frame`);
  equal("the pages", [shell.status, frame.status, frame.headers.get("content-security-policy")?.startsWith("sandbox allow-scripts")], [200, 200, true]);

  // 3. Only allowed people, with a genuine and recent signature, get it.
  equal("a stranger", (await page(signed(EVE, id), { do: "open" })).status, 403);
  equal("a changed signature", (await page(signed(ADA, id).replace("Ada", "Eva"), { do: "open" })).status, 401);
  equal("an old signature", (await page(signed(ADA, id, 25), { do: "open" })).status, 401);
  equal("an unknown page", (await page(signed(ADA, "0".repeat(32)), { do: "open" })).status, 404);
  const open = await page(signed(ADA, id), { do: "open" });
  if (!String(open.body["html"]).includes("6 hours")) throw new Error(`The page did not open: ${JSON.stringify(open)}`);
  console.log("only the allowed person can open the page");

  // 4. It reads through the listed tool only.
  const runs = await page(signed(ADA, id), { do: "read", tool: "list_runs", input: {} });
  if (!String(runs.body["value"]).includes("chat")) throw new Error(`No runs: ${JSON.stringify(runs)}`);
  equal("a tool that is not listed", (await page(signed(ADA, id), { do: "read", tool: "pause_run", input: { run: 1 } })).status, 422);
  equal("a wrong input", (await page(signed(ADA, id), { do: "read", tool: "list_runs", input: { status: "odd" } })).status, 422);
  console.log("the page reads live runs, and nothing it was not given");

  // 5. Its data is the next message of the same conversation, once, answered under the message that asked.
  const call = "call-number-1";
  const taken = await page(signed(ADA, id), { do: "send", call, data: { hours: 6 } });
  const again = await page(signed(ADA, id), { do: "send", call, data: { hours: 6 } });
  equal("the results", [taken.body["result"], again.body["result"]], ["joined", "known"]);
  const answer = await message(3);
  equal("the answer", [answer.text, answer.replyTo], ['You sent {"hours":6}', 2]);
  console.log("what the page sent was answered in the same conversation");
} finally {
  await http.close();
  await host.close();
  fakeTelegram.close();
  await cleanup();
}

/** What Telegram gives a page about its visitor. */
function signed(person: number, app: string, hoursAgo = 0): string {
  const fields = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1_000) - hoursAgo * 3_600),
    chat_type: "supergroup",
    signature: "for-others",
    start_param: app,
    user: JSON.stringify({ id: person, first_name: "Ada" }),
  });
  const lines = [...fields].map(([name, value]) => `${name}=${value}`).sort().join("\n");
  const key = createHmac("sha256", "WebAppData").update(TOKEN).digest();
  fields.set("hash", createHmac("sha256", key).update(lines).digest("hex"));
  return fields.toString();
}

async function page(initData: string, body: Record<string, JsonValue>): Promise<{ status: number; body: Record<string, JsonValue> }> {
  const response = await fetch(`${http.url}/hooks/telegram/app`, { method: "POST", body: JSON.stringify({ initData, ...body }) });
  return { status: response.status, body: await response.json() as Record<string, JsonValue> }; // every answer is a JSON object
}

async function mention(message: number): Promise<void> {
  const text = "@example_bot let me pick";
  const response = await fetch(`${http.url}/hooks/telegram`, {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": "example-secret" },
    body: JSON.stringify({ message: {
      message_id: message, from: { id: ADA, first_name: "Ada" }, chat: { id: HOME }, text, entities: [{ type: "mention", offset: 0, length: 12 }],
    } }),
  });
  if (response.status !== 202) throw new Error(`The mention was not taken: ${response.status}`);
}

/** The n-th message of the bot, once its run waits for the next one. */
async function message(n: number): Promise<Sent> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const found = sent[n - 1];
    const runs = (await host.runs.list()).runs;
    if (found !== undefined && runs.every((run) => run.idle === true)) return found;
    const failed = runs.find((run) => run.status === "failed");
    if (failed !== undefined || Date.now() > deadline) throw new Error(`No message ${n}: ${failed?.error ?? "too slow"}`);
    await delay(20);
  }
}

function equal(what: string, actual: unknown, wanted: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) throw new Error(`${what}: ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`);
}

async function cleanup(): Promise<void> {
  await rm(folder, { recursive: true, force: true });
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
