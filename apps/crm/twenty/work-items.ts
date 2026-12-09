// What the intake poll and the lead workflow agree on: eligible companies, open work items, and the stop signals a
// person decides.
import {
  RESEARCH_TYPES,
  researchPlan,
  STOP_ALL_WHEN_CONFIRMED,
  type PlanEntry,
  type ResearchKind,
  type ResearchType,
} from "../rules.ts";
import type { TwentyClient } from "./client.ts";
import { loadChannelsFor, loadEligibleCompanies, loadRows, loadSignals } from "./load.ts";
import type { Company, ResearchRow, Signal } from "./types.ts";

export type WorkOptions = {
  readonly stages: readonly string[];
  readonly maxAttempts: number;
};

/** One unit of work that can run now: a RUN or SKIP entry whose FAILED count is below the cap. */
export type OpenItem = {
  readonly type: ResearchType;
  readonly kind: ResearchKind;
  readonly attempt: number;
};

/** One company the poll may offer; `decided` is the number a person has decided, part of the start key. */
export type OpenLead = {
  readonly companyId: string;
  readonly name: string;
  readonly decided: number;
};

function time(value: string | null): number {
  if (value === null) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The conditions of the poll: research switched on, a listed stage, not do-not-contact, research not complete. */
export function isEligible(company: Company, stages: readonly string[]): boolean {
  if (company.researchOn !== true) return false;
  if (company.stage === null || !stages.includes(company.stage)) return false;
  return company.doNotContact !== true && company.researchComplete !== true;
}

export function failedCount(rows: readonly ResearchRow[], type: ResearchType): number {
  return rows.filter((row) => row.aspect === type && row.status === "FAILED").length;
}

/** The attempt cap for one type: a per-run retry override when above `maxAttempts`, otherwise `maxAttempts`. */
export function attemptLimit(
  type: ResearchType,
  maxAttempts: number,
  overrides?: Readonly<Record<string, number>>,
): number {
  const extra = overrides?.[type];
  return extra !== undefined && extra > maxAttempts ? extra : maxAttempts;
}

/** The open work of one company, in the order of RESEARCH_TYPES. The poll and the lead read open items through this. */
export function openItems(
  rows: readonly ResearchRow[],
  plan: Record<ResearchType, PlanEntry>,
  maxAttempts: number,
  overrides?: Readonly<Record<string, number>>,
): OpenItem[] {
  const open: OpenItem[] = [];
  for (const type of RESEARCH_TYPES) {
    const entry = plan[type];
    if (entry.state !== "RUN" && entry.state !== "SKIP") continue;
    const attempt = failedCount(rows, type);
    if (attempt >= attemptLimit(type, maxAttempts, overrides)) continue;
    open.push({ type, kind: entry.state === "SKIP" ? "skip" : "run", attempt });
  }
  return open;
}

/** Whether a signal code is one of the stop signals that only a person decides. */
export function isStopSignal(code: string | null): boolean {
  return code !== null && STOP_ALL_WHEN_CONFIRMED.some((stop) => stop === code);
}

/** Whether a stop signal waits for a person: one is proposed, and none is confirmed yet. */
export function stopWaits(signals: readonly Signal[]): boolean {
  let pending = false;
  for (const signal of signals) {
    if (!isStopSignal(signal.code)) continue;
    if (signal.status === "CONFIRMED") return false;
    if (signal.status === "PROPOSED") pending = true;
  }
  return pending;
}

/** How many stop signals a person decided (CONFIRMED or REJECTED); agents only propose, so only a person moves this. */
export function decidedStops(signals: readonly Signal[]): number {
  return signals.filter(
    (signal) => isStopSignal(signal.code) && (signal.status === "CONFIRMED" || signal.status === "REJECTED"),
  ).length;
}

/** Every eligible company with at least one open item, oldest company `updatedAt` first, ties by id. */
export async function listOpenLeads(
  client: TwentyClient,
  options: WorkOptions,
  signal?: AbortSignal,
): Promise<OpenLead[]> {
  signal?.throwIfAborted();
  const companies = await loadEligibleCompanies(client, options.stages);
  if (companies.length === 0) return [];
  const ids = companies.map((company) => company.id);
  const [rows, signals, channels] = await Promise.all([
    loadRows(client, ids),
    loadSignals(client, ids),
    loadChannelsFor(client, ids),
  ]);
  signal?.throwIfAborted();

  const leads: { lead: OpenLead; updatedAt: number }[] = [];
  for (const company of companies) {
    const companyRows = rows.filter((row) => row.companyId === company.id);
    const companySignals = signals.filter((value) => value.companyId === company.id);
    const plan = researchPlan({
      research: companyRows,
      signals: companySignals,
      channels: channels.filter((value) => value.companyId === company.id),
      contactLevel: company.contactLevel,
    });
    if (openItems(companyRows, plan, options.maxAttempts).length === 0) continue;
    leads.push({
      lead: {
        companyId: company.id,
        name: company.name ?? "Unnamed company",
        decided: decidedStops(companySignals),
      },
      updatedAt: time(company.updatedAt),
    });
  }
  leads.sort((left, right) => left.updatedAt - right.updatedAt || left.lead.companyId.localeCompare(right.lead.companyId));
  return leads.map((entry) => entry.lead);
}
