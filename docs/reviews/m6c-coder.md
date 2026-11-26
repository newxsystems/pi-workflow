# M6c coder report: limits for schedules

## What was built

- `src/triggers/schedule-limits.ts`: `readScheduleLimits` checks `maxActive` (integer 1..1000), `groups` (needs
  `maxActive`; at least one name; each cap an integer >= 1) and turns groups into a `Map`, so `__proto__` and
  `constructor` are found only when listed. `ScheduleStarts` is the session document family `wf.schedule-starts`,
  keyed by schedule name, `{ starts: { runId, group: string | null }[] }`, rebased after as many deltas as entries.
- `src/triggers/schedule.ts`: `ScheduleStart.group`, `ScheduleDefinition.limits`, the tick's checks and the one-commit
  document update. Without either option `limits` is undefined: no document read, no run lookup, no document write.
- `src/host/host.ts:300`: `SchedulePort.get` (`runs.get`) is the one new port function. `src/index.ts` is unchanged:
  no exported name changed.
- `apps/crm`: `crm-research` (60 s, `maxActive: MAX_AGENTS = 3`, PROFILE/BUSINESS_FIT/TECHNICAL/CONTENT 2 each,
  DESIGN_REVIEW/CHANNEL_HUNT 1 each) and `crm-skip` (5 min, `maxActive: 2`, no groups). `listOpenWork` takes a kind
  and keeps a rotation per kind. `MAX_OFFERED` is gone; keys, inputs, tags, workflow, tools and queries are unchanged.
  `app.ts` lists both; the old `crm-intake` task is stopped by the existing `reconcileSchedules`.
- `examples/12-schedule-limits.ts`: the trace, a full group while another starts, a failed run freeing its place, an
  unlisted group reported while another starts, and a close/open while full.

## Order and active runs

- For each entry: key already has a run (skip, `checkStart`), bad entry including a missing/unlisted group
  (`checkGroup`), full group (leave silently), then the 100-start cap (`:223`). A full schedule breaks the scan before
  the next entry (`:205`); group-full entries do not increment the 100, so 200 full-group PROFILE entries cannot hide a
  TECHNICAL one. Starts follow poll order. Active is the live document rows (`:184-197`) plus this tick's starts.
- A lowered limit stops nothing and starts nothing until `active < maxActive`. Entries left for a full group or a full
  schedule are not stored, queued or reported; the next poll offers them again.

## Crash windows and I10

- **Crash between poll and commit**: all writes are inside `runtime.commit` (`:243`); no run and no document change
  exists. The old state ticks again.
- **Crash after the commit**: starts, the document and the sleep are one commit (`:243-268`).
- **Run ending between lookup and commit**: `readActiveStarts` (`:300-312`) keeps it as live, so it still counts; the
  room can only grow until the commit. It is dropped a tick later.
- **Webhook taking the key in that time**: `startIn` returns `started: false`; `:251` records only `started: true`, so
  that run is neither counted nor stored and the document never exceeds a limit.
- **Schedule task replaced at open**: `reconcileSchedules` (`:372`) may create a fresh task, but the document is the
  session family in `schedule-limits.ts:24-31`, not the task checkpoint, so the new task reads the same live runs.
- Manual, webhook and retry starts never enter the document. A listed run with no task record counts as ended
  (`:310-312`). A schedule without limits makes no extra reads or writes.

## Evidence

- `pnpm check`: clean (src/apps/examples and ui).
- `node examples/01-feature.ts`, `02`, `03`, `04`, `05`, `06`, `08`, `09`, `12`: all exit 0. Example 12 prints the
  requested trace, then `Example 12 ok`; the close/open prints `T6 not started, 7 runs still`.
- `apps/crm` was only type-checked and read: not run, no `.env` read. No tests, no real model call, no new dependency;
  `package.json` and `pnpm-lock.yaml` are unchanged.
- This copy had lost every `node_modules/**/data` directory (the repository's `.gitignore` pattern), so examples first
  failed on `pi-ai/dist/providers/data/.manifest.json`. `pnpm install --ignore-scripts --offline` from the lock file
  restored it; `data/` itself is still empty.

## Deviation

- `defineSchedule` also refuses an empty group name: "at least one name" is read as a non-empty name.
