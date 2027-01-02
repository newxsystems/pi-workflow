// The personal app: open it with `node src/cli.ts serve apps/personal/app.ts`.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { defineApp, dockerEnvironment } from "../../src/index.ts";
import { webUi } from "../../ui/index.ts";
import { assistant } from "./assistant.ts";
import { DATABASE, MAX_AGENTS, MODELS, PORT, WORKSPACE_IMAGE } from "./config.ts";
import { MCP } from "./mcp.ts";
import { assistantModel, SETTINGS } from "./settings.ts";

const { workflows, agents, webhooks } = assistant();

await mkdir(dirname(DATABASE), { recursive: true });

export default defineApp({
  database: DATABASE,
  workflows: [...workflows],
  agents: [...agents],
  environments: {
    docker: dockerEnvironment({
      images: [WORKSPACE_IMAGE],
      network: "internet",
      memoryMb: 4_096,
      cpus: 2,
      pids: 512,
      user: "1000:1000",
      maxContainers: 6,
      keepDays: 7,
    }),
  },
  schedules: [],
  settings: SETTINGS,
  webhooks: [...webhooks],
  mcp: MCP,
  // Low inlineBudget avoids duplicating native host tool schemas inside <codemode> while still deferring MCP tools.
  codemode: { inlineBudget: 500 },
  models: MODELS,
  defaultModel: assistantModel,
  limits: { agents: MAX_AGENTS },
  http: { port: PORT, hostname: "0.0.0.0" },
  ui: webUi(),
});
