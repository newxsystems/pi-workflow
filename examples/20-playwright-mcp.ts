// Example 20: an app for `serve` with the web UI, the real model opencode-go/deepseek-v4.1-flash and the Playwright MCP
// server on the host. Start a run with `start`; the session screen then shows each MCP call as it happens.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { obj, str } from "@earendil-works/pi-schema";
import { defineAgent, defineApp, defineWorkflow, mcpStdio, openModels } from "../src/index.ts";
import { webUi } from "../ui/index.ts";

const model = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" } as const;
const Text = obj({ text: str() });
const workDir = join(import.meta.dirname, "..", "data", "example-20");
const mcpDir = join(workDir, "mcp");

// The server starts in this folder, so Playwright's page snapshots land under data/ rather than the repository root.
mkdirSync(mcpDir, { recursive: true });

const browser = defineAgent({
  name: "browser",
  model,
  instructions: "do what user asks",
  // Named one by one: the lock holds all 25 Playwright tools, and the model is offered only these eleven.
  mcp: {
    playwright: [
      "browser_click",
      "browser_close",
      "browser_console_messages",
      "browser_drag",
      "browser_drop",
      "browser_emulate_media",
      "browser_evaluate",
      "browser_file_upload",
      "browser_fill_form",
      "browser_find",
      "browser_handle_dialog",
    ],
  },
  maxTurns: 40,
});

const ask = defineWorkflow({
  name: "ask",
  version: 1,
  input: obj({ question: str() }),
  async run(ctx, input) {
    const answer = await ctx.agent("ask", {
      agent: "browser",
      prompt: input.question,
      schema: Text,
      session: "browser",
    });
    return { text: answer.text };
  },
});

console.log("Example 20: the web UI, the real model opencode-go/deepseek-v4.1-flash and the Playwright MCP server");
console.log("  node src/cli.ts mcp pull examples/20-playwright-mcp.ts");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts serve examples/20-playwright-mcp.ts");
console.log(
  "  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts start ask Q-1 '{\"question\":\"Which MCP tools do you have?\"}' --url http://127.0.0.1:8793",
);

export default defineApp({
  database: join(workDir, "example-20.sqlite"),
  workflows: [ask],
  agents: [browser],
  mcp: {
    lock: join(mcpDir, "mcp.lock.json"),
    servers: {
      playwright: mcpStdio({
        environment: "host",
        command: ["npx", "-y", "@playwright/mcp@0.0.86", "--headless", "--isolated"],
        cwd: mcpDir,
      }),
    },
  },
  models: openModels(),
  defaultModel: model,
  limits: { agents: 1 },
  http: { port: 8793, hostname: "127.0.0.1" },
  ui: webUi(),
});
