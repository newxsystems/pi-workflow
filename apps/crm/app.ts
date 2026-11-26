// The CRM app: open it with `node src/cli.ts serve apps/crm/app.ts`.
import { mkdir } from "node:fs/promises";
import { defineApp, dockerEnvironment, openModels } from "../../src/index.ts";
import { webUi } from "../../ui/index.ts";
import { formFiller, outreachReviewer, outreachWriter, RESEARCH_AGENTS } from "./agents.ts";
import { DATA_DIR, DATABASE, MAX_EXECUTIONS, PORT, RESEARCH_IMAGE, RESEARCH_MODEL } from "./config.ts";
import { lead } from "./intake.ts";
import { formIntake } from "./outreach/form-schedule.ts";
import { writeIntake } from "./outreach/write-schedule.ts";
import { outreachForm } from "./outreach/form.ts";
import { outreachWrite } from "./outreach/write.ts";
import { crmLead } from "./lead.ts";
import { crmResearch } from "./workflow.ts";

await mkdir(DATA_DIR, { recursive: true });

export default defineApp({
  database: DATABASE,
  workflows: [crmLead, crmResearch, outreachForm, outreachWrite],
  agents: [...RESEARCH_AGENTS, formFiller, outreachWriter, outreachReviewer],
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
  schedules: [lead, formIntake, writeIntake],
  models: openModels(),
  defaultModel: RESEARCH_MODEL,
  limits: { agents: MAX_EXECUTIONS },
  http: { port: PORT, hostname: "127.0.0.1" },
  ui: webUi(),
});
