// Writing the skipped, done and failed research rows back to Twenty. Every write is safe to repeat.
import { isSignalCode, SIGNAL_RULES, STOP_ALL_WHEN_CONFIRMED } from "../rules.ts";
import type { TwentyClient } from "./client.ts";
import { evidenceNames } from "./evidence.ts";
import type { JsonObject } from "./json.ts";
import { loadCompany, loadLead, loadRows, loadSignals, today } from "./load.ts";
import { signalRunIndex } from "./signal-run.ts";
import type { Company, Findings, Signal, WorkItem } from "./types.ts";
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

const STOP_ALL = new Set<string>(STOP_ALL_WHEN_CONFIRMED);

/** What the exit rule needs from the row it is about to write. */
type RowText = { readonly resultMd: string | null };

/** The row state the rule enforces: BLOCKER, and its report with the one Engine note. */
type ExitEnforcement = { readonly verdict: "BLOCKER"; readonly resultMd: string };

/**
 * The stop-all codes that apply to one row: this run's own signals from its durable record, or, when the record is
 * empty (no signal this run, or a restarted host), the signals not linked yet plus on a replay the row's own ones.
 */
function exitCodes(signals: readonly Signal[], type: WorkItem["type"], runId: number, ownRowId: string | null): string[] {
  const record = signalRunIndex(runId);
  const exits = signals.filter((signal) => {
    const code = signal.code;
    if (signal.status !== "CONFIRMED" || code === null || !isSignalCode(code) || !STOP_ALL.has(code)) return false;
    if (SIGNAL_RULES[code]?.researchType !== type) return false;
    if (record !== undefined) return record.created.has(signal.id) && !record.retracted.has(signal.id);
    return signal.researchStepId === null || (ownRowId !== null && signal.researchStepId === ownRowId);
  });
  return [...new Set(exits.map((signal) => String(signal.code)))];
}

/**
 * Decision 2 and D1, for every row kind: a stop-all code of the row's type makes the stored verdict BLOCKER;
 * NOT_OUR_BUSINESS sets segment F; the report gets one Engine note, also when nothing had to change.
 */
async function enforceExits(
  client: TwentyClient,
  company: Company,
  signals: readonly Signal[],
  type: WorkItem["type"],
  runId: number,
  ownRowId: string | null,
  row: RowText,
): Promise<ExitEnforcement | undefined> {
  const codes = exitCodes(signals, type, runId, ownRowId);
  if (codes.length === 0) return undefined;
  const segment = codes.includes("NOT_OUR_BUSINESS") && company.segment !== "F";
  if (segment) await client.update("Company", company.id, { segment: "F" });
  const note = `Engine note: verdict BLOCKER${segment ? " / segment set to F" : ""} because ${codes.join(", ")} ${codes.length === 1 ? "was" : "were"} recorded.`;
  const existing = row.resultMd ?? "";
  const resultMd = existing.trim() === ""
    ? note
    : existing.includes("Engine note:")
      ? existing
      : `${existing}\n\n${note}`;
  return { verdict: "BLOCKER", resultMd };
}

export async function writeSkip(client: TwentyClient, work: WorkItem, runId: number, model: string): Promise<JsonObject> {
  const lead = await loadLead(client, work.companyId);
  const entry = lead.plan[work.type];
  if (entry.state !== "SKIP") return { written: false, reason: `plan is ${entry.state}` };
  if (lead.research.some((row) => row.aspect === work.type && (row.status === "DONE" || row.status === "SKIPPED"))) {
    return { written: false, reason: "a done or skipped row already exists" };
  }
  const signals = await loadSignals(client, [work.companyId]);
  const exits = await enforceExits(client, lead.company, signals, work.type, runId, null, { resultMd: null });
  const created = await client.create("ResearchStep", {
    name: `${work.type} – ${companyName(lead.company)}`,
    companyId: work.companyId,
    aspect: work.type,
    status: "SKIPPED",
    skipReason: entry.reason,
    summary: `Skipped: ${entry.reason}`,
    ...(exits === undefined ? {} : { verdict: exits.verdict, resultMd: exits.resultMd }),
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
  // The row is written when the work is done: a DONE row from an earlier run keeps the text it was accepted with.
  const done = rows.find((candidate) => candidate.aspect === work.type && candidate.status === "DONE");
  const ownRow = done !== undefined && hasRunToken(done.foundBy, runId) ? done : undefined;
  const exits = await enforceExits(client, company, signals, work.type, runId, ownRow?.id ?? null, {
    resultMd: done?.resultMd ?? findings.resultMd,
  });
  let rowId: string;
  let resultMd: string;
  if (done === undefined) {
    resultMd = exits?.resultMd ?? findings.resultMd;
    rowId = String((await client.create("ResearchStep", {
      name: `${work.type} – ${companyName(company)}`,
      companyId: work.companyId,
      aspect: work.type,
      status: "DONE",
      summary: findings.summary,
      resultMd,
      verdict: exits?.verdict ?? findings.verdict,
      opportunity: findings.opportunity,
      checkedAt: findings.checkedAt,
      evidenceFiles: names.join("\n"),
      foundBy: foundBy(runId, model),
    }))["id"] ?? "");
  } else {
    rowId = done.id;
    resultMd = exits?.resultMd ?? done.resultMd ?? findings.resultMd;
    const verdict = exits?.verdict ?? done.verdict;
    // A replay of a step that already wrote its row: correct the verdict and add the note once.
    if (verdict !== done.verdict || resultMd !== (done.resultMd ?? null)) {
      await client.update("ResearchStep", rowId, { ...(verdict === null ? {} : { verdict }), resultMd });
    }
  }
  let linkedSignals = 0;
  for (const signal of signals) {
    const code = signal.code;
    if (signal.researchStepId !== null || code === null || !isSignalCode(code)) continue;
    if (SIGNAL_RULES[code]?.researchType !== work.type) continue;
    await client.update("ResearchSignal", signal.id, { researchStepId: rowId });
    linkedSignals++;
  }
  const uploaded = await uploadEvidence(client, evidenceFolder ?? "", { kind: "step", id: rowId }, names);
  if (uploaded.errors.length > 0) {
    const note = `\n\n_Evidence upload failed for: ${uploaded.errors.map((entry) => entry.name).join(", ")}_`;
    await client.update("ResearchStep", rowId, { resultMd: `${resultMd}${note}` });
  }
  return {
    id: rowId,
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
  const [rows, signals] = await Promise.all([loadRows(client, [work.companyId]), loadSignals(client, [work.companyId])]);
  const ofType = rows.filter((row) => row.aspect === work.type);
  const done = ofType.find((row) => row.status === "DONE" && hasRunToken(row.foundBy, runId));
  if (done !== undefined) return { id: done.id };
  const existing = ofType.find((row) => row.status === "FAILED" && hasRunToken(row.foundBy, runId));
  if (existing !== undefined) return { id: existing.id };
  const text = error.slice(0, 4_000);
  const exits = await enforceExits(client, company, signals, work.type, runId, null, { resultMd: text });
  const created = await client.create("ResearchStep", {
    name: `${work.type} – ${companyName(company)}`,
    companyId: work.companyId,
    aspect: work.type,
    status: "FAILED",
    summary: `Failed: ${error.slice(0, 300)}`,
    resultMd: exits?.resultMd ?? text,
    ...(exits === undefined ? {} : { verdict: exits.verdict }),
    checkedAt: today(),
    foundBy: foundBy(runId, model),
  });
  return { id: String(created["id"] ?? "") };
}
