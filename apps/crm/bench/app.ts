// The benchmark app: only the lead research, so no harvest or outreach runs beside it. `bench/run.ts` starts it.
import { defineApp, dockerEnvironment } from "../../../src/index.ts";
import { webUi } from "../../../ui/index.ts";
import { RESEARCH_AGENTS } from "../agents.ts";
import { DATABASE, MAX_AGENTS, MODELS, PORT, RESEARCH_IMAGE } from "../config.ts";
import { lead } from "../intake.ts";
import { crmLead } from "../lead.ts";
import { skipWhenLimited } from "../model-limit.ts";
import { researchModel, SETTINGS } from "../settings.ts";
import { crmResearch } from "../workflow.ts";

export default defineApp({
  database: DATABASE,
  workflows: [crmLead, crmResearch],
  agents: [...RESEARCH_AGENTS],
  // The production host's own container limits.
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
  schedules: [skipWhenLimited(lead)],
  settings: SETTINGS,
  codemode: {},
  models: MODELS,
  defaultModel: researchModel,
  limits: { agents: MAX_AGENTS },
  http: { port: PORT },
  ui: webUi(),
});
