// The benchmark app: only the lead research, so no harvest or outreach runs beside it. `bench/run.ts` starts it.
import { defineApp, dockerEnvironment } from "../../../src/index.ts";
import { webUi } from "../../../ui/index.ts";
import { RESEARCH_AGENTS } from "../agents.ts";
import { DATABASE, MAX_EXECUTIONS, MODELS, PORT, RESEARCH_IMAGE, RESEARCH_MODEL } from "../config.ts";
import { lead } from "../intake.ts";
import { crmLead } from "../lead.ts";
import { skipWhenLimited } from "../model-limit.ts";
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
  codemode: {},
  models: MODELS,
  defaultModel: RESEARCH_MODEL,
  limits: { agents: MAX_EXECUTIONS },
  http: { port: PORT },
  ui: webUi(),
});
