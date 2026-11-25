# M1 coder report

## What was built

M1 core engine on `@earendil-works/pi-durable` 1.6.0:

- `defineWorkflow` and the run executor: plain `async` code rerun from the top, child operations found by key, no
  phase machines in workflow code.
- `ctx.step`: inline host code, `attempts`, doubling `backoffMs` capped at 5 minutes, `timeoutMs`, and a durable
  `wf.timer` child between attempts. A result, a final failure and the retry state are each written in their own
  running checkpoint commit as soon as the step settles; the result reaches the workflow only after that commit.
- `ctx.agent`: one Durable conversation submission per turn in the commit that sleeps, schema-checked text answer,
  two follow-ups in the same conversation, slot release in the commit that ends the turn.
- `ctx.child`: a child workflow run owned by the parent run.
- `ctx.waitFor`: `wf.wait` sleeping on `wf.event` with a deadline fixed when the wait is created, and a per-operation
  inbox document for an event delivered before the wait exists. An early value that fails the schema at wait creation
  is reported through `onReport`, then the wait continues.
- `ctx.sleep`: `wf.timer`.
- Agent slots: session document `wf.slots` with a FIFO queue, a deadline recheck, dead-holder cleanup, and a durable
  `wf.host-limits` document written by `openHost` so a restart applies the host's current `limits.agents`.
- Runs: `start`, `cancel`, `deliver`, `get`, `list`; one start-index document per start key (a document family);
  statuses `running`, `waiting`, `completed`, `failed`, `cancelled`.
- Host: `openHost({ database, workflows, models, defaultModel, limits, onReport })` -> `{ runs, close }`; one SQLite
  file, workflow registry, background run tasks in the root conversation, root model configuration.
- One-writer lock: an exclusive transaction held for the host's lifetime on a small sidecar SQLite file. The operating
  system releases it when the process dies; there is no PID or stale-owner judgement.
- Two runnable examples with the faux provider, no network and no keys.

## Files

```
src/index.ts               public API
src/engine/workflow.ts     defineWorkflow and the run executor
src/engine/context.ts      WorkflowContext, StepFailed, workflow types
src/engine/steps.ts        inline steps, per-step commits, retry and timeout
src/engine/agent-step.ts   the agent turn task
src/engine/slots.ts        agent slots and the host limit document
src/engine/waits.ts        waitFor, sleep, the early-event inbox and refusal hook
src/engine/runs.ts         start, cancel, deliver, get, list
src/engine/order.ts        delivery order
src/engine/bounds.ts       256 KiB and 2,000-operation bounds, JSON checks
src/engine/schema.ts       schema compilation and error messages
src/engine/state.ts        checkpoint, operation and step records
src/host/host.ts           openHost
src/host/lock.ts           sidecar SQLite process lock
examples/01-feature.ts     review loop, approval, publish
examples/02-parallel-children.ts  parallel child runs and a join
```

No tests were written: the owner removed tests from the acceptance list and from the repository. There is no
`test` directory, no test script in `package.json`, and no test include in `tsconfig.json`.

## Checks

`pnpm check`:

```
$ tsc --noEmit
```

Both examples were run from the repository root:

`node examples/01-feature.ts`

```
Example 01: feature loop with review, approval and publish
the run waits for a person; no process is needed
approval: delivered
  publish F-1
hard feature: {"status":"published","rounds":2,"text":"some code"}
easy feature: {"status":"done","rounds":0,"text":"small change"}
```

`node examples/02-parallel-children.ts`

```
Example 02: parallel child workflows joined by the parent
acme: {"lead":"acme","parts":["research: [research] acme profile","research: [research] acme fit","research: [research] acme design"]}
globex: {"lead":"globex","parts":["research: [research] globex profile","research: [research] globex fit","research: [research] globex design"]}
```

Node prints its `ExperimentalWarning: SQLite is an experimental feature`; it is a warning, not a failure.

## Fixes after review 1

