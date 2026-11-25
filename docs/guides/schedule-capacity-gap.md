# Gap: a schedule cannot cap active runs or see them

Status: planned as `docs/tasks/m6c-schedule-limits.md`. This note is the context; that task is the
implementation. Companion to [`schedule-intake.md`](schedule-intake.md); written while planning the
`crm-research` port (M7).

## What a schedule can do today

`defineSchedule({ name, everyMs, timeoutMs, poll })` in `src/triggers/schedule.ts`. Each tick:

- calls `poll({ signal, now })` and takes the returned `{ workflow, key, input, tags? }` entries;
- skips an entry whose key already has a run, before checking its input;
- starts at most `MAX_STARTS_PER_TICK` (100) new runs, and reports the rest as waiting for the next tick;
- starts the runs and sleeps to the next tick in **one commit**;
- never overlaps ticks, and collapses missed ticks into one;
- reports a failed poll or one bad entry and keeps ticking.

`limits.agents` is the only concurrency limit, it is global to the app, and only agent turns hold slots
(`src/engine/slots.ts`, plan I7). Start keys are per workflow and permanent: a repeated key starts nothing, also
after a failure, a cancel, or a restart.

## What is missing

1. **`poll` sees no active runs.** It gets `signal` and `now` only. It cannot tell how much of the agent limit is
   free, which runs are still working, or which start keys are already occupied. It can only return candidates and
   let the start-key check discard them.
2. **No cap on active runs per schedule, per workflow or per tag.** `limits.agents` caps agent turns for the whole
   app, shared by every schedule, webhook and manual start. A schedule cannot say "at most two TECHNICAL runs".
3. **No pause.** A switch read by `poll` from the environment needs a restart; the guide's last section lists this.

Consequence: a poll that returns 100 candidates starts 100 runs (up to `limits.agents` working at once). Runs spend
no process while parked, but they occupy start keys, sessions and records, and one research type can take every
agent slot.

## What `crm-research` lost by moving here

The old Twenty coordinator had both a global and a per-type limit. `framework.twenty.example.json`:

| Column | States | Limit |
|---|---|---|
| `profile` | `twenty:run:PROFILE:0/1` | 2 |
| `business-fit` | `twenty:run:BUSINESS_FIT:0/1` | 2 |
| `technical` | `twenty:run:TECHNICAL:0/1` | 2 |
| `content` | `twenty:run:CONTENT:0/1` | 2 |
| `design-review` | `twenty:run:DESIGN_REVIEW:0/1` | 1 |
| `channel-hunt` | `twenty:run:CHANNEL_HUNT:0/1` | 1 |
| `skip` | all `twenty:skip:*` states | 2 |

`maxAgents: 3` was the global cap; each column its own cap. A `NO_WEBSITE` wave therefore produced a handful of skip
runs, not one run per company per type. The new schedule has no equivalent: `limits.agents: 3` plus
`MAX_OFFERED` is all there is.

## Workaround for M7 (no framework change)

- `listOpenWork` returns candidates in a stable order, round-robin across research types, and the schedule offers at
  most `MAX_OFFERED` (3) per tick.
- Order by the oldest `updatedAt` of the company, its rows of that type and its signals first, so a type that has
  not run moves up instead of being starved by a fixed alphabetical order.
- `MAX_OFFERED = limits.agents` keeps roughly one wave in progress; finished items leave the list because their
  plan becomes `DONE`/`SKIPPED`.
- A stuck item (no FAILED row, key occupied) is still returned by `listOpenWork` and takes a place in
  `MAX_OFFERED`; the schedule then discards it as an existing key. The poll cannot know, so the item keeps
  crowding the slice every tick. `pi-workflows retry <run-id>` is the manual escape.
- There is no pause switch in the app; stopping new offers needs a webhook or file switch read by `poll`, or a new
  framework feature. Runs already started continue.

This is fairness by ordering, not a cap. A large PROFILE backlog can still occupy all three agent slots while
TECHNICAL waits, and a person cannot see the intended per-type cap anywhere.

## Proposed additions (not built)

Two independent pieces; either alone helps.

### A. `poll({ active })`

The tick passes the runs this schedule started that have not ended:

```ts
poll: async ({ signal, now, active }) => {
  // active: { runId, workflow, startKey, tags, status, startedAt }[]
};
```

`poll` stays a reader: it subtracts what is active and returns the rest. This is the most flexible option and needs
no new cap semantics in the framework. The tick must find those runs without a full scan. The run document records
`trigger: { kind: "schedule", name }`, but `Runs` has no query by trigger today. Options: keep the ids of the starts
in the schedule task's checkpoint (bounded, pruned when terminal), or add an index over `trigger`. The checkpoint
is crash-safe because it is committed with the starts and the next sleep.

### B. Declarative caps

```ts
defineSchedule({
  name, everyMs, poll,
  maxActive: 10,                 // this schedule, all workflows
  capKey: (start) => start.tags?.["type"],   // optional grouping
  maxActivePerCap: 2,            // per capKey value
});
```

The tick refuses starts beyond a cap; the refused item is offered again next tick. `poll` does not change. This is
the smaller change for `crm-research`: `capKey` is the research type, `maxActivePerCap` 2, `maxActive` 3.

### Semantics to settle before either is built

- **What counts as active.** A run whose status is `running` or `waiting`; not `completed`, `failed` or `cancelled`.
  A top-level run started by the schedule; child runs do not count towards its cap.
- **Refuse or queue.** A start beyond the cap is not stored and is re-offered next tick, like the 100-start limit.
  No queue inside the schedule.
- **Manual starts.** `start`, a webhook or `retry` bypasses the schedule cap; the cap governs what the schedule
  starts. Otherwise a person cannot force work.
- **Crash.** The cap is computed from Durable state in the tick's commit, never from process memory, so a restart
  cannot over-admit.
- **Cost.** The count must not scan every run each tick. The checkpoint set or an index over `trigger` is the
  source; the index is a rebuildable copy and must not be the only source.
- **Pause.** A `paused` flag on the schedule definition, read in the tick, is separate from capacity; it should not
  need a restart if the owner wants one. Not part of this gap.

No tests (owner decision); the review traces a crash between a poll and its commit, a terminal run freeing a slot,
a start refused by a cap, and two ticks with the same candidates.
