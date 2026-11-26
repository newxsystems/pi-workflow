# M6c: limits for schedules

The owner asked for it on 2026-11-26, together with the change to `apps/crm`.

Read `AGENTS.md`, `docs/plan.md`, the section "Durable 1.6.0 facts" of `docs/tasks/m1-core.md`, this file, then
`src/triggers/schedule.ts`, `src/engine/{runs,slots}.ts`, the schedule parts of `src/host/host.ts`, `examples/04-triggers.ts`,
`apps/crm/{app,config,intake}.ts`, `apps/crm/twenty/{work-items,types}.ts`. One task, one session. Report: `docs/reviews/m6c-coder.md` (at most 60 lines). No tests, no real
model call, no new dependency, no commit.

## Problem

A schedule starts every new item its poll returns. The only limit is `limits.agents`, shared by the whole app. So 100
candidates become 100 runs, and one kind of work can take every agent slot. A poll that returns only the first few
items instead can stop for good: an item whose key already has a run, and which never leaves the list, keeps its place.

## Goal

```ts
defineSchedule({
  name: "crm-research",
  everyMs: 60_000,
  maxActive: 3,
  groups: { PROFILE: 2, TECHNICAL: 2, CHANNEL_HUNT: 1 },
  poll: async ({ signal }) =>
    (await listOpenWork(signal)).map((work) => ({
      workflow: crmResearch, key: work.key, input: work.input, group: work.type,
    })),
});
```

The poll returns everything open, in the order it prefers. The tick starts what fits.

```
active: PROFILE P1, P2          maxActive 3, groups as above
poll → [P1, P3, T1, T2]         P1 has a run: skipped, takes no place
                                P3: PROFILE is full (2 of 2): not started
                                T1: started, 3 of 3
                                T2: the schedule is full: not started
P2 ends
next tick, same list            P3 started; T1 has a run; T2: full
```

## Rules

1. **Options.** `maxActive`: integer 1 to 1000. `groups`: at least one name, each with an integer of 1 or more; it needs
   `maxActive`. `defineSchedule` refuses anything else. With neither, a schedule behaves exactly as today and stores
   nothing new.
2. **Group of an entry.** `ScheduleStart.group?: string`. With `groups`, an entry whose group is missing or not listed is
   reported and skipped like any other bad entry. Without `groups`, an entry with a group is reported and skipped. Group
   names such as `__proto__` or `constructor` must not be found by accident.
3. **Active** means: this schedule started it as a top-level run, and its task is not terminal. So a run that waits for an
   event or sleeps keeps its place. Children do not count. Manual, webhook and retry starts are neither limited nor
   counted.
4. **Order of the checks** for each entry: key already has a run (skip), bad entry (report), group full (leave), 100 starts
   reached (leave and report, as today). When the schedule is full, the tick stops looking at entries. An entry that is
   left is not stored, queued or reported; the poll offers it again.
   - The 100 counts only entries that fit. 200 PROFILE entries in a full group must not hide a TECHNICAL entry.
5. **No group is privileged.** Entries start in the order of the poll.

## Durable state

One session-scoped document family `wf.schedule-starts`, keyed by schedule name: `{ starts: { runId, group: string | null }[] }`.
Not the task's checkpoint: a schedule task that ends, or is replaced after repeated crashes, gets a fresh checkpoint and
would forget runs that still work. Not the search index: it is a copy that may lag.

- Before its commit the tick reads the document and looks up each listed run. The room computed there is safe: only this
  task adds to the document, ticks never overlap, and runs can only end in between, which makes more room, not less.
- The tick's one commit holds the new runs, the document without the ended runs and with the new ones, and the sleep.
- Only a start that `startIn` reports as `started: true` is added. A webhook may have used the key since the check.
- The group is stored with the start, so a changed configuration never changes what an old run counted as. A run whose
  group is no longer listed still counts for `maxActive`.
- A lowered limit stops nothing; it starts nothing until there is room.
- The document is at most `maxActive` entries, or what an earlier, higher limit left. It is not written when nothing
  changed.
- Looking a run up may reach `SchedulePort` through one new function. A listed run with no task record counts as ended.
- A poll that fails or times out starts nothing and changes no limits; ended runs may be dropped then or a tick later.

Known and accepted: runs started before limits were first set, or under an old name of the schedule, are not counted.

## Work items

1. `src/triggers/schedule.ts`: options, checks, the document, the tick. If the limit logic makes the file hard to read, it
   goes into `src/triggers/schedule-limits.ts`.
2. `src/host/host.ts`: the new port function. `src/index.ts`: exported types only if they changed name.
3. `examples/12-schedule-limits.ts`, no network and no model. Runs wait for events, so the example decides when one ends.
   It prints and checks: the trace above; a group that is full while another starts; a run that failed frees its place; an
   unlisted group reported while the others start; **closing and opening the host while the schedule is full starts
   nothing more**. It uses a fresh database under `data/` with its own name, removes only that, and ends by itself.
4. `apps/crm`, using the limits:
   - `intake.ts`: two schedules instead of `crm-intake`. `crm-research`: every 60 seconds, `maxActive: 3` (the app's
     `MAX_AGENTS`), groups PROFILE, BUSINESS_FIT, TECHNICAL, CONTENT 2 each, DESIGN_REVIEW and CHANNEL_HUNT 1 each; it offers
     only `run` items, with their type as the group. `crm-skip`: every 5 minutes, `maxActive: 2`, no groups; it offers only
     `skip` items. Both offer everything open. The group limits name every `ResearchType`, checked by the compiler.
   - `app.ts`: both schedules. `config.ts`: `MAX_OFFERED` goes; limits stay beside the other constants.
   - `twenty/work-items.ts`: `listOpenWork` takes the kind it is asked for. Round-robin across the types stays, so does the
     order inside a type. The rotation is kept per kind: one shared counter, advanced by two schedules, would let only half
     of the types ever lead. Fix its comments.
   - Start keys, inputs, tags, the workflow, the tools and every CRM query stay as they are. The old `crm-intake` task ends
     by itself at the next open; nothing handles it.
   - Nothing of `apps/crm` is run: it would reach the CRM. The type check and reading are the check. Never read `.env`.
5. Nothing else. `docs/guides/*`, `README.md` and `docs/plan.md` are written by the orchestrator.

## Out

`poll({ active })`, pausing, limits per workflow or per tag across the app, counting manual or webhook starts, a queue,
priorities, showing limits in the UI, HTTP API or CLI.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09 and 12 run. `data/` keeps every file that was there.
2. I10 holds, and with limits: no crash, restart or replaced schedule task makes a schedule exceed `maxActive` or a group.
   The report names the code for each of: a crash between poll and commit; a crash after the commit; a run ending between
   the lookup and the commit; a webhook taking the key in that time; a schedule task replaced at open.
3. A schedule without limits makes no extra reads or writes.
4. No `any`, no TODO, no tests, no new dependency.

## After it, by the orchestrator

- `docs/guides/schedule-intake.md`: the poll returns everything; `slice` and `MAX_OFFERED` go; limits and groups come in,
  with the warning that a waiting run keeps its place.
- `crm-research` uses two schedules, `crm-research` (`maxActive: 3`; PROFILE, BUSINESS_FIT, TECHNICAL, CONTENT 2 each; DESIGN_REVIEW and
  CHANNEL_HUNT 1 each) and `crm-skip` (`maxActive: 2`), because skip runs use no agent and must not take research places.
  `maxActive` equals the agent limit so that no run waits for a slot with old data. The poll orders round-robin across
  types.
