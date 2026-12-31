// Example 01: the plan's feature loop, with a review round, an approval and a publish step. Scripted model, no network.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { arr, bool, obj, oneOf, str } from "@earendil-works/pi-schema";
import { defineWorkflow, openHost, type RunId, type RunInfo, type Runs } from "../src/index.ts";

const DAY = 24 * 60 * 60 * 1_000;
const Triage = obj({ complexity: oneOf(["low", "high"]) });
const Text = obj({ text: str() });
const Review = obj({ issues: arr(str()) });
const Approval = obj({ approved: bool() });

const feature = defineWorkflow({
  name: "feature",
  version: 1,
  input: obj({ id: str(), text: str() }),
  async run(ctx, input) {
    const triage = await ctx.agent("triage", {
      prompt: `[triage] ${input.text}`,
      schema: Triage,
    });
    if (triage.complexity === "low") {
      const done = await ctx.agent("worker", { prompt: `[worker] ${input.text}`, schema: Text });
      return { status: "done", rounds: 0, text: done.text };
    }
    const plan = await ctx.agent("plan", { prompt: `[planner] ${input.text}`, schema: Text });
    let issues: string[] = [];
    for (let round = 1; round <= 3; round++) {
      const code = await ctx.agent(`code-${round}`, {
        session: "coder",
        prompt:
          round === 1
            ? `[coder] implement ${plan.text} for ${input.id}`
            : `[coder] fix ${issues.join("; ")}`,
        schema: Text,
      });
      const review = await ctx.agent(`review-${round}`, {
        session: "reviewer",
        prompt: `[reviewer] round ${round}: ${code.text}`,
        schema: Review,
      });
      if (review.issues.length === 0) {
        const approval = await ctx.waitFor("approve", { schema: Approval, timeoutMs: DAY });
        const approved = approval.kind === "value" && approval.value.approved;
        if (approved) {
          await ctx.step("publish", () => {
            console.log(`  publish ${input.id}`);
            return { id: input.id };
          });
        }
        return { status: approved ? "published" : "rejected", rounds: round, text: code.text };
      }
      issues = review.issues;
    }
    throw new Error("Review did not pass after 3 rounds");
  },
});

console.log("Example 01: feature loop with review, approval and publish");

const model = createModels();
const faux = fauxProvider();
model.setProvider(faux.provider);
let reviewerCalls = 0;
const responses: FauxResponseStep[] = Array.from({ length: 100 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  await delay(10);
  if (prompt.includes("[reviewer]")) reviewerCalls++;
  if (prompt.includes("[triage]")) {
    return finish({ complexity: prompt.includes("hard") ? "high" : "low" });
  }
  if (prompt.includes("[reviewer]")) {
    const first = prompt.includes("round 1");
    return finish({ issues: first ? ["missing test"] : [] });
  }
  if (prompt.includes("[planner]")) return finish({ text: "a plan" });
  if (prompt.includes("[coder]")) return finish({ text: "some code" });
  if (prompt.includes("[worker]")) return finish({ text: "small change" });
  return finish({ text: "ok" });
});
faux.setResponses(responses);

const dir = join(import.meta.dirname, "..", "data");
const database = join(dir, "example-01.sqlite");
await mkdir(dir, { recursive: true });
await cleanup(database);

const host = await openHost({
  database,
  workflows: [feature],
  models: model,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 2 },
  onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
});

try {
  const hard = await host.runs.start(feature, "F-1", { id: "F-1", text: "hard feature" });
  await until("the approval", async () => {
    if (reviewerCalls < 2) return undefined;
    const run = await host.runs.get(hard.id);
    return run?.status === "waiting" ? run : undefined;
  });
  console.log("the run waits for a person; no process is needed");
  const approval = await host.runs.deliver(hard.id, "approve", { approved: true });
  console.log(`approval: ${approval.result}`);
  const published = await completed(host.runs, hard.id, "hard feature");
  console.log("hard feature:", JSON.stringify(published.result));

  const easy = await host.runs.start(feature, "F-2", { id: "F-2", text: "easy feature" });
  const done = await completed(host.runs, easy.id, "easy feature");
  console.log("easy feature:", JSON.stringify(done.result));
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

function finish(value: JsonValue) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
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
