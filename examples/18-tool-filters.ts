// Example 18: per-step tool filters. One agent definition lists every tool; each step narrows that set with wildcard
// patterns, and the model is offered only what survives. Scripted model and a local MCP server, no network; the
// workspace folder lives outside this repository.
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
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
  localEnvironment,
  mcpStdio,
  openHost,
  serveHttp,
  type Host,
  type HttpServer,
  type RunId,
  type RunInfo,
  type Runs,
} from "../src/index.ts";

const Text = obj({ text: str() });
const TOKEN = "example-18-token";
const runCli = promisify(execFile);
const dataDir = join(import.meta.dirname, "..", "data");
const workDir = join(dataDir, "example-18");
const database = join(workDir, "example-18.sqlite");
const lockFile = join(workDir, "mcp.lock.json");
const echoServer = join(import.meta.dirname, "mcp-servers", "echo.mjs");
// Outside this repository, as every example's workspace is.
const workspaceDir = join(tmpdir(), "pi-workflows-example-18");
const LOCAL = { kind: "local", cwd: workspaceDir } as const;

console.log("Example 18: per-step tool filters");

/** One of the agent's three host tools; every step's filter names some of them. */
function hostTool(name: string, description: string) {
  return defineTool({
    name,
    description,
    parameters: obj({}),
    async execute() {
      return { output: [{ type: "text", text: `${name} ran` }] };
    },
  });
}

const worker = defineAgent({
  name: "worker",
  instructions: "You are example 18. Answer through finish.",
  tools: [
    hostTool("do_lookup", "Look something up"),
    hostTool("do_calc", "Calculate something"),
    hostTool("do_report", "Write a report"),
  ],
  environmentTools: ["read", "write", "bash"],
  reminders: true,
  mcp: { echo: ["echo"] },
  maxTurns: 20,
});

const filtered = defineWorkflow({
  name: "mt1-filtered",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    const first = await ctx.agent("first", {
      agent: "worker",
      session: "main",
      prompt: `[first] ${input.id}`,
      schema: Text,
      environment: LOCAL,
      tools: ["do_*", "read", "write"],
    });
    // A pause so the example can read what the first step was offered before the second replaces it.
    await ctx.waitFor("hold-1");
    const second = await ctx.agent("second", {
      agent: "worker",
      session: "main",
      prompt: `[second] ${input.id}`,
      schema: Text,
      environment: LOCAL,
      tools: [],
      mcp: [],
    });
    await ctx.waitFor("hold-2");
    const third = await ctx.agent("third", {
      agent: "worker",
      session: "main",
      prompt: `[third] ${input.id}`,
      schema: Text,
      environment: LOCAL,
      tools: ["read*", "twenty_*"],
      mcp: ["echo.*"],
    });
    return { first: first.text, second: second.text, third: third.text };
  },
});

/** A step whose filter names a tool with a space: refused when the step is requested. */
const refusedTools = defineWorkflow({
  name: "mt1-refused-tools",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.agent("bad", { agent: "worker", prompt: `[bad] ${input.id}`, schema: Text, tools: ["read", "two words"] });
    return null;
  },
});

/** An MCP entry without a server is malformed too. */
const refusedMcp = defineWorkflow({
  name: "mt1-refused-mcp",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    await ctx.agent("bad", { agent: "worker", prompt: `[bad] ${input.id}`, schema: Text, mcp: ["github"] });
    return null;
  },
});

const model = createModels();
const faux = fauxProvider();
model.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 20 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  await delay(10);
  if (prompt.includes("[first]")) return finish({ text: "first step" });
  if (prompt.includes("[second]")) return finish({ text: "second step" });
  if (prompt.includes("[third]")) return finish({ text: "third step" });
  return finish({ text: "ok" });
});
faux.setResponses(responses);

await cleanup();
await mkdir(workDir, { recursive: true });
await mkdir(workspaceDir, { recursive: true });
await writeFile(lockFile, `${JSON.stringify(lock(), null, 2)}\n`);

