// Example 11: Docker workspaces, two sessions in one workspace, an isolated second workspace, MCP servers inside and
// outside the container, copyIn and copyOut, and cleanup. It needs Docker and the node:24 image; without them it says
// so and exits 0.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineWorkflow,
  dockerEnvironment,
  mcpStdio,
  openHost,
  type RunId,
  type RunInfo,
  type Runs,
} from "../src/index.ts";

const Text = obj({ text: str() });
const image = process.env["M6_DOCKER_IMAGE"] ?? "node:24";
const dataDir = join(import.meta.dirname, "..", "data");
const workDir = join(dataDir, "m6", "example11");
const database = join(workDir, "example-11.sqlite");
const lockFile = join(workDir, "mcp.lock.json");
const resultFile = join(workDir, "result.txt");
const containerServer = join(import.meta.dirname, "mcp-servers", "echo.mjs");

console.log(`Example 11: Docker environments and MCP servers (image ${image})`);

const probe = dockerEnvironment({ images: [image], network: "none" });
const unavailable = await probe.check(
  { kind: "docker", image, workspace: "main" },
  // A check has no database and execution; it only asks Docker and the image list.
  { databaseId: "example-11-check", executionId: 1, conversationId: 1 as never }, // a check has no conversation
);
if (unavailable !== undefined) {
  console.log(`Skipping example 11: ${unavailable}`);
  process.exit(0);
}

await cleanup();
await mkdir(workDir, { recursive: true });
await writeFile(lockFile, `${JSON.stringify(lock(), null, 2)}\n`);

const mcp = {
  lock: lockFile,
  servers: {
    container: mcpStdio({
      environment: "docker",
      image,
      command: ["node", "/workspace/mcp/echo.mjs", "container"],
    }),
    host: mcpStdio({
      environment: "host",
      command: [process.execPath, containerServer, "host"],
      env: {},
    }),
  },
};

const worker = defineAgent({
  name: "worker",
  instructions: "You are example 11. Use the tools, then finish.",
  environmentTools: ["read", "write", "edit", "bash"],
  mcp: { container: ["echo"], host: ["echo"] },
  maxTurns: 30,
});

const dockerWork = defineWorkflow({
  name: "m6-docker",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    await ctx.step("install-mcp", async ({ workspace }) => {
      const w = await workspace({ kind: "docker", image, workspace: "main" });
      await w.copyIn(containerServer, "/workspace/mcp/echo.mjs");
      return null;
    });

    const first = await ctx.agent("first", {
      agent: "worker",
      prompt: "[write] write a file in the workspace and show its folder",
      schema: Text,
      session: "main",
      environment: { kind: "docker", image, workspace: "main" },
    });
    const second = await ctx.agent("second", {
      agent: "worker",
      prompt: "[read] read the file the first step wrote",
      schema: Text,
      session: "main",
      environment: { kind: "docker", image, workspace: "main" },
    });
    const other = await ctx.agent("other", {
      agent: "worker",
      prompt: "[other] can this workspace read the other one's file?",
      schema: Text,
      session: "other",
      environment: { kind: "docker", image, workspace: "other" },
    });
    const echoed = await ctx.agent("mcp", {
      agent: "worker",
      prompt: "[mcp] call the MCP server in the container and the one on the host",
      schema: Text,
      session: "mcp",
      environment: { kind: "docker", image, workspace: "main" },
    });

    await ctx.step("copy-out", async ({ workspace }) => {
      const w = await workspace({ kind: "docker", image, workspace: "main" });
      await w.copyOut("/workspace/nested/a.txt", resultFile);
      return null;
    });
    return { first: first.text, second: second.text, other: other.text, mcp: echoed.text };
  },
});

