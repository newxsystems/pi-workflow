// Example 30: one run per conversation. The run answers, waits for the next message of the person, and goes on in the same session.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { contentText } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { defineAgent, defineWorkflow, openHost, type Host, type Messenger, type RunId } from "../src/index.ts";

const Text = obj({ text: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-30.sqlite");

// A connection to people. `at` is the message that the run's tags name; sending can be held for a moment.
const sent: { key: string; text: string; at: string | undefined }[] = [];
let holdSend = false;
const messenger: Messenger = {
  async post(message, tags) {
    const key = `post:${sent.length + 1}`;
    sent.push({ key, text: message.text, at: tags["at"] });
    await until("the send to be let go", () => !holdSend);
    return [key];
  },
};

const talk = defineWorkflow({
  name: "talk",
  version: 1,
  input: obj({ text: str(), idleMs: num(), continues: opt(num()) }),
  async run(ctx, input) {
    let prompt = input.text;
    for (let n = 1; ; n++) {
      const answer = await ctx.agent(`answer-${n}`, {
        agent: "clerk", session: "chat", prompt, schema: Text, listens: true,
        ...(input.continues === undefined ? {} : { continues: input.continues }),
      });
      await ctx.send(`reply-${n}`, { via: messenger, text: answer.text, session: "chat" });
      const next = await ctx.nextMessage(`message-${n + 1}`, { session: "chat", timeoutMs: input.idleMs });
      if (next.kind === "expired") return n;
      ctx.tag(next.value.tags);
      prompt = next.value.text;
    }
  },
});

// The scripted model answers with the last thing it was told. It notes the session ID that a provider would find its cache by.
const providerIds: (string | undefined)[] = [];
let holdModel = false;
const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses(Array.from({ length: 50 }, (): FauxResponseStep => async (context, options) => {
  providerIds.push(options?.sessionId);
  await until("the model to be let go", () => !holdModel);
  const told = context.messages.flatMap((message) => (message.role === "user" ? [contentText(message.content)] : []));
  return fauxAssistantMessage([fauxToolCall("finish", { value: { text: `${told.length}: ${told.at(-1) ?? ""}` } })], { stopReason: "toolUse" });
}));

console.log("Example 30: one run per conversation");
await mkdir(dataDir, { recursive: true });
await cleanup();
let host = await open();
let replies = 0;
try {
  const { id } = await host.runs.start(talk, "talk", { text: "hello", idleMs: 60_000 });
  await rests(id, 1);

  // 0. What waits only for a person is shown as idle, in the lists and in the search.
  equal("the run at rest", await shown(id), ["waiting", true, true]);
  await until("the search to know", async () => (await host.search.executions({ status: "idle" })).executions.length === 1);

  // 1. A reply goes to the run that waits for it, also after a restart, and the answer goes to the new message.
  await host.close();
  host = await open();
  equal("a reply after a restart", await reply("more", 1), { result: "joined", id });
  await rests(id, 2);
  equal("the second answer", sent[1], { key: "post:2", text: "2: more", at: "more" });
  console.log("a reply after a restart went on in the same run and session");

  // 2. Replies at the same moment, all to the first message: one wakes the run, the others go along or join its agent.
  holdModel = true;
  const idleBefore = (await shown(id))[1];
  const burst = await Promise.all(["a", "b", "c", "d"].map((text) => reply(text, 1)));
  equal("the runs of the burst", [...new Set(burst.map((one) => ("id" in one ? one.id : one.result)))], [id]);
  equal("idle before and during work", [idleBefore, (await shown(id))[1]], [true, false]);
  holdModel = false;
  await rests(id, undefined);
  const said = (await transcript(id)).join("\n");
  for (const text of ["a", "b", "c", "d"]) equal(`how often "${text}" was read`, said.split("\n").filter((line) => line === text).length, 1);
  console.log("four replies at once were all read once, in the same run");

  // 3. Replies between the answer and the wait are kept for it, and become one message.
  holdSend = true;
  const before = sent.length;
  await reply("slow send", 1);
  await until("the answer", () => sent.length === before + 1);
  equal("replies before the wait", [(await reply("one", 1)).result, (await reply("two", 1)).result], ["kept", "kept"]);
  holdSend = false;
  await rests(id, before + 2);
  equal("the answer to both", [sent.at(-1)?.text.endsWith("one\n\ntwo"), sent.at(-1)?.at], [true, "two"]);
  equal("all runs", (await host.runs.list()).runs.length, 1);
  console.log("replies between an answer and the wait were kept and became the next message");

  // 4. Replies to a paused run wait for its resume.
  await host.runs.pause(id, { by: "example" });
  const count = sent.length;
  equal("a reply to a paused run", (await reply("paused", 1)).result, "joined");
  await delay(300);
  equal("answers while paused", sent.length, count);
  await host.runs.resume(id);
  await rests(id, count + 1);
  console.log("a reply to a paused run was answered after the resume");

  // 5. Without a message the run ends; a later reply goes on in a new run, with the session ID the provider knows.
  const short = await host.runs.start(talk, "short", { text: "hi", idleMs: 200 });
  await until("the quiet run to end", async () => (await host.runs.get(short.id))?.status === "completed");
  const known = providerIds.at(-1);
  const late = await reply("late", sent.length);
  equal("a late reply", late.result, "started");
  if (!("id" in late) || late.id === short.id) throw new Error("The late reply did not start a run of its own");
  await until("the late run to end", async () => (await host.runs.get(late.id))?.status === "completed");
  equal("what the copy knows", sent.at(-1)?.text, "2: late");
  if (known === undefined) throw new Error("The provider got no session ID");
  equal("the provider's session ID", providerIds.at(-1), known);
  console.log("a quiet conversation ended; a late reply went on in a new run, with the same session ID for the provider");
} finally {
  holdModel = holdSend = false;
  await host.close();
}

function open(): Promise<Host> {
  return openHost({
    database,
    workflows: [talk],
    agents: [defineAgent({ name: "clerk", tools: [] })],
    models,
    defaultModel: { provider: "faux", modelId: faux.getModel().id },
    limits: { agents: 2 },
    onReport: (report) => {
      throw new Error(`Unexpected report ${report.kind}: ${String("error" in report ? report.error : "")}`);
    },
  });
}

/** A person's reply to the nth message that was sent. */
function reply(text: string, to: number) {
  return host.runs.reply({
    key: `reply:${++replies}`, to: `post:${to}`, words: text, text, by: "ada", tags: { at: text },
    start: (session, all) => ({
      workflow: talk,
      input: { text: all, idleMs: 200, ...(session === undefined ? {} : { continues: session.id }) },
    }),
  });
}

/** Waits until the run has sent that many messages and waits for the next one. */
async function rests(id: RunId, messages: number | undefined): Promise<void> {
  await until("the run to rest", async () => {
    const waits = (await host.runs.execution(id))?.runs[0]?.status === "waiting";
    const steps = (await transcript(id)).length;
    await delay(150);
    return waits && (messages === undefined || sent.length === messages) && steps === (await transcript(id)).length;
  });
}

/** The status of a run, and whether it is idle: alone and in its execution. */
async function shown(id: RunId): Promise<[string | undefined, boolean | undefined, boolean | undefined]> {
  const run = await host.runs.get(id);
  return [run?.status, run?.idle, (await host.runs.execution(id))?.runs[0]?.idle];
}

/** What the run's agent was told. */
async function transcript(id: RunId): Promise<string[]> {
  const session = (await host.runs.sessions(id))?.groups[0]?.sessions[0];
  const messages = session === undefined ? [] : await host.runs.messages(session.conversationId) ?? [];
  return messages.flatMap((message) => (message.role === "user" ? [contentText(message.content)] : []));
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
