// Example 21: code mode. The same Playwright MCP server as example 20, but its tools are not offered to the model:
// a script calls them, and the session screen shows each nested call while the script runs.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { obj, str } from "@earendil-works/pi-schema";
import { defineAgent, defineApp, defineWorkflow, mcpStdio, openModels } from "../src/index.ts";
import { webUi } from "../ui/index.ts";

const model = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" } as const;
const Text = obj({ text: str() });
const workDir = join(import.meta.dirname, "..", "data", "example-21");
const mcpDir = join(workDir, "mcp");

// The server starts in this folder, so Playwright's page snapshots land under data/ rather than the repository root.
mkdirSync(mcpDir, { recursive: true });

const browser = defineAgent({
  name: "browser",
  model,
  instructions: "do what user asks",
  mcp: { playwright: "*" },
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

console.log("Example 21: code mode, the real model opencode-go/deepseek-v4.1-flash and the Playwright MCP server");
console.log("  node src/cli.ts mcp pull examples/21-codemode.ts");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts serve examples/21-codemode.ts");
console.log(
  "  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts start ask Q-1 '{\"question\":\"Open data:text/html,<h1>hello</h1> and tell me the heading.\"}' --url http://127.0.0.1:8794",
);

export default defineApp({
  database: join(workDir, "example-21.sqlite"),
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
  // Code mode on: the MCP tools above belong to scripts, not to the prompt.
  codemode: {},
  models: openModels(),
  defaultModel: model,
  limits: { agents: 1 },
  http: { port: 8794, hostname: "127.0.0.1" },
  ui: webUi(),
});