const model = createModels();
const faux = fauxProvider();
model.setProvider(faux.provider);
const responses: FauxResponseStep[] = Array.from({ length: 100 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  const last = context.messages.at(-1);
  const tool = last?.role === "toolResult" ? last : undefined;
  await delay(10);

  if (prompt.includes("[write]")) {
    if (tool?.toolName === "bash") return finish({ text: contentText(tool.content) });
    return fauxAssistantMessage(
      fauxToolCall("bash", {
        command: "mkdir -p nested; printf 'from-first' > nested/a.txt; printf '%s|%s' \"${M6_SECRET:-missing}\" \"$PWD\"",
      }),
      { stopReason: "toolUse" },
    );
  }
  if (prompt.includes("[read]")) {
    if (tool?.toolName === "read") return finish({ text: contentText(tool.content) });
    return fauxAssistantMessage(fauxToolCall("read", { path: "nested/a.txt" }), { stopReason: "toolUse" });
  }
  if (prompt.includes("[other]")) {
    if (tool?.toolName === "read") return finish({ text: tool.isError ? "missing" : contentText(tool.content) });
    return fauxAssistantMessage(fauxToolCall("read", { path: "nested/a.txt" }), { stopReason: "toolUse" });
  }
  if (prompt.includes("[mcp]")) {
    if (tool?.toolName === "mcp__container__echo") {
      return fauxAssistantMessage(
        fauxToolCall("mcp__host__echo", { text: contentText(tool.content) }),
        { stopReason: "toolUse" },
      );
    }
    if (tool?.toolName === "mcp__host__echo") return finish({ text: contentText(tool.content) });
    return fauxAssistantMessage(
      fauxToolCall("mcp__container__echo", { text: "from-container" }),
      { stopReason: "toolUse" },
    );
  }
  return finish({ text: "ok" });
});
faux.setResponses(responses);

process.env["M6_SECRET"] = "must-not-reach-the-container";
const host = await openHost({
  database,
  workflows: [dockerWork],
  agents: [worker],
  environments: { docker: dockerEnvironment({ images: [image], network: "none", keepDays: 0 }) },
  mcp,
  models: model,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 3 },
  onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
});

let runId: RunId | undefined;
try {
  const run = await host.runs.start(dockerWork, "M6-1", { id: "M6-1" });
  runId = run.id;
  const done = await completed(host.runs, run.id, "the M6 run");
  console.log("result:", JSON.stringify(done.result));
  const result = JSON.parse(JSON.stringify(done.result)) as { first: string; second: string; other: string; mcp: string }; // the workflow schema fixes this shape
  if (!result.first.includes("missing") || !result.first.includes("/workspace")) {
    throw new Error(`The first workspace did not hide the host variable: ${result.first}`);
  }
  if (result.second !== "from-first") throw new Error(`The second step did not see the file: ${result.second}`);
  if (result.other !== "missing") throw new Error(`The second workspace saw the first one's file: ${result.other}`);
  if (!result.mcp.startsWith("host:container:from-container:cwd=/workspace")) {
    throw new Error(`MCP tools did not run in both places: ${result.mcp}`);
  }
  const copied = await readFile(resultFile, "utf8");
  if (copied !== "from-first") throw new Error(`copyOut gave ${JSON.stringify(copied)}`);

  const sessions = await host.runs.sessions(run.id);
  console.log("sessions:");
  for (const group of sessions?.groups ?? []) {
    for (const session of group.sessions) {
      console.log(
        `  ${session.session} workspace=${workspaceOf(session.environment) ?? "-"} tools=[${session.tools.join(", ")}]`,
      );
    }
  }
  console.log("workspaces before removal:", JSON.stringify(await host.workspaces()));
  console.log("remove:", JSON.stringify(await host.removeWorkspaces(run.id)));
  console.log("workspaces after removal:", JSON.stringify(await host.workspaces()));
} finally {
  try {
    if (runId !== undefined) await host.removeWorkspaces(runId);
  } finally {
    await host.close();
    delete process.env["M6_SECRET"];
    await cleanup();
  }
}

function lock(): JsonValue {
  const tools = [
    {
      name: "echo",
      description: "Echo text from the container MCP server and name its working directory.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
    },
  ];
  return {
    version: 1,
    servers: {
      container: { tools },
      host: {
        tools: [
          {
            ...tools[0],
            description: "Echo text from the host MCP server and name its working directory.",
          },
        ],
      },
    },
  };
}

function workspaceOf(environment: JsonValue): string | undefined {
  return typeof environment === "object" && environment !== null && !Array.isArray(environment) &&
    typeof environment["workspace"] === "string"
    ? environment["workspace"]
    : undefined;
}

function finish(value: JsonValue) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    if (run?.status === "failed") throw new Error(`The run failed: ${run.error ?? "unknown error"}`);
    return run?.status === "completed" ? run : undefined;
  }, 120_000);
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
    await delay(20);
  }
}

async function cleanup(): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${database}${suffix}`, { force: true });
  }
  await rm(resultFile, { force: true });
  await rm(lockFile, { force: true });
  await rm(workDir, { recursive: true, force: true });
}
