// The CRM app: open it with `node src/cli.ts serve apps/crm/app.ts`.
import { mkdir } from "node:fs/promises";
import { defineApp, dockerEnvironment } from "../../src/index.ts";
import { webUi } from "../../ui/index.ts";
import { firstReviewer, firstWriter, formFiller, harvester, outreachReviewer, outreachWriter, RESEARCH_AGENTS } from "./agents.ts";
import { DATA_DIR, DATABASE, MAX_AGENTS, MODELS, PORT, RESEARCH_IMAGE, RESEARCH_MODEL, SKIP_PEAK_HOURS } from "./config.ts";
import { harvestMapRoute } from "./harvest/map.ts";
import { harvest } from "./harvest/schedule.ts";
import { crmHarvest } from "./harvest/workflow.ts";
import { lead } from "./intake.ts";
import { outreachForm } from "./outreach/form.ts";
import { outreachWrite } from "./outreach/write.ts";
import { crmLead } from "./lead.ts";
import { skipWhenLimited } from "./model-limit.ts";
import { skipPeakHours } from "./peak-hours.ts";
import { crmResearch } from "./workflow.ts";

await mkdir(DATA_DIR, { recursive: true });

export default defineApp({
  database: DATABASE,
  workflows: [crmLead, crmResearch, outreachForm, outreachWrite, crmHarvest],
  agents: [...RESEARCH_AGENTS, formFiller, outreachWriter, outreachReviewer, firstWriter, firstReviewer, harvester],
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
  // Outreach is paused (owner, 2026-12-26): the schedules that submit contact forms (`outreach/form-schedule.ts`) and
  // write messages, follow-ups included (`outreach/write-schedule.ts`), are left out, so neither starts by itself.
  // Add `formIntake` and `writeIntake` back next to `lead` to resume them.
  // The harvest always runs and ignores DeepSeek's peak prices; code mode is on for the whole host.
  schedules: [
    ...[lead].map((schedule) => skipWhenLimited(skipPeakHours(schedule, SKIP_PEAK_HOURS))),
    skipWhenLimited(harvest),
  ],
  codemode: {},
  models: MODELS,
  defaultModel: RESEARCH_MODEL,
  limits: { agents: MAX_AGENTS },
  http: { port: PORT, hostname: "0.0.0.0" },
  routes: [harvestMapRoute()],
  ui: webUi(),
});