- **F1 (major): each step outcome now has its own running checkpoint commit.** `src/engine/steps.ts:159-203` commits
  a `done`, final `failed` or `retrying` state before publishing it; `#publish` is after the commit
  (`src/engine/steps.ts:162-164`, `:184-193`). `src/engine/workflow.ts:224-257` serializes the step commits and adds
  the step key to `order` in the same commit that stores the result or final failure
  (`src/engine/workflow.ts:231-257`). The result therefore reaches the workflow only after its stored order and state.
  The retry state records whether its timer is already counted (`src/engine/state.ts:20-27`); the timer task itself is
  created by the parking commit, so a crash before parking does not count it twice
  (`src/engine/steps.ts:183`, `src/engine/workflow.ts:206-221`). `StepRunner.stop` now waits for in-flight step commits
  (`src/engine/steps.ts:40-47`), and the executor awaits it on abort/close and before every park/terminal commit
  (`src/engine/workflow.ts:423-428`, `:456-459`, `:462-510`, `:518-547`). All final commits go through the same
  serialization chain (`src/engine/workflow.ts:224-229`), so neither a step commit nor a park/end commit overwrites
  the other, including several steps settling together.
- **F2 (minor): the stale-lock unlink race is gone.** `src/host/lock.ts:17-37` no longer unlinks a path; it opens a
  sidecar SQLite file with `node:sqlite` and holds `BEGIN EXCLUSIVE` plus a small `writer_lock` row through the host's
  lifetime. `src/host/lock.ts:40-50` rolls back and closes it on release. Two starters race on SQLite's transaction,
  not on a file path.
- **F3 (minor): a reused PID can no longer block a start.** The lock has no PID at all; the exclusive transaction is
  released by the operating system when the process dies, so there is no owner identity to judge. The `openHost`
  acquire and release points are `src/host/host.ts:36-37` and `:71-78`. No PID, grace or held-token code remains.
- **F4 (minor): an early event refused at wait creation is reported.** `src/engine/waits.ts:103-132` calls an
  `onRefused` hook with the validation reason and clears the inbox delivered flag; the executor collects the refusals
  (`src/engine/workflow.ts:150`, `:344-354`) and, after the wait-creating park commit, reports each one through
  `runtime.report` with the run ID, key and reason (`src/engine/workflow.ts:548-553`). The wait task is created with
  `hasInitial=false`, so the wait continues.

## Invariants in scope

Line numbers are the current lines in the files named.

- **I1 Keys.** `src/engine/workflow.ts:159-185` (`fail` and `claim` name the key; duplicate keys and the operation
  budget set a fatal message); `src/engine/workflow.ts:430-471` stops on that fatal and commits the failed run even if
  workflow code catches the throw.
- **I2 No repeats.** `src/engine/workflow.ts:117-142` reads every finished child by its stored ID and key;
  `src/engine/workflow.ts:278-373` finds an operation again by key and only creates a missing one;
  `src/engine/steps.ts:53-59` publishes a stored `done` or `failed` step instead of running it, and
  `src/engine/steps.ts:159-203` stores each new outcome before it can be replayed;
  `src/engine/agent-step.ts:165-185` submits with a stable `requestId`, and `src/engine/agent-step.ts:186-215` reads a
  settled answer instead of asking again.
- **I3 Steps.** `src/engine/steps.ts:122-203` stores `done`, `retrying` and final `failed` states and the step result
  bound; `src/engine/steps.ts:161-194` commits them before publishing, with the retry `wf.timer` counted in
  `src/engine/state.ts:20-27` and created at `src/engine/workflow.ts:206-221`; `src/engine/workflow.ts:231-257` writes
  the state, order and current checkpoint. A crash between the effect and that commit reruns the attempt (the
  documented at-least-once window); a later step cannot widen it.
- **I4 Determinism.** `src/engine/order.ts:14-38` delivers stored order first, then new outcomes by `endedAt` and task
  id; `src/engine/workflow.ts:108`, `:423-453` and `:556-570` deliver one waiter at a time and let inline steps finish
  first; `src/engine/workflow.ts:231-257` stores a step's delivery position in the same commit as its outcome, and
  `src/engine/workflow.ts:536-545` stores the order again at park.
- **I5 Parking.** `src/engine/workflow.ts:512-545` parks the run `waiting` on its child tasks without an invocation;
  `src/engine/waits.ts:46-70` sleeps on `wf.event` with the stored deadline; `src/engine/waits.ts:89-101` uses
  `runtime.sleepUntil` for time. Durable keeps `waiting` and `sleeping` tasks without process use.
