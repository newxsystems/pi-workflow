// Example 06: a refused and corrected finish, a caught give_up, a host tool with sessionOf, and a local environment.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineTool,
  defineWorkflow,
  localEnvironment,
  openHost,
  sessionOf,
  StepFailed,
  type RunId,
  type RunInfo,
  type Runs,
} from "../src/index.ts";

const Text = obj({ text: str() });
const dataDir = join(import.meta.dirname, "..", "data");
const workDir = join(dataDir, "m3-env");
const database = join(dataDir, "example-06.sqlite");

const whoami = defineTool({
  name: "whoami",
  description: "Report the execution, run, session and agent this tool runs for.",
  parameters: obj({}),
  async execute(_args, api, context) {
    const session = await sessionOf(api, context);
    const text =
      session === undefined
        ? "no session document"
        : `run ${session.runId} session ${session.session} agent ${String(session.agent)} tags ${JSON.stringify(session.tags)}`;
    return { output: [{ type: "text", text }] };
  },
});

const assistant = defineAgent({
  name: "assistant",
  thinking: "high",
  instructions: "You are the M3 example agent. Answer through the finish tool.",
  tools: [whoami],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 20,
});

const m3 = defineWorkflow({
  name: "m3",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const corrected = await ctx.agent("corrected", {
      agent: "assistant",
      prompt: "[correct] answer with a text",
      schema: Text,
    });

    let gaveUp = "";
    let giveUpDetail: JsonValue = null;
    try {
      await ctx.agent("give-up", { agent: "assistant", prompt: "[giveup] this cannot be done", schema: Text });
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      gaveUp = error.message;
      giveUpDetail = error.outcome.status === "failed" ? (error.outcome.error.detail ?? null) : null;
    }

    const tool = await ctx.agent("who", {
      agent: "assistant",
      prompt: "[who] where does this tool run?",
      schema: Text,
      session: "tool-session",
      tags: { role: "tool-user" },
    });

    const files = await ctx.agent("files", {
      agent: "assistant",
      prompt: "[files] write, run and read",
      schema: Text,
      session: "env-session",
      environment: { kind: "local", cwd: workDir },
    });

    const again = await ctx.agent("again", {
      agent: "assistant",
      prompt: "[again] same session, second step",
      schema: Text,
      session: "env-session",
      environment: { kind: "local", cwd: workDir },
    });

    return {
      corrected: corrected.text,
      gaveUp,
      giveUpDetail,
      tool: tool.text,
      files: files.text,
      again: again.text,
    };
  },
});

console.log("Example 06: agents, finish/give_up, host tools and a local environment");

await mkdir(workDir, { recursive: true });
await cleanup(database);

const model = createModels();
const faux = fauxProvider();
model.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 100 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  const last = context.messages.at(-1);
  const tool = last?.role === "toolResult" ? last : undefined;
  await delay(10);

  if (tool?.toolName === "finish") return finish({ text: "corrected" });
  if (prompt.includes("[correct]")) return finish({ text: 42 });
  if (prompt.includes("[giveup]")) {
    return fauxAssistantMessage(
      fauxToolCall("give_up", {
        reason: "The input says it cannot be done",
        attempted: "read the input and asked for the text",
        evidence: "the input line says no",
      }),
      { stopReason: "toolUse" },
    );
  }
  if (prompt.includes("[who]")) {
    if (tool?.toolName === "whoami") return finish({ text: contentText(tool.content) });
    return fauxAssistantMessage(fauxToolCall("whoami", {}), { stopReason: "toolUse" });
  }
  if (prompt.includes("[files]")) {
    if (tool?.toolName === "write") {
      return fauxAssistantMessage(
        fauxToolCall("bash", { command: `printf '%s|%s' "\${M3_ALLOWED:-missing}" "\${M3_SECRET:-missing}"` }),
        { stopReason: "toolUse" },
      );
    }
    if (tool?.toolName === "bash") {
      return fauxAssistantMessage(fauxToolCall("read", { path: "note.txt" }), { stopReason: "toolUse" });
    }
    if (tool?.toolName === "read") {
      const bashText = toolResultText(context, "bash");
      return finish({ text: `${bashText}\n${contentText(tool.content)}` });
    }
    return fauxAssistantMessage(
      fauxToolCall("write", { path: "note.txt", content: "written by the example" }),
      { stopReason: "toolUse" },
    );
  }
  if (prompt.includes("[again]")) return finish({ text: "same session" });
  return finish({ text: "ok" });
});
faux.setResponses(responses);

process.env["M3_ALLOWED"] = "allowed";
process.env["M3_SECRET"] = "host-only";

const host = await openHost({
  database,
  workflows: [m3],
  agents: [assistant],
  environments: { local: localEnvironment({ env: ["M3_ALLOWED"] }) },
  models: model,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 2 },
  onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
});

let runId: RunId | undefined;
try {
  const run = await host.runs.start(m3, "M3-1", { id: "M3-1" });
  runId = run.id;
  const done = await completed(host.runs, run.id, "the M3 run");
  console.log("result:", JSON.stringify(done.result));

  const sessions = await host.runs.sessions(run.id);
  if (sessions === undefined) throw new Error("The sessions of the M3 run were not found");
  console.log("sessions:");
  for (const group of sessions.groups) {
    for (const session of group.sessions) {
      console.log(
        `  run ${group.runId} ${session.session} agent=${String(session.agent)} ` +
          `model=${session.model === null ? "-" : `${session.model.provider}/${session.model.modelId}`} ` +
          `thinking=${String(session.thinking)} tools=[${session.tools.join(", ")}] ` +
          `environment=${JSON.stringify(session.environment)} tags=${JSON.stringify(session.tags)}`,
      );
    }
  }

  const execution = await host.runs.execution(run.id);
  const agents = execution?.runs[0]?.operations.filter((operation) => operation.kind === "agent") ?? [];
  console.log("agent operations:", agents.map((operation) => `${operation.key} agent=${String(operation.agent)}`).join(", "));
} finally {
  try {
    await host.close();
  } finally {
    delete process.env["M3_ALLOWED"];
    delete process.env["M3_SECRET"];
    await cleanup(database);
    await rm(workDir, { recursive: true, force: true });
  }
}

function finish(value: JsonValue) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    if (run?.status === "failed") throw new Error(`The run failed: ${run.error ?? "unknown error"}`);
    return run?.status === "completed" ? run : undefined;
  });
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}

function toolResultText(context: TranscriptContext, name: string): string {
  for (let index = context.messages.length - 1; index >= 0; index--) {
    const message = context.messages[index];
    if (message?.role === "toolResult" && message.toolName === name) return contentText(message.content);
  }
  return "";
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

async function cleanup(path: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${path}${suffix}`, { force: true });
  }
}
