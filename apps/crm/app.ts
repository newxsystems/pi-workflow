// The CRM app: open it with `node src/cli.ts serve apps/crm/app.ts`.
import { mkdir } from "node:fs/promises";
import { defineApp, dockerEnvironment } from "../../src/index.ts";
import { webUi } from "../../ui/index.ts";
import { firstReviewer, firstWriter, formFiller, outreachReviewer, outreachWriter, RESEARCH_AGENTS } from "./agents.ts";
import { DATA_DIR, DATABASE, MAX_AGENTS, MODELS, PORT, RESEARCH_IMAGE, RESEARCH_MODEL, SKIP_PEAK_HOURS } from "./config.ts";
import { lead } from "./intake.ts";
import { formIntake } from "./outreach/form-schedule.ts";
import { writeIntake } from "./outreach/write-schedule.ts";
import { outreachForm } from "./outreach/form.ts";
import { outreachWrite } from "./outreach/write.ts";
import { crmLead } from "./lead.ts";
import { skipWhenLimited } from "./model-limit.ts";
import { skipPeakHours } from "./peak-hours.ts";
import { crmResearch } from "./workflow.ts";

await mkdir(DATA_DIR, { recursive: true });

export default defineApp({
  database: DATABASE,
  workflows: [crmLead, crmResearch, outreachForm, outreachWrite],
  agents: [...RESEARCH_AGENTS, formFiller, outreachWriter, outreachReviewer, firstWriter, firstReviewer],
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
  schedules: [lead, formIntake, writeIntake].map((schedule) => skipWhenLimited(skipPeakHours(schedule, SKIP_PEAK_HOURS))),
  models: MODELS,
  defaultModel: RESEARCH_MODEL,
  limits: { agents: MAX_AGENTS },
  http: { port: PORT, hostname: "127.0.0.1" },
  ui: webUi(),
});