let host: Host | undefined;
let server: HttpServer | undefined;
try {
  const opened = await openHost({
    database,
    workflows: [filtered, refusedTools, refusedMcp],
    agents: [worker],
    environments: { local: localEnvironment() },
    mcp: {
      lock: lockFile,
      servers: { echo: mcpStdio({ environment: "host", command: [process.execPath, echoServer, "host"], env: {} }) },
    },
    models: model,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 1 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });
  host = opened;
  server = await serveHttp(opened, { port: 0, token: TOKEN });

  // 1. Two steps of one session, each with its own filter: the offered set is read between them.
  const run = await opened.runs.start(filtered, "MT1-1", { id: "MT1-1" });
  await operationDone(opened.runs, run.id, "first");
  const first = await offered(opened, run.id);
  console.log(`first step: tools=[${first.join(", ")}]`);
  expectNames("the first step", first, ["do_lookup", "do_calc", "do_report", "read", "write", "finish", "give_up", "mcp__echo__echo"]);

  console.log(`deliver hold-1: ${(await opened.runs.deliver(run.id, "hold-1", null)).result}`);
  await operationDone(opened.runs, run.id, "second");
  const second = await offered(opened, run.id);
  console.log(`second step (tools and mcp both []): tools=[${second.join(", ")}]`);
  expectNames("the second step", second, ["finish", "give_up"]);

  console.log(`deliver hold-2: ${(await opened.runs.deliver(run.id, "hold-2", null)).result}`);
  const done = await completed(opened.runs, run.id, "the filtered run");
  console.log(`result: ${JSON.stringify(done.result)}`);
  const third = await offered(opened, run.id);
  console.log(`third step (read*, twenty_*, echo.*): tools=[${third.join(", ")}]`);
  expectNames("the third step", third, ["read", "finish", "give_up", "mcp__echo__echo"]);

  // 2. The operation records carry the filters, and the unmatched entry reaches `show`.
  const execution = await opened.runs.execution(run.id);
  const agents = execution?.runs[0]?.operations.filter((operation) => operation.kind === "agent") ?? [];
  for (const operation of agents) console.log(`operation ${operation.key}: filter=${JSON.stringify(operation.filter)}`);
  const thirdOp = agents.find((operation) => operation.key === "third");
  if (thirdOp?.filter?.unmatched.join(",") !== "twenty_*") {
    throw new Error(`The third step's unmatched entries are ${JSON.stringify(thirdOp?.filter?.unmatched)}`);
  }
  if (thirdOp.filter.mcp?.join(",") !== "echo.*") throw new Error("The third step's mcp filter is not stored");
  const shown = await showExecution(server, run.id);
  const filterLine = shown.split("\n").find((line) => line.includes("third") && line.includes("filter="));
  console.log(`show: ${filterLine?.trim() ?? "no filter line"}`);
  if (filterLine === undefined || !filterLine.includes("unmatched=[twenty_*]")) {
    throw new Error("show did not print the unmatched entry");
  }

  // 3. A malformed entry refuses the step it is requested in, naming the entry; no operation is created.
  for (const [workflow, expected] of [
    [refusedTools, '"two words"'],
    [refusedMcp, '"github"'],
  ] as const) {
    const bad = await opened.runs.start(workflow, `MT1-bad-${workflow.name}`, { id: `bad-${workflow.name}` });
    const failed = await until("the refused run", async () => {
      const info = await opened.runs.get(bad.id);
      return info?.status === "failed" ? info : undefined;
    });
    const error = failed.error ?? "no error";
    console.log(`refused ${workflow.name}: ${error}`);
    if (!error.includes(expected)) {
      throw new Error(`${workflow.name} was not refused naming ${expected}`);
    }
  }
} finally {
  try {
    await server?.close();
  } finally {
    await host?.close();
    await cleanup();
  }
}

/** The names the session was last offered. */
async function offered(current: Host, id: RunId): Promise<string[]> {
  const sessions = await current.runs.sessions(id);
  const session = sessions?.groups[0]?.sessions.find((candidate) => candidate.session === "main");
  if (session === undefined) throw new Error("The main session was not found");
  return session.tools;
}

function expectNames(what: string, found: readonly string[], expected: readonly string[]): void {
  const left = [...found].sort().join(",");
  const right = [...expected].sort().join(",");
  if (left !== right) throw new Error(`${what} was offered [${found.join(", ")}], not [${expected.join(", ")}]`);
}

/** The lock `mcp pull` would write for the example's echo server. */
function lock(): JsonValue {
  return {
    version: 1,
    servers: {
      echo: {
        tools: [
          {
            name: "echo",
            description: "Echo text from the host MCP server.",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
              additionalProperties: false,
            },
          },
        ],
      },
    },
  };
}

function finish(value: JsonValue) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}

async function operationDone(runs: Runs, id: RunId, key: string): Promise<void> {
  await until(`operation ${key} to end`, async () => {
    const execution = await runs.execution(id);
    const operation = execution?.runs[0]?.operations.find((candidate) => candidate.key === key);
    return operation !== undefined && operation.status !== "running" && operation.status !== "waiting"
      ? operation
      : undefined;
  });
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    if (run?.status === "failed") throw new Error(`${what} failed: ${run.error ?? "no error"}`);
    return run?.status === "completed" ? run : undefined;
  });
}

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 20_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(10);
  }
}

/** The CLI's `show`, through the HTTP server: the text a person reads. */
async function showExecution(current: HttpServer, id: RunId): Promise<string> {
  const cli = join(import.meta.dirname, "..", "src", "cli.ts");
  const { stdout } = await runCli(process.execPath, [cli, "show", String(id), "--url", current.url], {
    env: { ...process.env, PI_WORKFLOWS_TOKEN: TOKEN },
  });
  return stdout.trimEnd();
}

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
  await rm(workDir, { recursive: true, force: true });
  await rm(workspaceDir, { recursive: true, force: true });
}
