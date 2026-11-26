// Intake: one schedule offers every lead with open work; the lead workflow does the rest inside one execution.
import { defineSchedule } from "../../src/index.ts";
import { MAX_ATTEMPTS, MAX_EXECUTIONS, RESEARCH_STAGES, TWENTY } from "./config.ts";
import { crmLead } from "./lead.ts";
import { listOpenLeads } from "./twenty/work-items.ts";

const WORK = { stages: RESEARCH_STAGES, maxAttempts: MAX_ATTEMPTS } as const;

/** One run per company and per person's decision: the same key until a stop signal of the company is decided. */
export const lead = defineSchedule({
  name: "crm-lead",
  everyMs: 60_000,
  timeoutMs: 120_000,
  maxActive: MAX_EXECUTIONS,
  groupLimit: 1,
  poll: async ({ signal }) => {
    const leads = await listOpenLeads(TWENTY, WORK, signal);
    return leads.map((item) => ({
      workflow: crmLead,
      key: `lead:${item.companyId}:${item.decided}`,
      input: { companyId: item.companyId, name: item.name },
      group: item.companyId,
      tags: { company: item.companyId, lead: item.name },
    }));
  },
});
