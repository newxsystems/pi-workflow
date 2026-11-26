// One research item, run as the lead's child: re-read the lead, measure in code, ask the type's agent, write the result.
import { defineWorkflow, StepFailed } from "../../src/index.ts";
import { modelLabel, RESEARCHER } from "./agents.ts";
import { EVIDENCE_DIR, RESEARCH_ENV, TWENTY } from "./config.ts";
import { clearEvidence, copyEvidence, removeEvidence } from "./twenty/evidence.ts";
import { loadCompany, loadLead } from "./twenty/load.ts";
import { measureTechnical, type TechnicalMeasurement } from "./twenty/measure.ts";
import type { Lead, WorkItem } from "./twenty/types.ts";
import { writeFailed, writeResearch, writeSkip } from "./twenty/write.ts";
import { Findings as FindingsSchema, WorkInput } from "./schemas.ts";

export const crmResearch = defineWorkflow({
  name: "crm-research",
  version: 1,
  input: WorkInput,
  async run(ctx, input) {
    const work: WorkItem = {
      companyId: input.companyId,
      name: input.name,
      type: input.type,
      kind: input.kind,
      attempt: input.attempt,
      tags: { company: input.companyId, type: input.type },
    };
    const model = modelLabel(input.type);
    try {
      const lead = await ctx.step("read-lead", () => loadLead(TWENTY, input.companyId));
      const wanted = input.kind === "skip" ? "SKIP" : "RUN";
      const entry = lead.plan[input.type];
      if (entry.state !== wanted) return { ran: false, reason: `plan is ${entry.state}`, plan: entry };
      if (input.kind === "skip") return await ctx.step("write-skip", () => writeSkip(TWENTY, work, ctx.runId, model));

      const measured = input.type === "TECHNICAL"
        ? await ctx.step("measure", async () => measureTechnical(TWENTY, await loadCompany(TWENTY, input.companyId), ctx.runId))
        : undefined;

      // Children of one lead share the lead's container and its files, so this type starts with an empty evidence folder.
      await ctx.step("clear-evidence", async (info) => clearEvidence(await info.workspace(RESEARCH_ENV)));

      const findings = await ctx.agent("research", {
        agent: RESEARCHER[input.type].name,
        prompt: promptFor(lead, measured),
        schema: FindingsSchema,
        tags: { company: input.companyId, type: input.type },
        environment: RESEARCH_ENV,
        timeoutMs: 2 * 60 * 60_000,
      });

      return await ctx.step("write-research", async (info) => {
        let folder: string | null = null;
        if (findings.evidenceFiles.length > 0) {
          try {
            folder = await copyEvidence(await info.workspace(RESEARCH_ENV), findings.evidenceFiles);
          } catch {
            folder = null;
          }
        }
        try {
          return await writeResearch(TWENTY, work, findings, folder, ctx.runId, model);
        } finally {
          if (folder !== null) await removeEvidence(folder);
        }
      });
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      try {
        await ctx.step(
          "save-failed",
          () => writeFailed(TWENTY, work, error.message, ctx.runId, model),
          { attempts: 5, backoffMs: 5_000 },
        );
      } catch {
        throw new Error(`No FAILED row was written: ${error.message}`);
      }
      throw error;
    }
  },
});

function promptFor(lead: Lead, measured: TechnicalMeasurement | undefined): string {
  return JSON.stringify({ lead, measured: measured ?? null, evidenceDir: EVIDENCE_DIR, today: lead.today }, null, 2);
}
