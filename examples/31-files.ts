// Example 31: an agent's answer with files. finish checks them, and the workflow posts them to Telegram.
import { mkdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { arr, obj, str } from "@earendil-works/pi-schema";
import { defineAgent, defineWorkflow, openHost, telegram, TelegramMessage, type EnvironmentDefinition, type Telegram } from "../src/index.ts";

const HOME = 7;
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-31.sqlite");
const folder = join(dataDir, "example-31");

// Telegram, as far as this example needs it: it takes forms with files, and refuses the album with the odd image.
type Call = { method: string; files: string[]; media: string[] };
const calls: Call[] = [];
let ids = 0;
const fakeTelegram = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer); // a request without an encoding gives buffers
  const type = request.headers["content-type"] ?? "";
  const body = new Response(Buffer.concat(chunks), { headers: { "content-type": type } });
  const method = request.url?.split("/").at(-1) ?? "";
  const answer = (value: JsonValue): void => void response.end(JSON.stringify(value));
  if (type.startsWith("application/json")) {
    calls.push({ method, files: [], media: [] });
    return answer({ ok: true, result: { message_id: ++ids, chat: { id: HOME } } });
  }
  const form = await body.formData();
  const files = [...form.values()].flatMap((value) => (typeof value === "string" ? [] : [`${value.name} ${value.size}`]));
  const media = (JSON.parse(String(form.get("media") ?? "[]")) as { type: string }[]).map((one) => one.type); // our own request
  calls.push({ method, files, media });
  if (media.includes("photo") && files.some((file) => file.startsWith("odd"))) {
    return answer({ ok: false, description: "Bad Request: PHOTO_INVALID_DIMENSIONS" });
  }
  const message = (): JsonValue => ({ message_id: ++ids, chat: { id: HOME } });
  answer({ ok: true, result: method === "sendMediaGroup" ? files.map(message) : message() });
});
await new Promise<void>((resolve) => fakeTelegram.listen(0, "127.0.0.1", resolve));

const unused = defineWorkflow({ name: "unused", version: 1, input: TelegramMessage, run: async (_ctx, message) => message.text });
const bot: Telegram = telegram({
  path: "/hooks/telegram",
  token: () => "42:example-bot-token",
  secret: () => "example-secret",
  allow: [HOME],
  home: HOME,
  onMention: unused,
  api: `http://127.0.0.1:${(fakeTelegram.address() as AddressInfo).port}`, // a TCP server has an address and a port
});

/** A folder on this computer as the agent's workspace. */
const here: EnvironmentDefinition = {
  kind: "here",
  check: async () => undefined,
  create: () => new NodeExecutionEnv({ cwd: folder }),
};

const Answer = obj({ text: str(), files: arr(str()) });
const report = defineWorkflow({
  name: "report",
  version: 1,
  input: obj({ task: str() }),
  async run(ctx, input) {
    const from = { kind: "here" };
    const { text, files } = await ctx.agent("write", {
      agent: "writer", session: "chat", prompt: input.task, schema: Answer, environment: from, files: "files", listens: true,
    });
    await ctx.send("reply", { via: bot, text, session: "chat", files: { from, paths: files } });
    return (await ctx.nextMessage("next", { session: "chat", timeoutMs: 300 })).kind;
  },
});

// The scripted agent first names files that cannot be sent, reads why, and then names the right ones.
const wrong = ["missing.pdf", "empty.txt", "big.mp4", "link.txt", "../example-31.sqlite", "photos"];
const right = ["report.pdf", "photos/a.png", "photos/b.jpg", "clip.mp4", "data.csv"];
let refusal = "";
const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 10 }, (): FauxResponseStep => (context) => {
  const last = context.messages.at(-1);
  const task = context.messages.flatMap((message) => (message.role === "user" ? [contentText(message.content)] : []))[0];
  if (last?.role === "toolResult") refusal = contentText(last.content);
  const files = task === "odd" ? ["odd.png", "photos/a.png"] : task === "none" ? [] : last?.role === "toolResult" ? right : wrong;
  return fauxAssistantMessage([fauxToolCall("finish", { value: { text: "Here it is.", files } })], { stopReason: "toolUse" });
}));

console.log("Example 31: answers with files");
await cleanup();
await mkdir(join(folder, "photos"), { recursive: true });
for (const name of right) await writeFile(join(folder, name), `content of ${name}`);
await writeFile(join(folder, "odd.png"), "a very long image");
await writeFile(join(folder, "empty.txt"), "");
await writeFile(join(folder, "big.mp4"), "");
await truncate(join(folder, "big.mp4"), 51 * 1024 * 1024);
await symlink("/etc/hostname", join(folder, "link.txt"));
const host = await openHost({
  database,
  workflows: [report, unused],
  agents: [defineAgent({ name: "writer", environmentTools: ["read"] })],
  environments: { here },
  models,
  defaultModel: { provider: "faux", modelId: faux.getModel().id },
  limits: { agents: 2 },
  onReport: (problem) => {
    throw new Error(`Unexpected report ${problem.kind}: ${String("error" in problem ? problem.error : "")}`);
  },
});
try {
  // 1. Six bad files are refused with a reason each; then an album, and the documents together, follow the text.
  await start("files");
  for (const name of wrong) if (!refusal.includes(JSON.stringify(name))) throw new Error(`No reason for ${name}: ${refusal}`);
  equal("the methods", calls.map((call) => call.method), ["sendMessage", "sendMediaGroup", "sendMediaGroup"]);
  equal("the album", calls[1]?.media, ["photo", "photo", "video"]);
  equal("the documents", [calls[2]?.media, calls[2]?.files], [["document", "document"], ["report.pdf 21", "data.csv 19"]]);
  console.log("an answer with files that cannot be sent was refused; the right ones went as an album and as documents");

  // 2. Images that Telegram does not take as photos go as documents.
  calls.length = 0;
  await start("odd");
  equal("the second try", calls.map((call) => call.media), [[], ["photo", "photo"], ["document", "document"]]);
  console.log("an image of an odd shape went as a document");

  // 3. Without files there is only the text.
  calls.length = 0;
  await start("none");
  equal("only a text", calls.map((call) => call.method), ["sendMessage"]);
  console.log("an answer without files is only a message");
} finally {
  await host.close();
  fakeTelegram.close();
  await cleanup();
}

async function start(task: string): Promise<void> {
  const { id } = await host.runs.start(report, task, { task });
  const deadline = Date.now() + 8_000;
  for (;;) {
    const run = await host.runs.get(id);
    if (run?.status === "completed") return;
    if (run?.status === "failed" || Date.now() > deadline) throw new Error(`Run "${task}" is ${run?.status}: ${run?.error ?? ""}`);
    await delay(20);
  }
}

function equal(what: string, actual: unknown, wanted: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${what}: ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`);
  }
}

async function cleanup(): Promise<void> {
  await rm(folder, { recursive: true, force: true });
  for (const suffix of ["", "-shm", "-wal", ".lock", ".alive", ".index.sqlite", ".index.sqlite-shm", ".index.sqlite-wal"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
