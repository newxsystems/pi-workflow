// The lead workflow: one execution per company, one research child at a time, ending when nothing more can run.
import { defineWorkflow, StepFailed } from "../../src/index.ts";
import { RESEARCH_STAGES, TWENTY } from "./config.ts";
import { researchAttempts } from "./settings.ts";
import { RESEARCH_TYPES, researchPlan, type ResearchType } from "./rules.ts";
import { LeadInput } from "./schemas.ts";
import { loadChannels, loadCompany, loadRows, loadSignals } from "./twenty/load.ts";
import {
  attemptLimit,
  failedCount,
  isEligible,
  openItems,
  stopWaits,
  type OpenItem,
} from "./twenty/work-items.ts";
import { crmResearch } from "./workflow.ts";

/** One plan reason, for a type that is neither done nor open. */
type Reason = { readonly type: ResearchType; readonly reason: string };

/** What one round needs from the CRM, and nothing more: never the whole lead. */
type Round =
  | { readonly eligible: false }
  | {
      readonly eligible: true;
      readonly open: OpenItem[];
      readonly reasons: Reason[];
      /** A stop signal waits for a person; the plan holds every type it can on WAIT. */
      readonly held: boolean;
      /** Types whose FAILED rows reached this run's attempt limit, so no open item is left for them. */
      readonly exhausted: ResearchType[];
      /** The attempts each type had in this round; absent in a round stored before it was a setting. */
      readonly attempts?: number;
      /** Per-type attempt limits snapshotted in round 0 on a manual retry (+1 for each already-exhausted type). */
      readonly limits: Record<string, number>;
    };

/** What a lead run ends with: the outcome, and the reasons of the types the plan left. */
type LeadResult =
  | { readonly outcome: "stopped" }
  | { readonly outcome: "done" | "held"; readonly reasons: Reason[] };

export const crmLead = defineWorkflow({
  name: "crm-lead",
  version: 1,
  input: LeadInput,
  async run(ctx, input): Promise<LeadResult> {
    // The sidebar title; also backfills a lead run that started before the intake tagged its name.
    ctx.tag({ lead: input.name });
    // Rebuilt from stored step results on every execution, so a replay tries exactly the same children.
    const tried = new Set<string>();
    let limits: Readonly<Record<string, number>> | undefined;
    // Every round tries one untried item, and its child's row marks the type done or raises its attempt, so the
    // number of rounds is bounded by the plan's items.
    for (let round = 0; ; round++) {
      const plan = await ctx.step(
        `plan-${round}`,
        () => readRound(input.companyId, round === 0 && ctx.trigger?.kind === "retry", limits),
        // A CRM outage of some minutes must not fail every active lead, so the plan gets 10 tries with the engine's doubling backoff.
        { attempts: 10, backoffMs: 5_000 },
      );
      // A company that left the poll's three conditions ends here instead of writing more research.
      if (!plan.eligible) return { outcome: "stopped" };
      // Persisted inside plan-0 so later rounds and crash replays keep the exact same +1 retry budget.
      if (round === 0) limits = plan.limits;
      const next = firstUntried(plan.open, tried);
      if (next === undefined) {
        const left = plan.open.map(itemKey);
        // A child that ended without a row leaves its item open: fail the run so that retry can start it again.
        if (left.length > 0) throw new Error(`crm-research ended without a row for: ${left.join(", ")}`);
        // The reasons hold every type that is neither done nor open: none means the whole plan is done.
        if (plan.reasons.length === 0) return { outcome: "done", reasons: [] };
        if (plan.held) return { outcome: "held", reasons: plan.reasons };
        // Without open work, a stop, or a spent attempt the plan has nothing left to explain; guard the invariant.
        if (plan.exhausted.length === 0) {
          throw new Error(`No open, held or exhausted work is left: ${plan.reasons.map((entry) => entry.type).join(", ")}`);
        }
        // A spent attempt is a failure of the run, not a success: only a failed run can be retried.
        throw new Error(
          `No work can run: ` +
            plan.reasons
              .map((entry) => (plan.exhausted.includes(entry.type)
                ? `${entry.type} used all ${String(attemptLimit(entry.type, plan.attempts ?? 2, limits))} attempts`
                : `${entry.type} ${entry.reason}`))
              .join(", "),
        );
      }
      tried.add(itemKey(next));
      try {
        // One child at a time; its key is the item it works on, so no item runs twice in one lead run.
        await ctx.child(`research-${itemKey(next)}`, crmResearch, {
          companyId: input.companyId,
          name: input.name,
          type: next.type,
          attempt: next.attempt,
          kind: next.kind,
        });
      } catch (error) {
        // A failed child is expected: the next round reads the FAILED row it wrote, or finds none and fails this run.
        if (!(error instanceof StepFailed)) throw error;
      }
    }
  },
});

/** The child key and the "already tried" mark of one open item. */
function itemKey(item: OpenItem): string {
  return `${item.type}:${item.kind}:${item.attempt}`;
}

/** The first open item this run has not tried: skips first, then the order of RESEARCH_TYPES. */
function firstUntried(open: readonly OpenItem[], tried: ReadonlySet<string>): OpenItem | undefined {
  const untried = open.filter((item) => !tried.has(itemKey(item)));
  return untried.find((item) => item.kind === "skip") ?? untried[0];
}

/** Reads the company and what the plan says, and returns only the part a round decides from. */
async function readRound(
  companyId: string,
  grantOneMore: boolean,
  overrides: Readonly<Record<string, number>> | undefined,
): Promise<Round> {
  const maxAttempts = researchAttempts.get();
  const company = await loadCompany(TWENTY, companyId);
  if (!isEligible(company, RESEARCH_STAGES)) return { eligible: false };
  const [rows, signals, channels] = await Promise.all([
    loadRows(TWENTY, [companyId]),
    loadSignals(TWENTY, [companyId]),
    loadChannels(TWENTY, companyId),
  ]);
  const plan = researchPlan({ research: rows, signals, channels, contactLevel: company.contactLevel });
  const limits: Record<string, number> = overrides === undefined ? {} : { ...overrides };
  if (grantOneMore) {
    for (const type of RESEARCH_TYPES) {
      if (plan[type].state === "DONE") continue;
      const failed = failedCount(rows, type);
      if (failed >= maxAttempts) limits[type] = failed + 1;
    }
  }
  const open = openItems(rows, plan, maxAttempts, limits);
  const openTypes = new Set(open.map((item) => item.type));
  const reasons: Reason[] = [];
  const exhausted: ResearchType[] = [];
  for (const type of RESEARCH_TYPES) {
    if (plan[type].state === "DONE" || openTypes.has(type)) continue;
    reasons.push({ type, reason: plan[type].reason });
    if (failedCount(rows, type) >= attemptLimit(type, maxAttempts, limits)) exhausted.push(type);
  }
  return { eligible: true, open, reasons, held: stopWaits(signals), exhausted, limits, attempts: maxAttempts };
}
