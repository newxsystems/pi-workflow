# M7b coder report: one execution per lead

## What was built

- `src/triggers/schedule-limits.ts:41-83`: `groupLimit` (integer >= 1) needs `maxActive` and excludes `groups`; the
  validated `ScheduleLimits.groupLimit`. No new document, no new stored state.
- `src/triggers/schedule.ts:71,91`: the option; `:221-225` caps every group name by `groupLimit` (a named `groups` cap
  still wins); `:321-340` requires a non-empty group name with `groupLimit` and accepts any name. The M6c order of the
  checks, the active set, the document and the one commit are unchanged.
- `examples/12-schedule-limits.ts:84-92,234-256`: a `shared` schedule with `groupLimit: 1`; S1 then S2 of one group;
  the host is closed and opened while S2 holds the group, so S3 waits and starts only after S2 ends.
- `apps/crm/lead.ts`: `crm-lead@1`, input `{ companyId, name }`. Each round is one `ctx.step` (`:47-51`, 3 attempts,
  5 s backoff) returning eligibility, open items, reasons, held and spent attempts (`:98-117`); skips are tried first in
  RESEARCH_TYPES order (`:92-94`); one child at a time, keyed by type:kind:attempt (`:71`); a failed child (`StepFailed`)
  is caught and the next round decides (`:78-81`). No untried open item: done/held/exhausted from the plan data
  (`:60-66`); open items all tried: the run fails naming them (`:58`); ineligible: `stopped` (`:53`).
- `apps/crm/twenty/work-items.ts`: `openItems` is the one definition of an open item (`:51-65`), used by the poll and
  the lead; `listOpenLeads` (`:91-128`) offers every eligible company with an open item, oldest company `updatedAt`
  first, ties by id; `decidedStops` counts CONFIRMED/REJECTED stop signals (`:84-88`); the rotation is gone.
- `apps/crm/intake.ts`: one `crm-lead` schedule, 60 s, 120 s timeout, `maxActive: MAX_EXECUTIONS` (3),
  `groupLimit: 1`, group = company id, tags `{ company }`, key `lead:<companyId>:<decided>`.
- `apps/crm/config.ts`: `MAX_EXECUTIONS = 3` replaces `MAX_AGENTS`, `MAX_SKIP_RUNS` and `RESEARCH_GROUP_LIMITS`;
  `app.ts` registers `crmLead`, `crmResearch` and the one schedule; `limits.agents` is `MAX_EXECUTIONS`.
- `apps/crm/workflow.ts:38` with `apps/crm/twenty/evidence.ts:16`: a step empties `EVIDENCE_DIR` before the agent. The
  child's writes still pass `ctx.runId` (`:31,59,69`), its own task id (`src/engine/workflow.ts:626`).

## Windows the acceptance names

- **Crash between the child's CRM write and its end**: a step that stored nothing runs again
  (`src/engine/steps.ts:57-66`); the writes are safe to repeat: `writeSkip` checks an existing DONE/SKIPPED row
  (`twenty/write.ts:27`), `writeResearch` reuses an existing DONE row and links only unlinked signals (`:54`),
  `writeFailed` looks its row up by its own run token (`:103-107`).
- **Crash between the child's end and the next round**: the child's end stores its outcome in one commit
  (`src/engine/workflow.ts:938-957`); on the next execution terminal operations resolve from their records
  (`:336-362`), so `ctx.child` is not started twice and the next `plan-N` step reads fresh data.
- **A person deciding while the lead works**: `decidedStops` moves the start key (`intake.ts:20`), but the company's
  group is full while the lead lives (`schedule.ts:221-225`), so the new key is left for a later tick; the running lead
  reads the decision in its next round (`lead.ts:47-53`).
- **A person deciding after it was held**: the held run ended under `lead:<id>:<n>`; the decision makes `<n+1>`, whose
  lookup has no run (`schedule.ts:287`), so exactly one new run starts (`intake.ts:20`).
- **A child that ends without a row**: every tried item stays in `tried`; the next round finds no untried item and
  throws naming them (`lead.ts:54-58`), so the run fails and `retry` can start it again.
- **A stop signal confirmed**: `researchPlan` (unchanged) turns every remaining type into SKIP; `openItems` offers them
  as skip children, which use no agent, so the rest is skipped without a model call.
- **A company becoming do-not-contact**: each round reads the company and `isEligible` (`work-items.ts:41-44`,
  `lead.ts:100`); the run returns `outcome: "stopped"` and ends, freeing its place and container.

## Evidence

- `pnpm check`: clean (src/apps/examples and ui).
- `node examples/01-feature.ts`, `02`, `03`, `04`, `05`, `06`, `08`, `09`, `12`: all exit 0. Example 12 ends with
  `Example 12 ok`; the close/open prints `T6 not started, 7 runs still`, then the four `groupLimit:` lines.
- `data/` was empty before the work and is empty after it; only example 12's own database was created and removed by the
  example. `apps/crm` was only type-checked and read: not run, no `.env` read, no Docker command.
- No tests, no real model call, no new dependency, no commit; `package.json` and `pnpm-lock.yaml` are unchanged.

## Notes

- With `groupLimit` a start whose group is a non-string or `""` is reported; a key that already has a run is still
  skipped first, as in M6c.
