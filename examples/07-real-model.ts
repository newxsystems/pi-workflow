// Example 07: one real model step through openModels(), a host tool and finish. It runs only with PI_WORKFLOWS_REAL=1.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineTool,
  defineWorkflow,
  openHost,
  openModels,
  type RunId,
  type RunInfo,
  type Runs,
} from "../src/index.ts";

const model = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" } as const;
const Summary = obj({ summary: str() });

const lookup = defineTool({
  name: "lookup_lead",
  description: "Look up one lead by its id.",
  parameters: obj({ id: str() }),
  async execute(args) {
    return { output: [{ type: "text", text: `Lead ${args.id}: Example Ltd, active, renewed last month.` }] };
  },
});

const researcher = defineAgent({
  name: "researcher",
  model,
  thinking: "high",
  instructions: "Use the lookup_lead tool when a lead id is given, then answer through finish.",
  tools: [lookup],
  maxTurns: 10,
});

const real = defineWorkflow({
  name: "real-model",
  version: 1,
  input: obj({ lead: str() }),
  async run(ctx, input) {
    const answer = await ctx.agent("summary", {
      agent: "researcher",
      prompt: `Summarize lead ${input.lead} in one sentence.`,
      schema: Summary,
    });
    return { summary: answer.summary };
  },
});

console.log("Example 07: one real model call, a host tool and finish");
if (process.env.PI_WORKFLOWS_REAL !== "1") {
  console.log("Skipped: set PI_WORKFLOWS_REAL=1 to make the real call.");
} else {
  await runReal();
}

async function runReal(): Promise<void> {
  const dataDir = join(import.meta.dirname, "..", "data");
  const database = join(dataDir, "example-07.sqlite");
  await mkdir(dataDir, { recursive: true });
  await cleanup(database);
  const host = await openHost({
    database,
    workflows: [real],
    agents: [researcher],
    models: openModels(),
    defaultModel: model,
    limits: { agents: 1 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });
  let runId: RunId | undefined;
  try {
    const run = await host.runs.start(real, `real-${Date.now()}`, { lead: "L-1" });
    runId = run.id;
    const done = await completed(host.runs, run.id, "the real model run");
    console.log("answer:", JSON.stringify(done.result));

    const sessions = await host.runs.sessions(run.id);
    for (const group of sessions?.groups ?? []) {
      for (const session of group.sessions) {
        console.log(`model: ${session.model?.provider ?? "-"}/${session.model?.modelId ?? "-"} cost=${session.usage.cost}`);
        const page = await host.runs.transcript(session.conversationId, { limit: 500 });
        for (const entry of page.entries) {
          for (const message of entry.model ?? []) {
            if (message.role !== "assistant") continue;
            for (const part of message.content) {
              if (part.type === "toolCall") console.log(`tool call: ${part.name} ${JSON.stringify(part.arguments)}`);
            }
          }
        }
      }
    }
  } finally {
    try {
      await host.close();
    } finally {
      await cleanup(database);
    }
  }
  if (runId === undefined) console.log("The run did not start.");
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    if (run?.status === "failed") throw new Error(`The run failed: ${run.error ?? "unknown error"}`);
    return run?.status === "completed" ? run : undefined;
  }, 10 * 60_000);
}

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs: number,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(250);
  }
}

async function cleanup(path: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive"]) await rm(`${path}${suffix}`, { force: true });
}
