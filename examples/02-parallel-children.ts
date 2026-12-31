// Example 02: parallel child workflows joined by the parent. Scripted model, no network.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";
import { defineWorkflow, openHost, type RunId, type RunInfo, type Runs } from "../src/index.ts";

const Text = obj({ text: str() });

const research = defineWorkflow({
  name: "research",
  version: 1,
  input: obj({ lead: str(), topic: str() }),
  run: async (ctx, input) =>
    ctx.agent("research", {
      prompt: `[research] ${input.lead} ${input.topic}`,
      schema: Text,
    }),
});

const lead = defineWorkflow({
  name: "lead",
  version: 1,
  input: obj({ lead: str() }),
  async run(ctx, input) {
    const parts = await Promise.all(
      ["profile", "fit", "design"].map((topic) => ctx.child(topic, research, { lead: input.lead, topic })),
    );
    await ctx.sleep("pause", 50);
    return { lead: input.lead, parts: parts.map((part) => part.text) };
  },
});

console.log("Example 02: parallel child workflows joined by the parent");

const model = createModels();
const faux = fauxProvider();
model.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 100 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  await delay(30);
  return fauxAssistantMessage(fauxToolCall("finish", { value: { text: `research: ${firstLine(prompt)}` } }), { stopReason: "toolUse" });
});
faux.setResponses(responses);

const dir = join(import.meta.dirname, "..", "data");
const database = join(dir, "example-02.sqlite");
await mkdir(dir, { recursive: true });
await cleanup(database);

const host = await openHost({
  database,
  workflows: [research, lead],
  models: model,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 2 },
  onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
});

try {
  const acme = await host.runs.start(lead, "acme", { lead: "acme" });
  const globex = await host.runs.start(lead, "globex", { lead: "globex" });
  const [first, second] = await Promise.all([
    completed(host.runs, acme.id, "acme"),
    completed(host.runs, globex.id, "globex"),
  ]);
  console.log("acme:", JSON.stringify(first.result));
  console.log("globex:", JSON.stringify(second.result));
} finally {
  try {
    await host.close();
  } finally {
    await cleanup(database);
  }
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    return run?.status === "completed" ? run : undefined;
  });
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 15_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(10);
  }
}

async function cleanup(database: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
}
