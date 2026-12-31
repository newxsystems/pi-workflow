// The CRM app: open it with `node src/cli.ts serve apps/crm/app.ts`.
import { mkdir } from "node:fs/promises";
import { defineApp, dockerEnvironment } from "../../src/index.ts";
import { webUi } from "../../ui/index.ts";
import { firstReviewer, firstWriter, formFiller, harvester, outreachReviewer, outreachWriter, RESEARCH_AGENTS } from "./agents.ts";
import { DATA_DIR, DATABASE, MAX_AGENTS, MODELS, PORT, RESEARCH_IMAGE } from "./config.ts";
import { harvestMapRoute } from "./harvest/map.ts";
import { harvest } from "./harvest/schedule.ts";
import { crmHarvest } from "./harvest/workflow.ts";
import { lead } from "./intake.ts";
import { formIntake } from "./outreach/form-schedule.ts";
import { outreachForm } from "./outreach/form.ts";
import { writeIntake } from "./outreach/write-schedule.ts";
import { outreachWrite } from "./outreach/write.ts";
import { crmLead } from "./lead.ts";
import { skipWhenLimited } from "./model-limit.ts";
import { skipPeakHours } from "./peak-hours.ts";
import { researchModel, SETTINGS } from "./settings.ts";
import { supervisor } from "./supervisor.ts";
import { crmResearch } from "./workflow.ts";

const { workflows, agents, webhooks } = supervisor();

await mkdir(DATA_DIR, { recursive: true });

export default defineApp({
  database: DATABASE,
  workflows: [crmLead, crmResearch, outreachForm, outreachWrite, crmHarvest, ...workflows],
  agents: [...RESEARCH_AGENTS, formFiller, outreachWriter, outreachReviewer, firstWriter, firstReviewer, harvester, ...agents],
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
  // The two outreach schedules start nothing while the setting `outreach.on` is off, as it is unless a person changes it.
  // The harvest always runs and ignores DeepSeek's peak prices; code mode is on for the whole host.
  schedules: [
    ...[lead, formIntake, writeIntake].map((schedule) => skipWhenLimited(skipPeakHours(schedule))),
    skipWhenLimited(harvest),
  ],
  settings: SETTINGS,
  webhooks,
  codemode: {},
  models: MODELS,
  defaultModel: researchModel,
  limits: { agents: MAX_AGENTS },
  http: { port: PORT, hostname: "0.0.0.0" },
  routes: [harvestMapRoute()],
  ui: webUi(),
});
