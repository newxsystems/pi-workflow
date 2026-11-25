// What the intake schedule offers: one work item per (company, research type) that the planner says can run now.
import { RESEARCH_TYPES, researchPlan, type ResearchType } from "../rules.ts";
import type { TwentyClient } from "./client.ts";
import { loadChannelsFor, loadEligibleCompanies, loadRows, loadSignals } from "./load.ts";
import type { Channel, Company, ResearchRow, Signal, WorkItem } from "./types.ts";

export type WorkOptions = {
  readonly stages: readonly string[];
  readonly maxAttempts: number;
};

type Candidate = { readonly item: WorkItem; readonly oldestAt: number };

function failedCount(rows: readonly ResearchRow[], type: ResearchType): number {
  return rows.filter((row) => row.aspect === type && row.status === "FAILED").length;
}

function time(value: string | null): number {
  if (value === null) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function oldestFirst(company: Company, rows: readonly ResearchRow[], signals: readonly Signal[], type: ResearchType): number {
  const values = [company.updatedAt, ...rows.filter((row) => row.aspect === type).map((row) => row.updatedAt), ...signals.map((signal) => signal.updatedAt)];
  let latest = 0;
  for (const value of values) latest = Math.max(latest, time(value));
  return latest;
}

// Which type leads the round-robin; advanced on every poll so a busy type cannot keep the first slots for good.
// Only ordering depends on it, so a restart that resets it changes no result.
let rotation = 0;

/** All open work, oldest first and interleaved across the research types so one type cannot take every slot. */
export async function listOpenWork(client: TwentyClient, options: WorkOptions, signal?: AbortSignal): Promise<WorkItem[]> {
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

  const rowsOf = (companyId: string): ResearchRow[] => rows.filter((row) => row.companyId === companyId);
  const signalsOf = (companyId: string): Signal[] => signals.filter((value) => value.companyId === companyId);
  const channelsOf = (companyId: string): Channel[] => channels.filter((value) => value.companyId === companyId);

  const byType = new Map<ResearchType, Candidate[]>();
  for (const type of RESEARCH_TYPES) byType.set(type, []);

  for (const company of companies) {
    const companyRows = rowsOf(company.id);
    const companySignals = signalsOf(company.id);
    const companyChannels = channelsOf(company.id);
    const plan = researchPlan({ research: companyRows, signals: companySignals, channels: companyChannels, contactLevel: company.contactLevel });
    for (const type of RESEARCH_TYPES) {
      const entry = plan[type];
      if (entry.state !== "RUN" && entry.state !== "SKIP") continue;
      const attempt = failedCount(companyRows, type);
      if (attempt >= options.maxAttempts) continue;
      const item: WorkItem = {
        companyId: company.id,
        name: company.name ?? "Unnamed company",
        type,
        kind: entry.state === "SKIP" ? "skip" : "run",
        attempt,
        tags: { company: company.id, type },
      };
      byType.get(type)?.push({ item, oldestAt: oldestFirst(company, companyRows, companySignals, type) });
    }
  }

  for (const candidates of byType.values()) {
    candidates.sort((left, right) => left.oldestAt - right.oldestAt || left.item.companyId.localeCompare(right.item.companyId));
  }

  const order = [...RESEARCH_TYPES.slice(rotation), ...RESEARCH_TYPES.slice(0, rotation)];
  rotation = (rotation + 1) % RESEARCH_TYPES.length;
  const ordered: WorkItem[] = [];
  for (;;) {
    let added = false;
    for (const type of order) {
      const next = byType.get(type)?.shift();
      if (next === undefined) continue;
      ordered.push(next.item);
      added = true;
    }
    if (!added) return ordered;
  }
}
