// Example 09: an app file for `serve` with the web UI attached. A schedule starts two workflow types, so every
// screen has runs to show: a child run, a wait, a failed step, a failed child and sessions of two agents.
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineApp,
  defineSchedule,
  defineWorkflow,
  StepFailed,
} from "../src/index.ts";
import { webUi } from "../ui/index.ts";

const Text = obj({ text: str() });
const data = join(import.meta.dirname, "..", "data");

const planner = defineAgent({
  name: "planner",
  thinking: "low",
  instructions: "Write a short plan and answer through finish.",
  tools: [],
  maxTurns: 6,
});

const worker = defineAgent({
  name: "worker",
  thinking: "low",
  instructions: "Do the step and answer through finish.",
  tools: [],
  maxTurns: 6,
});

// The child fails on its own step, so the run tree shows a failed run and the parent catches the failure.
const child = defineWorkflow({
  name: "demo-child",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    await ctx.step("child-fail", () => {
      throw new Error("the example child fails on purpose");
    });
    return { id: "unreachable" };
  },
});

const demo = defineWorkflow({
  name: "demo",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.step("prepare", () => ({ prepared: input.id }));
    const plan = await ctx.agent("plan", {
      agent: "planner",
      prompt: `[plan] ${input.id}`,
      schema: Text,
      session: "planner",
      tags: { role: "planner" },
    });

    let childFailure = "";
    try {
      await ctx.child("child", child, { id: input.id });
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      childFailure = error.message;
    }

    let stepFailure = "";
    try {
      await ctx.step("explode", () => {
        throw new Error("the example step fails on purpose");
      });
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      stepFailure = error.message;
    }

    const pause = await ctx.waitFor("pause", { timeoutMs: 8_000 });
    const work = await ctx.agent("write", {
      agent: "worker",
      prompt: `[write] ${plan.text}`,
      schema: Text,
      session: "worker",
      tags: { role: "writer" },
    });
    return {
      id: input.id,
      plan: plan.text,
      work: work.text,
      childFailure,
      stepFailure,
      pause: pause.kind,
    };
  },
});

const note = defineWorkflow({
  name: "demo-note",
  version: 1,
  input: obj({ id: str() }),
  run: async (_ctx, input) => ({ id: input.id }),
});

// The same three starts every tick: their start keys make the first tick the only one that starts runs.
const demoEveryTick = defineSchedule({
  name: "demo-starts",
  everyMs: 2_000,
  poll: () => [
    { workflow: demo, key: "demo-ui-1", input: { id: "demo-ui-1" }, tags: { source: "example" } },
    { workflow: demo, key: "demo-ui-2", input: { id: "demo-ui-2" }, tags: { source: "example" } },
    { workflow: note, key: "note-ui-1", input: { id: "note-ui-1" }, tags: { source: "example" } },
  ],
});

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 200 }, () => async (context: TranscriptContext) => {
  const last = context.messages.at(-1);
  const prompt = lastUserText(context);
  // The plan takes a moment, so the viewer can be opened while that session still works.
  await delay(prompt.includes("[plan]") ? 2_500 : 20);
  if (last?.role === "toolResult" && last.toolName === "finish") return finish({ text: "done" });
  if (prompt.includes("[plan]")) return finish({ text: "Read the input, then write the answer." });
  if (prompt.includes("[write]")) return finish({ text: "The worker wrote the answer." });
  return finish({ text: "ok" });
});
faux.setResponses(responses);

export default defineApp({
  database: join(data, "example-09.sqlite"),
  workflows: [demo, child, note],
  agents: [planner, worker],
  schedules: [demoEveryTick],
  models,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 2 },
  http: { port: 8787, hostname: "127.0.0.1" },
  ui: webUi(),
});

function finish(value: JsonValue) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}
