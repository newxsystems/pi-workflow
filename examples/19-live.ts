// Example 19: a live app on the real model opencode-go/deepseek-v4.1-flash (pi's auth.json). Serving it makes no call;
// every run you start is a real, paid model call. Tries reminders, per-step tool filters and checkpoints for branching.
import { appendFile, mkdir } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import { defineAgent, defineApp, defineTool, defineWorkflow, localEnvironment, openModels } from "../src/index.ts";
import { webUi } from "../ui/index.ts";

const model = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" } as const;
const dataDir = join(import.meta.dirname, "..", "data");
const outbox = join(dataDir, "example-19-outbox.jsonl");
const notes = join(dataDir, "example-19-notes.jsonl");
const workspaceDir = join(dataDir, "example-19-workspace");
// The local environment refuses a cwd that does not exist, so the folder is made when the app loads.
mkdirSync(workspaceDir, { recursive: true });

/** Appends one JSON line; the files are the only side effects, so a live run sends nothing outside this machine. */
async function record(file: string, value: Record<string, string>): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await appendFile(file, `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`);
}

const sendEmail = defineTool({
  name: "send_email",
  description: "Send an email. In this example it is written to data/example-19-outbox.jsonl instead of being sent.",
  parameters: obj({ to: str(), subject: str(), body: str() }),
  async execute(args) {
    await record(outbox, { to: args.to, subject: args.subject, body: args.body });
    return { output: [{ type: "text", text: `email to ${args.to} written to the outbox` }] };
  },
});

const saveNote = defineTool({
  name: "save_note",
  description: "Save a short note for later, in data/example-19-notes.jsonl.",
  parameters: obj({ text: str() }),
  async execute(args) {
    await record(notes, { text: args.text });
    return { output: [{ type: "text", text: "note saved" }] };
  },
});

const assistant = defineAgent({
  name: "assistant",
  model,
  thinking: "medium",
  instructions: [
    "You are a helpful assistant running inside a durable workflow.",
    "Use your tools when they help. Emails go to a local outbox file; nothing leaves this machine.",
    "If the task asks you to do something later, set a reminder with remind and end your turn; you will be woken in this",
    "same session when it is due. When you are done, answer through the finish tool.",
  ].join(" "),
  tools: [sendEmail, saveNote],
  environmentTools: ["read", "write", "bash"],
  reminders: true,
  maxTurns: 30,
});

const Answer = obj({ answer: str() });

// One agent step between two checkpoints, so a finished run can be branched from "start" or "after-work".
const live = defineWorkflow({
  name: "live",
  version: 1,
  input: obj({
    prompt: str(),
    /** Narrows the agent's tools for this run, e.g. ["send_email", "*remind*"]; absent means all of them. */
    tools: opt(arr(str())),
    /** Gives the agent read, write and bash in data/example-19-workspace (on this machine, not in a container). */
    workspace: opt(bool()),
  }),
  async run(ctx, input) {
    await ctx.checkpoint("start");
    const result = await ctx.agent("work", {
      agent: "assistant",
      prompt: input.prompt,
      schema: Answer,
      session: "assistant",
      tags: { example: "19" },
      timeoutMs: 30 * 60 * 1000,
      ...(input.tools === undefined ? {} : { tools: input.tools }),
      ...(input.workspace === true ? { environment: { kind: "local", cwd: workspaceDir } } : {}),
    });
    await ctx.checkpoint("after-work");
    return result;
  },
});

console.log("Example 19: live app on opencode-go/deepseek-v4.1-flash, UI and API on http://127.0.0.1:8792");
console.log("  node src/cli.ts start live <key> '{\"prompt\":\"...\"}' --url http://127.0.0.1:8792");

export default defineApp({
  database: join(dataDir, "example-19.sqlite"),
  workflows: [live],
  agents: [assistant],
  environments: { local: localEnvironment() },
  models: openModels(),
  defaultModel: model,
  limits: { agents: 2 },
  http: { port: 8792, hostname: "127.0.0.1" },
  ui: webUi(),
});