- **I6 Not a step.** `src/engine/workflow.ts:512-516` throws `The workflow waits for a promise that is not a workflow
  operation; ...` when there is no create, live child or inline step.
- **I7 Limits.** `src/engine/slots.ts:15-56` defines the durable slots/holders/queue and `releaseSlot`;
  `src/engine/agent-step.ts:114-164` acquires a slot in a durable commit, keeps the FIFO position on a deadline
  recheck, and wakes the next turn; `src/engine/agent-step.ts:195`, `:213`, `:220` release the slot in the commit
  that ends or aborts the turn. `src/engine/slots.ts:26-32` holds the current host limit; `src/host/host.ts:59-60`
  writes it. `src/engine/workflow.ts:378-392` and `:521-524` refuse two live agent steps in one session.
- **I8 Schema.** `src/engine/agent-step.ts:39-101` reads the assistant answer, checks JSON, the 256 KiB bound and the
  schema, and allows at most attempts 1, 2 and 3 (two follow-ups); `src/engine/agent-step.ts:186-215` submits a
  follow-up into the same conversation with a new signal key and sleeps in the same commit.
- **I9 Starts.** `src/engine/runs.ts:66-121`: one start-index document per start key (a document family); the document
  and the run task are written in one commit (`:95`, `:106-116`); a second start reads the stored ID and returns
  `started: false` (`:95-98`). `start` returns only after that commit. Child runs use the same task input shape via
  `src/engine/workflow.ts:296-325`.
- **I10 Schedules.** Out of M1 scope (M2).
- **I11 Cancel.** `src/engine/runs.ts:123-130` marks the run, waits for its terminal receipt and returns the resulting
  status; `src/engine/workflow.ts:86-88` ends an aborted run as `aborted`; `src/engine/agent-step.ts:218-222` releases
  the slot in the abort commit. Durable aborts owned work bottom-up: child runs and their children, then the parent.
  A failing run commits `failed` and Durable aborts the work it still owns (`src/engine/workflow.ts:462-510`).
- **I12 Edits.** The Durable task name includes the workflow name and version (`src/engine/workflow.ts:76-80`); an
  existing operation is reused by key and its code/input is not replaced (`src/engine/workflow.ts:278-373`); the
  workflow input is cloned before workflow code sees it (`src/engine/workflow.ts:405`); the start index keeps its run
  (`src/engine/runs.ts:66-121`).
- **I13 Bounds.** `src/engine/bounds.ts:4-5` defines 256 KiB and 2,000; `src/engine/bounds.ts:45-64` refuses a JSON
  value above the byte bound; `src/engine/workflow.ts:165-185` counts workflow operations and `:194-203` plus
  `:206-221` count internal retry timers once, failing the run with the child-workflow suggestion;
  `src/engine/workflow.ts:296-325` bounds a child input; `src/engine/runs.ts:87-121` bounds a start input;
  `src/engine/runs.ts:132-177` bounds an event value; `src/engine/agent-step.ts:63-87` bounds an agent answer;
  `src/engine/steps.ts:143-149` bounds a step result.
- **I14 One writer.** `src/host/host.ts:36-37` acquires the lock before storage; `src/host/host.ts:71-78` releases it
  after close; `src/host/lock.ts:17-37` takes an exclusive transaction on the sidecar SQLite file, so the OS releases
  it on process death and a second process gets a busy error; `src/host/lock.ts:40-50` rolls back and closes on normal
  release. There is no stale PID, grace period or held-token state.
- **I15 Nothing lost at the end.** Not in M1. `src/engine/runs.ts:179-183` and `:245-274` still return the run's
  input, status, result, error and timestamps after terminal, but step/operation/session history is dropped with the
  task checkpoint. M1b is the milestone for records and I15.

## Deviations from `docs/tasks/m1-core.md`

1. **Runs are background tasks of the root conversation**, as work item 8 says. The plan's D9 and M1b's
   one-conversation-per-execution are not built. M1b is out of scope.
2. **A retry state commit reserves its timer count before the timer task exists.** The retry state is committed as
   soon as the step fails; the `wf.timer` child is created by the parking commit (`src/engine/workflow.ts:206-221`).
   The state's `counted` flag (`src/engine/state.ts:20-27`) makes a restart schedule the timer without counting it
   twice. The only at-least-once step window left is between the effect and its own outcome commit.
