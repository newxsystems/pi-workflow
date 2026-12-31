# MP1 report: pause and resume

Built 2026-12-31 by Claude against `docs/tasks/mp1-pause.md`. No new dependency, no commit, nothing under `apps/`.

## Files

| File | What it does |
|---|---|
| `src/engine/pause.ts` | the durable pause record, one per execution and one per schedule; parking on it and waking from it |
| `src/engine/pause-runs.ts` | the two commits: pause and resume of one execution |
| `src/engine/pause-gate.ts` | the `beforeTool` hook that holds calls, their release, and when a session is at rest |
| `src/engine/agent-clock.ts` | the background task that tells a step its working time is used up |
| `src/engine/signals.ts` | all signals of one commit, sent together |
| `src/engine/agent-step.ts` | version 2: checks the pause in every phase, new phase `pausing`, no fixed deadline |
| `src/engine/workflow.ts` | the run stops before code, before each restore and before each delivered result |
| `src/host/alive.ts` | the `.alive` file and the downtime at open |
| `src/triggers/schedule-pause.ts`, `schedule.ts` | `host.schedules`, and a tick that parks instead of polling |
| `runs.ts`, `events.ts`, `http.ts`, `cli.ts`, `index/*`, `ui/*` | `paused` in answers, events, routes, commands, the index and the screens |

## Rules and where they hold

- **1, 8** `runs.ts pauseProblem`: only a live top-level run; a child, an ended or an ending run is refused.
- **2, 7** `pause-runs.ts`: record, signals and event are one commit, both ways.
- **3, 4** `pause-gate.ts beforeTool` holds each call that has not started; `workflow.ts parkPaused` each step, checkpoint and
  restore; `agent-step.ts` `ask` the first prompt and `read` each follow-up.
- **5** nothing touches sleeps, waits, retry timers or reminders; a run they wake parks before any code runs.
- **6** `suspend` frees the slot once `isStill` holds, in one commit; `SessionDoc.held` keeps calls held until the step has a slot.
- **11, 12, 13** `agent-clock.ts` counts from the grant of the slot and adds the downtime; `read` looks at the stored answer
  before the time limit.
- **14** `schedule.ts holdTick` keeps `dueAt`, so the rhythm stays and missed ticks are one.

## After a crash

| Crash | What the next open finds |
|---|---|
| after the pause commit, before a step saw it | the signal is stored; the step wakes on it, or reads the record in its next commit |
| while pausing, a tool running | Durable stores the tool as interrupted, as before MP1; the step looks again within a second |
| between rest and the held commit | the step still has its slot and suspends at the next look |
| while held | the run, steps and calls sleep on keys in the record or `LiveDoc`; a reopened call checks the gate again |
| between the resume and the slot | the step is in `acquire`, queued like any other |
| between the slot and the release | the step is in `read`; its next commit releases the calls |
| two pauses with an unseen resume between | the keys carry the pause number; a step always sleeps on the next one, and the record decides |

## Checks run

- `pnpm check` clean. Examples 01–04, 06, 08, 09, 12–18 and 21–23 exit 0.
- Random pauses, resumes and `SIGKILL`: 36 databases, no repeated call, no work after a pause, slots free for others.
- Same with calls held inside a code mode script: 12 databases, clean. In two, the kill hit running calls, so the script failed
  there and its later call never ran; that is how an interrupted call behaves without a pause too.
- Host down 3 s with a 2.5 s agent limit: 8 databases, all completed.
- Runs started by the version before MP1, killed, and finished by this one: 8 of 8.
- DeepSeek Flash: paused during its first tool, host killed, reopened, resumed through the CLI; each tool ran once.
- 400 steps: 123–128 ms before, 131–133 ms after.

## Review

A Claude Sonnet reviewer read the change and found two things. Fixed: a pause dropped sleeps, waits and retry delays that the
workflow had asked for but the run had not stored yet, so their time started again after the resume; `parkPaused` now creates
them (example 23, part 7). Kept, because it ends with the prompts that run at the upgrade: the last sentence below.

## Not solved, as agreed

A held script's own `timeout_ms` keeps running; a model request being retried after a provider error is not held. A session
configured before the upgrade has no gate until its next step, so a pause does not hold the calls of that one prompt.
