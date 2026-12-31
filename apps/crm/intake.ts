// Intake: one schedule offers every lead with open work; the lead workflow does the rest inside one execution.
import { defineSchedule } from "../../src/index.ts";
import { RESEARCH_STAGES, TWENTY } from "./config.ts";
import { crmLead } from "./lead.ts";
import { researchActive, researchAttempts, researchEveryMs } from "./settings.ts";
import { listOpenLeads } from "./twenty/work-items.ts";

/** One run per company and per person's decision: the same key until a stop signal of the company is decided. */
export const lead = defineSchedule({
  name: "crm-lead",
  everyMs: researchEveryMs,
  timeoutMs: 120_000,
  maxActive: researchActive,
  groupLimit: 1,
  poll: async ({ signal }) => {
    const leads = await listOpenLeads(TWENTY, { stages: RESEARCH_STAGES, maxAttempts: researchAttempts.get() }, signal);
    return leads.map((item) => ({
      workflow: crmLead,
      key: `lead:${item.companyId}:${item.decided}`,
      input: { companyId: item.companyId, name: item.name },
      group: item.companyId,
      tags: { company: item.companyId, lead: item.name },
    }));
  },
});
