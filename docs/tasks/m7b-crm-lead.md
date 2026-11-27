# M7b: one execution per lead

The owner asked for it on 2026-11-26. Issue: `docs/issues/crm-lead-execution.md`; this file decides where they differ.

Read `AGENTS.md`, this file, `docs/tasks/m6c-schedule-limits.md`, `src/triggers/schedule.ts`, `src/triggers/schedule-limits.ts`,
`examples/12-schedule-limits.ts`, `src/engine/context.ts`, `src/engine/environments.ts` (the workspace handle) and
`apps/crm/**/*.ts`. One task, one session. Report: `docs/reviews/m7b-coder.md` (at most 60 lines). No tests, no real model
call, no new dependency, no commit. Nothing of `apps/crm` is run or imported: it would reach the CRM. Never read `.env`.

## Goal

```
crm-lead (one execution, one company)
  read the plan → one child crm-research → read the plan → ... → nothing left that can run → end
```

Nothing waits for a person. A run that has nothing left to do ends, so its place and its container are free. When a person
decides, the poll starts a new run under a new key.

## Part 1: `groupLimit` (framework)

`defineSchedule({ maxActive, groupLimit, poll })`: at most `groupLimit` active runs for any one group name.

- An integer of 1 or more. It needs `maxActive` and cannot be combined with `groups`.
- With it every entry needs a non-empty `group`; one without is reported and skipped. Any name is accepted.
- Everything else is M6c: what is active, the order of the checks, the document, the commit. No new stored state, and a
  schedule without it behaves as before.
- Example 12 gets one short part: `groupLimit: 1`, two keys of one group; the second starts only after the first ended, also
  across a close and open of the host.

## Part 2: `crm-lead@1` (`apps/crm/lead.ts`)

Input `{ companyId, name }`. Loop:

1. One `ctx.step` per round reads the lead and returns only what the round needs: whether the company is still eligible (the
   three conditions of the poll: stage, not do-not-contact, research not complete), the open items (type, kind, attempt),
   and the reasons of the types that are neither done nor open. Never the whole lead. A few attempts with backoff.
2. No longer eligible: end, `outcome: "stopped"`.
3. The first open item this run has not tried, in the order of `RESEARCH_TYPES`, skips first. It runs as a child
   `crm-research` with a key made of type, kind and attempt. One child at a time. A failed child (`StepFailed`) is expected:
   the next round reads what it wrote. Anything else is thrown on.
4. No untried open item:
   - open items are left that were already tried (a child wrote no row): throw, so that the run is failed and `retry` works.
     The message names the items.
   - otherwise end, completed: `"done"` when every type is done, `"held"` when a stop signal waits for a person, else
     throw (a type failed `MAX_ATTEMPTS` times), so the run is failed and `retry` works; the message names each type
     that is out of attempts. The outcome is decided from the plan's data, not by matching text of reasons.

The run is deterministic: it decides only from step results. The number of rounds is bounded by the items.

## Part 3: the rest of `apps/crm`

1. `intake.ts`: one schedule `crm-lead`, every 60 seconds, `timeoutMs` 120 seconds, `maxActive: MAX_EXECUTIONS`,
   `groupLimit: 1`, `group` = company id, tags `{ company }`, key `lead:<companyId>:<n>`. `n` is the number of this company's
   signals in `STOP_ALL_WHEN_CONFIRMED` that a person decided (status CONFIRMED or REJECTED). Agents only propose these, so
   `n` changes only by a person.
2. The poll offers every eligible company with at least one open item, oldest `updatedAt` first, ties by id. An open item is
   a RUN or SKIP entry whose FAILED count is below `MAX_ATTEMPTS`. Poll and lead use one function for that.
3. `crm-research` stays the child and keeps its steps and rows. Two changes: before the agent, a step empties `EVIDENCE_DIR`
   in the workspace, because children of one lead share one container and its files; and it stays correct as a child (its
   `runId` in `foundBy` is its own). The evidence path and the prompts do not change.
4. `config.ts`: `MAX_EXECUTIONS = 3` replaces `MAX_AGENTS`, `MAX_SKIP_RUNS` and `RESEARCH_GROUP_LIMITS`; the app's
   `limits.agents` is `MAX_EXECUTIONS`. `app.ts` registers both workflows and the one schedule.
5. Remove what is no longer used: the rotation, `listOpenWork`, types, comments that speak of the old schedules.
6. CRM queries, tools, prompts, agents and the research rules do not change, apart from the reads above.

## Out

Parallel children, waiting or sleeping runs, limits per type, UI changes, changing the rules, old runs of `crm-research` in an
existing database (the owner starts with a fresh one).

## Acceptance

1. `pnpm check` clean; examples 01 to 06, 08, 09 and 12 run; `data/` keeps every file that was there.
2. The report names the code for: a crash between a child's CRM write and its end; a crash between a child's end and the next
   round; a person deciding while the lead works (no second run of the company); a person deciding after it was held (one
   new run); a child that ends without a row (no endless loop); a stop signal confirmed (the rest is skipped); a company
   becoming do-not-contact in the middle.
3. No `any`, no TODO, no dead code.

## After it, by the orchestrator

`docs/guides/schedule-intake.md`, `docs/plan.md`, `README.md`, the issue's status.
