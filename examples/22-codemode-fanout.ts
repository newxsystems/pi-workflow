// Example 22: code mode fanning out. A local MCP server of eight made-up shops with slow lookups; the model writes one
// script that asks every shop at once, and the session screen lists the nested calls, the running ones on top.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { obj, str } from "@earendil-works/pi-schema";
import { defineAgent, defineApp, defineWorkflow, mcpStdio, openModels } from "../src/index.ts";
import { webUi } from "../ui/index.ts";

const model = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" } as const;
const Text = obj({ text: str() });
const workDir = join(import.meta.dirname, "..", "data", "example-22");
const shopsServer = join(import.meta.dirname, "mcp-servers", "shops.mjs");

mkdirSync(workDir, { recursive: true });

const buyer = defineAgent({
  name: "buyer",
  model,
  instructions:
    "You compare shops. Use the codemode tool: one script that finds the shop tools and calls them in parallel " +
    "with Promise.all, rather than one call at a time.",
  mcp: { shops: "*" },
  maxTurns: 20,
});

const compare = defineWorkflow({
  name: "compare",
  version: 1,
  input: obj({ question: str() }),
  async run(ctx, input) {
    const answer = await ctx.agent("compare", {
      agent: "buyer",
      prompt: input.question,
      schema: Text,
      session: "buyer",
    });
    return { text: answer.text };
  },
});

console.log("Example 22: code mode fanning out over a local MCP server, the real model opencode-go/deepseek-v4.1-flash");
console.log("  node src/cli.ts mcp pull examples/22-codemode-fanout.ts");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts serve examples/22-codemode-fanout.ts");
console.log(
  "  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts start compare C-1 '{\"question\":\"Which shop has the lowest total (price + shipping) for a usb-c cable to ZIP 10001? List every shop with its total.\"}' --url http://127.0.0.1:8795",
);

export default defineApp({
  database: join(workDir, "example-22.sqlite"),
  workflows: [compare],
  agents: [buyer],
  mcp: {
    lock: join(workDir, "mcp.lock.json"),
    servers: {
      shops: mcpStdio({ environment: "host", command: [process.execPath, shopsServer], env: {} }),
    },
  },
  // Code mode on: the shop tools are not offered to the model; its script finds them and calls them.
  codemode: {},
  models: openModels(),
  defaultModel: model,
  limits: { agents: 1 },
  http: { port: 8795, hostname: "127.0.0.1" },
  ui: webUi(),
});
