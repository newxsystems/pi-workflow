// Writing the skipped, done and failed research rows back to Twenty. Every write is safe to repeat.
import { isSignalCode, SIGNAL_RULES } from "../rules.ts";
import type { TwentyClient } from "./client.ts";
import { evidenceNames } from "./evidence.ts";
import type { JsonObject } from "./json.ts";
import { loadCompany, loadLead, loadRows, loadSignals, today } from "./load.ts";
import type { Company, Findings, ResearchRow, WorkItem } from "./types.ts";
import { uploadEvidence } from "./upload.ts";

function foundBy(runId: number, model: string): string {
  return `pi-workflows/crm-research@1 run=${runId} model=${model}`;
}

/** Exact run-token match: `foundBy` parts are whitespace-separated, and a run id may prefix another. */
function hasRunToken(foundByValue: string | null | undefined, runId: number): boolean {
  return String(foundByValue ?? "").split(/\s+/).includes(`run=${runId}`);
}

function companyName(company: Company): string {
  return company.name?.trim() || "Unnamed company";
}

export async function writeSkip(client: TwentyClient, work: WorkItem, runId: number, model: string): Promise<JsonObject> {
  const lead = await loadLead(client, work.companyId);
  const entry = lead.plan[work.type];
  if (entry.state !== "SKIP") return { written: false, reason: `plan is ${entry.state}` };
  if (lead.research.some((row) => row.aspect === work.type && (row.status === "DONE" || row.status === "SKIPPED"))) {
    return { written: false, reason: "a done or skipped row already exists" };
  }
  const created = await client.create("ResearchStep", {
    name: `${work.type} – ${companyName(lead.company)}`,
    companyId: work.companyId,
    aspect: work.type,
    status: "SKIPPED",
    skipReason: entry.reason,
    summary: `Skipped: ${entry.reason}`,
    checkedAt: lead.today,
    foundBy: foundBy(runId, model),
  });
  return { written: true, id: String(created["id"] ?? "") };
}

export async function writeResearch(
  client: TwentyClient,
  work: WorkItem,
  findings: Findings,
  evidenceFolder: string | null,
  runId: number,
  model: string,
): Promise<JsonObject> {
  const company = await loadCompany(client, work.companyId);
  const [rows, signals] = await Promise.all([loadRows(client, [work.companyId]), loadSignals(client, [work.companyId])]);
  const names = evidenceFolder === null ? [] : await evidenceNames(evidenceFolder, findings.evidenceFiles);
  let row: ResearchRow | undefined = rows.find((candidate) => candidate.aspect === work.type && candidate.status === "DONE");
  const resultMd = row?.resultMd ?? findings.resultMd;
  if (row === undefined) {
    const created = await client.create("ResearchStep", {
      name: `${work.type} – ${companyName(company)}`,
      companyId: work.companyId,
      aspect: work.type,
      status: "DONE",
      summary: findings.summary,
      resultMd: findings.resultMd,
      verdict: findings.verdict,
      opportunity: findings.opportunity,
      checkedAt: findings.checkedAt,
      evidenceFiles: names.join("\n"),
      foundBy: foundBy(runId, model),
    });
    row = { id: String(created["id"] ?? ""), companyId: work.companyId, aspect: work.type, status: "DONE", skipReason: null, summary: findings.summary, resultMd: findings.resultMd, verdict: findings.verdict, opportunity: findings.opportunity, checkedAt: findings.checkedAt, evidenceFiles: names.join("\n"), foundBy: foundBy(runId, model), updatedAt: null };
  }
  let linkedSignals = 0;
  for (const signal of signals) {
    const code = signal.code;
    if (signal.researchStepId !== null || code === null || !isSignalCode(code)) continue;
    if (SIGNAL_RULES[code]?.researchType !== work.type) continue;
    await client.update("ResearchSignal", signal.id, { researchStepId: row.id });
    linkedSignals++;
  }
  const uploaded = await uploadEvidence(client, evidenceFolder ?? "", row.id, names);
  if (uploaded.errors.length > 0) {
    const note = `\n\n_Evidence upload failed for: ${uploaded.errors.map((entry) => entry.name).join(", ")}_`;
    await client.update("ResearchStep", row.id, { resultMd: `${resultMd}${note}` });
  }
  return {
    id: row.id,
    linkedSignals,
    uploaded: uploaded.uploaded,
    uploadErrors: uploaded.errors.map((entry) => ({ name: entry.name, error: entry.error })),
  };
}

export async function writeFailed(
  client: TwentyClient,
  work: WorkItem,
  error: string,
  runId: number,
  model: string,
): Promise<JsonObject> {
  const company = await loadCompany(client, work.companyId);
  const rows = await loadRows(client, [work.companyId]);
  const ofType = rows.filter((row) => row.aspect === work.type);
  const done = ofType.find((row) => row.status === "DONE" && hasRunToken(row.foundBy, runId));
  if (done !== undefined) return { id: done.id };
  const existing = ofType.find((row) => row.status === "FAILED" && hasRunToken(row.foundBy, runId));
  if (existing !== undefined) return { id: existing.id };
  const created = await client.create("ResearchStep", {
    name: `${work.type} – ${companyName(company)}`,
    companyId: work.companyId,
    aspect: work.type,
    status: "FAILED",
    summary: `Failed: ${error.slice(0, 300)}`,
    resultMd: error.slice(0, 4_000),
    checkedAt: today(),
    foundBy: foundBy(runId, model),
  });
  return { id: String(created["id"] ?? "") };
}