3. **An event delivered before its wait exists cannot be schema-checked at delivery**, because the per-wait schema is
   not known until the workflow creates the wait. The value is kept; `createWaitTask` checks it against the schema
   when the wait is created, refuses an invalid value (resets the delivered flag), reports it through `onReport`
   (`src/engine/waits.ts:103-132`, `src/engine/workflow.ts:548-553`) and the wait goes on. A direct delivery to an
   existing wait is checked at delivery by `src/engine/runs.ts:155-165`.
4. **A repeated delivery after the run is terminal returns `closed`**, not `duplicate`. While the run is live, the
   inbox delivered flag returns `duplicate` even after the wait task ended (`src/engine/runs.ts:150`).
5. **The workflow operation budget counts internal retry timers too.** They are durable child operations and enlarge
   the checkpoint; counting only user keys would let one step with many attempts bypass the I13 bound.
6. **`openHost` writes the current agent limit to a session document** and `wf.agent` reads it at each acquisition.
   This makes a restart apply a changed `limits.agents` to live runs. Holders already above a lowered limit are not
   killed early; they finish their turn, which is the only way to avoid aborting a paid model turn.
7. **M1 `AgentOptions` has `prompt`, `schema` and `session` only.** Agent names/definitions, environments and tags are
   M3/M1b. The `agent` field in the plan's example belongs to M3.
8. Extra guards, not features: `defineWorkflow` refuses empty names, `@` in names and non-positive versions;
   `runs.start` refuses a workflow object that is not registered in this host; `ctx.child` refuses an unregistered
   child workflow before creating its task; `RunInfo` returns clones of input and result.
9. The sidecar lock leaves a small SQLite file next to the database. It is not a lock judged by content; the OS
   transaction is the lock.

## Open doubts

1. **The sidecar lock relies on SQLite file locking.** A network filesystem that does not honour SQLite's locks, or
   deleting the sidecar file while the host runs, could let a second host create a new lock. The OS-released
   transaction removes the stale-PID problem itself.
2. **Step host code that ignores its abort signal** keeps running in the process after close or park; the engine stops
   reading its result, but cannot kill host code. A step that holds the event loop can delay process exit.
3. **A run result is not size-bounded.** I13 lists step results, inputs, event values and agent answers, not the
   workflow result or a child result. A workflow that returns a very large object will store it in the run task.
4. **A step effect is still at-least-once between the effect and its own commit.** The window is now the step's own
   commit, not every later piece of work. An effect with money or an external write needs its own idempotency.
5. **The session-conflict check happens at the park commit**, using fresh task records. Two live agent steps in one
   session are refused with a clear run failure. A workflow that catches every operation error cannot catch this
   because the run itself fails; that is deliberate.
6. **`runs.list` scans the root conversation's tasks** and filters top-level runs in memory. It is correct for M1 but
   is O(tasks) and will need the M1b/M4 index or a task-kind scan when executions move to their own conversations.
7. **I15 is not kept.** After a run ends, its operations, step results, sessions, tags and events are not readable.
   The run's own input/result/status/error are. This is the M1b milestone, not M1.
8. **No tests.** The owner's decision; confidence here comes from `pnpm check`, both examples, and reading the
   invariants. The examples use the faux provider and do not exercise the 2,000-operation bound, a real model error,
   a nested session conflict, a faulted agent task, or a crash between a step effect and its commit.

## Summary

Works: M1 core engine, per-step outcome commits, steps with durable retry, agent turns with slots/schema follow-ups,
child runs, waits and sleeps with fixed deadlines, cancel, start-key dedup, list/get, the OS-released sidecar lock,
and both examples.

Does not work / not built: HTTP, webhooks, schedules, CLI, tools, environments, tags/notes/search, and I15 history;
all are later milestones (M2/M3/M4/M1b). A step effect can repeat after a crash before its own commit; a future event
is schema-checked only when its wait exists, but its refusal is now reported; a terminal run answers a repeated
delivery `closed`, not `duplicate`.

Doubt: the sidecar lock depends on SQLite's file locking; a lowered agent limit does not abort turns already holding
slots; step host code that ignores its signal outlives the run.
