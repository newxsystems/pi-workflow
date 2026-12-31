# MP1: pause and resume

Agreed with the owner on 2026-12-31. First of the six steps in `docs/plan.md`, section "The next six steps". Subagents,
management tools and `ask` build on what this task makes.

Read `AGENTS.md`, `docs/plan.md`, this file, then `src/engine/agent-step.ts`, `answer.ts`, `workflow.ts`, `steps.ts`,
`waits.ts`, `slots.ts`, `session-doc.ts`, `events.ts`, `runs.ts`, `src/triggers/schedule.ts`, `src/host/host.ts`,
`src/host/lock.ts`, the routes in `src/host/http.ts`, and `examples/14-reminders.ts`. One task, one session. Report:
`docs/reviews/mp1-coder.md` (at most 100 lines). No tests, no real model call, no new dependency, no commit. **Never touch
`apps/`.**

## Problem

A run can only be cancelled, which is final. The owner wants to stop one where it is and let it go on later from the same
point, in the same sessions, with nothing repeated. The time limit of an agent step is a fixed clock time
(`agent-step.ts`, `ask`), so it also runs while an agent is paused and while the server is down.

## Rules

### Runs

1. **What is paused.** `runs.pause(id, { by? })` pauses a whole execution: the top-level run, every child run and every
   agent session in it. A child run's ID is refused with a message naming the top-level run, as `retry` does. An ended run
   is refused. Pausing a paused run, or resuming one that is not paused, changes nothing and says so.
2. **Stored.** The pause is one durable record per execution, written in the commit that answers the caller. It holds:
   paused or not, a number that grows with each pause, when, by whom, and the tasks that wait for the resume. It survives
   restarts.
3. **What still finishes.** The model answer being written, a tool call that is running, and an inline step that is
   running all finish, and their results are stored. When a running tool ends, the model may write one more answer. An
   answer accepted through `finish` ends its step as usual.
4. **What is held.** Every tool call that has not started, `finish`, `give_up` and calls made by a code mode script
   included; every new inline step, checkpoint and restore; every agent step that has not submitted its prompt; every
   follow-up prompt of a step.
5. **What keeps its clock.** `ctx.sleep`, `ctx.waitFor` deadlines, step retry delays and reminders keep their agreed time.
   What they lead to happens after the resume. An event delivered while paused is stored and is not lost.
6. **Slots.** A held agent step gives its slot back once its session is still, not before (I7). After a resume it queues
   like any other step. Its tool calls start only after it has a slot again.
7. **Resume.** `runs.resume(id, { by? })` continues every held step, tool call and run from where it stopped, in the same
   sessions. No prompt is sent twice and no finished tool call or step runs again.
8. **Cancel** of a paused run works at once and is final. A resume after it is refused.
9. **Status.** `RunStatus` does not change. A run and an execution carry `paused: { at, by } | null`, null once ended.
   A paused run still counts for a schedule's `maxActive` and groups.
10. **Events.** `run.paused` and `run.resumed`, each with `by`, on the top-level run.

### Time limits (every agent step, paused or not)

11. An agent step's `timeoutMs` counts only while the host is up and the step holds a slot. Time paused, time waiting for
    a slot and time the host was down do not count.
12. **Downtime.** The host writes the current time to `<database>.alive` every 5 seconds and on close. Opening adds the
    time since then to a stored total in `HostLimits`, in the commit that writes the host ID. A missing or unreadable file
    counts as no downtime. No database commit is made only to say that the host is alive.
13. An answer stored before the step handles its time limit counts as given in time.

### Schedules

14. `host.schedules.pause(name, { by? })`, `resume` and `list()`. A paused schedule does not poll. A tick already polling
    finishes. Missed ticks become one tick at the resume, and the rhythm stays (I10). The pause survives restarts. Runs
    the schedule started are not touched.

## Durable 1.6.0 facts (checked 2026-12-31; check them again where you use them)

- **A sleep's `until` destroys its keys.** When `until` passes, every key listed in that sleep that holds no value is
  marked expired. A later delivery to it returns `closed`, and sleeping on it again throws (`dist/signals.js`,
  `sleepWake`, `deliverSignal`, `checkSleep`). Today `read` sleeps on `answer-n` with `until: deadline`. If that deadline
  could still move, for example after downtime, the answer would be lost. So a sleep that lists `answer-n` must not have
  an `until`.
- **A key serves one wake.** A key that woke a sleep cannot be slept on again, but `readSignal` still returns its value. A
  step that queues for a slot a second time must continue its `slot-<n>` numbers, not start again at 0.
- **A signal sent before the sleep is kept**, and the sleep then wakes at once.
- **`beforeTool` can hold a call**: it returns `{ sleep: { signals } }`. Each wake runs the checks again from the top. A
  host open and a registry change also wake held calls, so the same key can be listed again if it was not used. It covers
  model calls and nested calls.
- **Several signals in one commit must start together.** A signal is a table write, and after the first table write
  `tx.signal`, `tx.task` and every scan throw. So all table reads come first, then all signals in one `Promise.all`, then
  `createTask`, `submit` and new entries. `tx.doc` works at any time.
- **Hooks cannot commit.** `HookApi` only reads. A held call therefore cannot register itself; whoever releases a session
  finds its calls in the session's `LiveDoc`: `tools[].taskId` and `nestedTools[].taskId`.
