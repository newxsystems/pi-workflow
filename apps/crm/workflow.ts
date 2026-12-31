// One research item, run as the lead's child: re-read the lead, measure in code, ask the type's agent, write the result.
import { defineWorkflow, StepFailed } from "../../src/index.ts";
import { modelLabel, RESEARCHER } from "./agents.ts";
import { EVIDENCE_DIR, RESEARCH_ENV, SHARED_DIR, TWENTY } from "./config.ts";
import { pinnedMaps } from "./bench/inputs.ts";
import type { MapsLookup } from "./maps/lookup.ts";
import { clearEvidence, copyEvidence, removeEvidence } from "./twenty/evidence.ts";
import { loadCompany, loadLead } from "./twenty/load.ts";
import { measureTechnical, type TechnicalMeasurement } from "./twenty/measure.ts";
import type { Lead, WorkItem } from "./twenty/types.ts";
import { writeFailed, writeResearch, writeSkip } from "./twenty/write.ts";
import type { ResearchType } from "./rules.ts";
import { researchMinutes } from "./settings.ts";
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
    // In a step: the CRM row names the model this run began with, also after a restart and a changed setting.
    let model = await ctx.step("model", () => modelLabel(input.type));
    try {
      const lead = await ctx.step("read-lead", () => loadLead(TWENTY, input.companyId));
      const wanted = input.kind === "skip" ? "SKIP" : "RUN";
      const entry = lead.plan[input.type];
      if (entry.state !== wanted) return { ran: false, reason: `plan is ${entry.state}`, plan: entry };
      if (input.kind === "skip") return await ctx.step("write-skip", () => writeSkip(TWENTY, work, ctx.runId, model));

      const measured = input.type === "TECHNICAL"
        ? await ctx.step("measure", async () => measureTechnical(TWENTY, await loadCompany(TWENTY, input.companyId), ctx.runId))
        : undefined;

      // The listing and the customer's search come from one paced scraper in code, so the agents never open Google
      // themselves while it works. Only PROFILE needs the search.
      const maps = MAPS_TYPES.has(input.type)
        ? await ctx.step("maps", () => pinnedMaps(lead.company, lead.today, input.type === "PROFILE"))
        : undefined;

      // Children of one lead share the lead's container and its files, so this type starts with an empty evidence folder.
      await ctx.step("clear-evidence", async (info) => clearEvidence(await info.workspace(RESEARCH_ENV)));

      // Again, because reading and measuring took a while: the row names the model that does the research.
      model = await ctx.step("agent-model", () => modelLabel(input.type));
      const timeoutMs = await ctx.step("time-limit", () => researchMinutes.get() * 60_000);
      const findings = await ctx.agent("research", {
        agent: RESEARCHER[input.type].name,
        prompt: promptFor(input.type, lead, measured, maps),
        schema: FindingsSchema,
        tags: { company: input.companyId, type: input.type },
        environment: RESEARCH_ENV,
        timeoutMs,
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

/** The types that read the Google listing. */
const MAPS_TYPES: ReadonlySet<ResearchType> = new Set(["PROFILE", "BUSINESS_FIT", "CONTENT"]);

const EVIDENCE_PREVIEW = 300;

function trimEvidence(evidence: string | null | undefined): string | null {
  if (typeof evidence !== "string" || evidence.length <= EVIDENCE_PREVIEW) return evidence ?? null;
  return `${evidence.slice(0, EVIDENCE_PREVIEW - 1)}…`;
}

function promptFor(type: ResearchType, lead: Lead, measured: TechnicalMeasurement | undefined, maps: MapsLookup | undefined): string {
  const keepProfileReport = type === "BUSINESS_FIT" || type === "CHANNEL_HUNT";
  const trimmedLead = {
    company: {
      name: lead.company.name,
      website: lead.company.website,
      mainPhone: lead.company.mainPhone,
      address: lead.company.address,
      placeId: lead.company.placeId,
      segment: lead.company.segment,
      metro: lead.company.metro,
    },
    channels: lead.channels.map((channel) => ({
      channelType: channel.channelType,
      value: channel.value,
      source: channel.source,
      usable: channel.usable,
      note: channel.note,
    })),
    people: lead.people.map((person) => ({
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName,
      jobTitle: person.jobTitle,
      nameSource: person.nameSource,
    })),
    research: lead.research.map((row) => ({
      aspect: row.aspect,
      status: row.status,
      summary: row.summary,
      ...(keepProfileReport && row.aspect === "PROFILE" && row.resultMd !== undefined ? { resultMd: row.resultMd } : {}),
    })),
    signals: lead.signals.map((signal) => ({
      code: signal.code,
      status: signal.status,
      evidence: trimEvidence(signal.evidence),
    })),
  };
  return JSON.stringify({
    lead: trimmedLead,
    ...(type === "TECHNICAL" ? { measured: measured ?? null } : {}),
    ...(maps !== undefined ? { maps } : {}),
    evidenceDir: EVIDENCE_DIR,
    sharedDir: SHARED_DIR,
    today: lead.today,
  });
}
