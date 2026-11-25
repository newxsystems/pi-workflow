// The CRM app: open it with `node src/cli.ts serve apps/crm/app.ts`.
import { mkdir } from "node:fs/promises";
import { defineApp, dockerEnvironment, openModels } from "../../src/index.ts";
import { webUi } from "../../ui/index.ts";
import { RESEARCH_AGENTS } from "./agents.ts";
import { DATA_DIR, DATABASE, MAX_AGENTS, PORT, RESEARCH_IMAGE, RESEARCH_MODEL } from "./config.ts";
import { intake } from "./intake.ts";
import { crmResearch } from "./workflow.ts";

await mkdir(DATA_DIR, { recursive: true });

export default defineApp({
  database: DATABASE,
  workflows: [crmResearch],
  agents: RESEARCH_AGENTS,
  environments: {
    docker: dockerEnvironment({
      images: [RESEARCH_IMAGE],
      network: "internet",
      memoryMb: 4_096,
      cpus: 2,
      pids: 512,
      user: "1000:1000",
      maxContainers: 10,
      keepDays: 7,
    }),
  },
  schedules: [intake],
  models: openModels(),
  defaultModel: RESEARCH_MODEL,
  limits: { agents: MAX_AGENTS },
  http: { port: PORT, hostname: "127.0.0.1" },
  ui: webUi(),
});
