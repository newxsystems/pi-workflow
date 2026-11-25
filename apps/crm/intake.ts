// Intake: every five minutes, one start for each open item that has no run under its key yet.
import { defineSchedule } from "../../src/index.ts";
import { MAX_ATTEMPTS, MAX_OFFERED, RESEARCH_STAGES, TWENTY } from "./config.ts";
import { listOpenWork } from "./twenty/work-items.ts";
import { crmResearch } from "./workflow.ts";

export const intake = defineSchedule({
  name: "crm-intake",
  everyMs: 5 * 60_000,
  timeoutMs: 120_000,
  poll: async ({ signal }) => {
    const work = await listOpenWork(TWENTY, { stages: RESEARCH_STAGES, maxAttempts: MAX_ATTEMPTS }, signal);
    return work.slice(0, MAX_OFFERED).map((item) => ({
      workflow: crmResearch,
      key: `${item.companyId}:${item.type}:${item.kind}:${item.attempt}`,
      input: {
        companyId: item.companyId,
        name: item.name,
        type: item.type,
        attempt: item.attempt,
        kind: item.kind,
      },
      tags: item.tags,
    }));
  },
});