- **No hook can hold a model request**, which is why rule 3 allows one more answer.
- A task that ends while it owns live work stays `completing` until that work ends.

## Suggested design

Another design is fine if it keeps the rules; say so in the report.

- **Pause record**: a session-scoped document family keyed by execution ID, like `EventInbox`. The pause commit increases
  its number `n` and signals `pause-<n>` to each live agent step of the execution among the slot holders. The resume
  commit signals `resume-<n>` to each waiting task in the record and empties the list.
- **Agent step**, version 2 with a `migrate`:
  - `read` sleeps on the answer, abandoned, time-up and `pause-<n+1>` keys, without `until`. Whether the execution is
    already paused is read in the same commit.
  - **pausing**: after a pause signal, look again every second (`until` only, no keys) until the session is still: no
    model request or compaction is live, and every started call in `LiveDoc` is done or parked. An answer, a give-up or
    the time limit ends the step as usual.
  - **held**: one commit stores the time left, stops the clock, frees the slot, registers in the pause record and sleeps
    on `resume-<n>`.
  - **after the resume**: `acquire` again, then one commit that starts a clock with the time left and releases the
    session's calls. If the run was paused again meanwhile, back to held.
  - `acquire` and `ask` check the pause in their own commit. A queued step of a paused run leaves the queue and wakes the
    next one.
- **Gate**: a `beforeTool` hook in an extension every session selects. It holds a call while the execution is paused, or
  while the session's step is held or queued again. Its key is `go-<r>`, where `r` is the number of releases of that
  session, stored in `SessionDoc`. A release signals `go-<r>` to **every** unfinished call in `LiveDoc`, not only parked
  ones, and then increases `r`; otherwise a call whose hook has just decided to sleep is never woken.
- **Clock**: a small background task per running step, because of the first fact above. It sleeps until the limit. On waking
  it adds the downtime since it started, sleeps again if time is left, and otherwise signals the step. It ends when its
  step ended or was held. Its own stop key has the same trap: signal the key its record sleeps on now
  (`tx.task(id).state.signals`). It must not appear in any list of runs or operations.
- **Run task**: check the pause before running workflow code, before delivering the next result, and in the parking
  commit. When paused, store what changed and sleep on `resume-<n>`. The `finish` phase needs no change, because a reminder
  turn it creates holds itself.
- **Schedule**: a tick that finds its schedule paused sleeps on a resume key instead of polling.

A step that was already running at the upgrade keeps its fixed deadline until its next prompt.

## Invariants to trace

I2, I4, I5, I7, I8, I9, I10, I11, I13, I14, I16, and the new I19 and I20. Plus a crash at each point: after the pause commit
and before any step saw it; while pausing with a tool running; between the session becoming still and the held commit;
while held; between the resume commit and the slot; between the slot and the release of the calls; and two pauses in a row
with a resume between them that the step never saw.

## Work items

1. The engine as above. New files where a concept is new, for example `src/engine/pause.ts` and `src/engine/agent-clock.ts`.
2. HTTP: `POST /runs/:id/pause`, `POST /runs/:id/resume`, `GET /schedules`, `POST /schedules/:name/pause` and
   `POST /schedules/:name/resume`, with the bearer token like `cancel`.
3. CLI: `pause <run-id>`, `resume <run-id>`, `schedules`, `schedules pause|resume <name>`, all with `[--by NAME]` where it
   applies. `show`, `runs` and `events` print the pause.
4. Index: when an execution was paused, a filter for paused ones, and a new `INDEX_SCHEMA_VERSION`. UI: the word `paused`
   next to the status where a run's status is shown. The UI stays read-only.
5. `src/index.ts`: export the new public types.
6. `examples/23-pause.ts`: scripted model, no network, its own fresh database under `data/`, ends by itself. It prints and
   checks:
   - a pause while a tool runs: that tool finishes, the next call does not start, the slot becomes free and another run
     uses it; after the resume the call runs once and the run completes;
   - two tool calls in one answer, both held and both run once after the resume;
   - a pause during an inline step: its result is stored and the next step waits;
   - a child run held with its parent;
   - an event delivered while paused arrives after the resume;
   - an agent step with a short limit, paused longer than that limit, still completes;
   - the host closed while paused and opened again: still paused, then resumed;
   - a cancelled paused run; a refused resume; a refused child run ID;
   - a paused schedule that does not poll, then one tick at the resume.

## Orchestrator's checks

The owner allowed kill checks for this task (2026-12-31, plan D11). The orchestrator runs them after the review, from a
script outside the repository: `SIGKILL` at each crash point above, and a host that stays down longer than an agent
step's limit, which must still complete. The coder writes no such script.

## Out

Pausing one child run or one session alone; pausing the whole host; buttons in the UI; tools for agents (MG1); holding a
model request that is being retried after a provider error (it goes on until it succeeds, fails or reaches the time limit).

Known limits, to be documented and not solved: a code mode script stays in memory while its call is held, so its own
`timeout_ms` keeps running, and five kills in that state end it as any other script.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09, 12 to 18 and 21 to 23 run. `data/` keeps every file that was there.
2. The rules and invariants hold; the report names the code for each and what a crash leaves at each listed point.
3. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
