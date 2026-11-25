# M1b Part A coder report

Part A only: work items 1 to 4 without trigger and tags, plus the three open minors from
`docs/reviews/m1-review-2.md`. Part B was not started. No tests, test helpers or scripts were written.

## Checks

`pnpm check`:

```
$ tsc --noEmit
```

`node examples/01-feature.ts`:

```
Example 01: feature loop with review, approval and publish
the run waits for a person; no process is needed
approval: delivered
  publish F-1
hard feature: {"status":"published","rounds":2,"text":"some code"}
easy feature: {"status":"done","rounds":0,"text":"small change"}
```

`node examples/02-parallel-children.ts`:

```
Example 02: parallel child workflows joined by the parent
acme: {"lead":"acme","parts":["research: [research] acme profile","research: [research] acme fit","research: [research] acme design"]}
globex: {"lead":"globex","parts":["research: [research] globex profile","research: [research] globex fit","research: [research] globex design"]}
```

Node prints its `ExperimentalWarning: SQLite is an experimental feature`; it is a warning, not a failure.

## Work item 1: one conversation per execution (D9)

- `src/engine/runs.ts:108-135`: the start commit creates an ownerless conversation, applies the host's
  `defaultModel` to it with `configure()`, creates the run task in that conversation with `background: true`, and
  creates the run document in the same commit. The start index is still written in that commit.
- `src/engine/runs.ts:76-82` and `src/host/host.ts:66-71`: `createRuns` now receives `defaultModel`; the root
  conversation is no longer passed to it. `openHost` still creates the root (`host.ts:62-64`) but no run is created
  in it.
- Child runs, agent turns, waits and timers are still created with `ownership: { kind: "task", taskId: run }` and no
  explicit `conversationId`, so Durable's default puts them in the owner run's conversation:
  `src/engine/workflow.ts:264-269` (timer), `:371-385` (child), `:421-437` (wait), `:451-456` (sleep),
  `:688` (agent).
- Sessions are owned by the run that uses them: `src/engine/workflow.ts:669`.
- Cancelling still goes through the run task: `src/engine/runs.ts:143-149`.

## Work item 2: run document

- `src/engine/run-doc.ts:7-28` defines the document state: execution id, parent run id and key, workflow, version,
  start key, created/ended time, status, error, `ops`, `order`, `sessions`, `steps`, and `opsCount`.
- `src/engine/run-doc.ts:64-73`: `wf.run-doc` is a conversation document family, `history: "latest"`, keyed by the
  run id string, in the execution conversation.
- `src/engine/state.ts:31-38`: the checkpoint is now only `{ phase: "run", progress }`. `ops`, `order`, `sessions`,
  `steps` and `opsCount` are gone from it.
- `src/engine/workflow.ts:128-136`: an execution loads the committed run document and works on copies of its fields.
- `src/engine/workflow.ts:139-195`: `writeRunChanges()` writes only the dirty facts; `runningCheckpoint()` raises
  `progress` by one in the same commit, and `committed()` advances the local counter only after the commit resolves.
- Step commits write the run document and the raised checkpoint in one commit:
  `src/engine/workflow.ts:325-355`.
- The parking commit writes the new operations, sessions, order, steps and the raised checkpoint:
  `src/engine/workflow.ts:673-701`.
- Terminal commits write the document in the same commit as the terminal outcome (lines under “how runs end”
  below).
- The document is never retired; no `retireDoc` call for `RunDoc` exists.
- `runs.deliver` finds a wait operation in the run document instead of the checkpoint:
  `src/engine/runs.ts:161-166`.
- `runs.list` scans task records without the old root-conversation filter (`runs.ts:213-219`) because top-level
  runs no longer live in the root conversation. This keeps M1's `list` result working; Part B item 8 replaces it
  with the task-kind scan.

## Work item 3: session document

- `src/engine/session-doc.ts:5-22` defines `wf.session`, a singleton conversation document with execution id, run
  id, session name and agent name (`agent: null` in Part A).
- `src/engine/workflow.ts:667-677`: when `createAgentTask` creates a session conversation, it writes the session
  document in that same commit, together with the run document's `sessions` entry.

## Work item 4: task inputs

- `src/engine/state.ts:50-60`: `RunTaskInput` carries optional `executionId`, `runId` and `key`; a child run sets all
  three.
- Agent turn input: `src/engine/agent-step.ts:21-31` (`executionId`, `runId`, `key`, `session`, plus its existing
  conversation, prompt and schema), filled at `src/engine/workflow.ts:679-687`.
- Wait input: `src/engine/waits.ts:37-47`, filled at `:148-155`.
- Timer input: `src/engine/waits.ts:94-98`, filled from `src/engine/workflow.ts:264-269`, `:451-456` and the retry
  timer in `:253-273`.
- Child run input: `src/engine/workflow.ts:373-385`.
- Inputs are immutable task records, so they survive the end of a task.

## The three open minors

1. **A failed step commit is recorded and rethrown from the loop.** `src/engine/steps.ts:18-23` adds
   `commitFailed` to `StepHost`; `src/engine/steps.ts:198-205` calls it when a commit fails and the run is not
   stopped or aborted. `src/engine/workflow.ts:313-316` records the error and wakes the loop. The loop checks it
   before the end check (`workflow.ts:518-522`) and in the race rejection path (`:530-535`), so it can no longer be
   swallowed, park without the result, or reach the “not a workflow operation” message.
2. **The rethrow stops the step runner.** Both rethrow paths call `await stepRunner.stop()` first:
   `src/engine/workflow.ts:520` and `:533`.
3. **Only a busy database is reported as already open.** `src/host/lock.ts:35-38` distinguishes `SQLITE_BUSY` /
   `SQLITE_LOCKED` (`isBusy`, `:55-59`) from every other failure. Other failures now say “Could not take the
   database lock”, and a failure to open the lock file keeps its separate message (`:24-26`).

## Where the run document keeps its last state, per way a run ends

- **Completed.** `src/engine/workflow.ts:643-651`: the terminal `completed` commit calls
  `writeRunDoc(tx, "completed", runtime.now(), null)` in the same commit that stores the workflow result. The
  document has the final `ops`, `order`, `sessions`, `steps`, `status: "completed"`, `endedAt` and `error: null`.
- **Failed.** Four terminal paths write `status: "failed"`, the error text and `endedAt` in the terminal commit:
  a fatal workflow-programming error (`workflow.ts:612-627`), a workflow result that is not JSON (`:631-642`), a
  thrown/rejected workflow error with its cause chain (`:653-665`), and the two-live-agents-in-one-session conflict
  (`:679-682`). The document also keeps the final operations, order and step states.
- **Cancelled.** The run task's abort handler writes `status: "cancelled"`, `endedAt` and `error: null` in the
  commit that stores the `aborted` terminal outcome: `src/engine/workflow.ts:89-107`. Child run tasks run their own
  abort handlers, so each cancelled child document is updated too.
- **Faulted / orphaned.** There is no terminal commit of ours. The document stays at the last commit that wrote it:
  the start document (`runs.ts:121-135`), a step commit (`workflow.ts:290-302`), or a parking commit
  (`workflow.ts:673-701`). Its `status` then is still `running` or `waiting`; this is intentional per the task.
  Readers take the run status from the task record: `runs.ts:288-299` and `runs.ts:302-305` (also used by `list`), so
  a faulted run is reported as `failed` from the task outcome and an orphaned one from its task outcome too.

## Invariants in scope after Part A

- **I2 No repeats.** `workflow.ts:128-136` loads the operations and step states from the run document; `:160-192`
  finds each finished child by its stored task id and every step outcome from its stored state. New operations are
  created and recorded in one parking commit (`workflow.ts:673-701`), and a step result is committed before it is
  published (`steps.ts:165-201`, `workflow.ts:325-355`). A kill before that commit leaves no operation and no
  result; a kill after it finds both.
- **I3 Steps.** `steps.ts:165-201` writes `done`, `failed` or `retrying`; `workflow.ts:325-355` writes the same
  state and its delivery position to the run document in one commit, before `#publish`. A stored final failure is
  replayed from `steps` (`workflow.ts:775-793`), not run again. The retry timer remains a durable `wf.timer` counted
  through the stored `retrying` state (`steps.ts:182-186`, `workflow.ts:253-273`). The remaining at-least-once
  window is the step effect before its own commit, as documented.
- **I4 Determinism.** `order.ts:14-38` delivers stored order first, then by `endedAt` and task id. The order is in
  the run document and is written in the step commit (`workflow.ts:325-355`) and the parking/terminal commits
  (`:673-701`, `:628-665`); a step's key and outcome share one commit. `workflow.ts:594-597` delivers one result at a
  time and lets inline steps finish first.
- **I5 Parking.** `workflow.ts:673-701` parks the run `waiting` on its child task ids with no invocation; the run
  document is storage only. Waits and sleeps keep their existing durable sleeps (`waits.ts:51-108`).
- **I11 Cancel.** `runs.ts:143-149` aborts through the run task. `workflow.ts:89-107` writes the cancelled document
  in the abort commit; `agent-step.ts:224-228` releases the slot in its abort commit. Durable aborts owned children
  bottom-up, so each child run's own abort handler writes its document too.
- **I15 Nothing lost at the end.** The run document is never retired and holds `ops`, `order`, `sessions`, `steps`,
  and the run facts; each session has its `wf.session` document (`session-doc.ts:14-22`); task inputs survive as
  task records. Part A stores them for completed, failed, cancelled and faulted runs; the reading API is Part B.
- **I1, I6, I7, I8, I9, I12, I13, I14** keep their M1 code paths. The changes either move where the run facts are
  stored or add fields to inputs; the key/operation checks (`workflow.ts:212-250`), the “not a workflow operation”
  failure (`workflow.ts:598-602`), slots, agent answer validation, the start index (`runs.ts:94-100`), the workflow
  version in the task name, the existing bounds and the process lock are unchanged apart from the minor-3 message.

## Deviations from `docs/tasks/m1b-records.md`

1. **Trigger and tags are absent.** Required by the Part A split. `RunDocState` has no `trigger` or `tags`, and
   `SessionDocState` has no `tags`.
2. **`opsCount` lives in the run document.** The task lets the checkpoint keep only the phase and a counter, but
   the 2,000-operation budget must survive restarts, so it moved with `ops`/`steps` into `RunDocState`
   (`run-doc.ts:26-27`).
3. **The session document's `agent` is always `null` in Part A.** M1 and Part A have no agent definitions or
   `agent` field on `ctx.agent`; `defineAgent` is M3. The field exists (`session-doc.ts:9-10`) and is written, but
   there is no name to put in it yet.
4. **A child run's task input `runId` is the parent run id, not the child's own id.** Durable 1.6.0 assigns a task
   id only when `tx.createTask()` returns it, so a task cannot carry its own id in its immutable input. The parent
   writes `runId: task.id` (the parent) and `key` (`workflow.ts:373-385`); the child's own id is its task record
   id. Its run document records this as `parentRunId`/`parentKey` (`workflow.ts:386-400`).
5. **`runs.list` temporarily scans all task records.** Removing the root-conversation filter keeps the M1 list
   behavior after runs moved out of the root. The task-kind scan is Part B item 8; this is not a new reading API.
6. **`runs.deliver` reads the run document, not the checkpoint, to find the wait operation**
   (`runs.ts:165-166`). The checkpoint no longer contains `ops`.
7. **Terminal commits also write the document's final `order` and `steps`.** This makes the final delivery order and
   final step state readable after the run ends, which the checkpoint used to lose at terminal.
8. **`runs.get` and `runs.list` still read status, input, result and error from the task record**
   (`runs.ts:200-235`, `:302-328`). The document is storage for Part B; it is not used to compute `RunInfo`.

## Open doubts

1. **No records reader exists yet.** Part A stores the run and session documents, but `host.runs.execution()`,
   `sessions()`, `events()` and `transcript()` are Part B. I15's “can still be read” is therefore not exposed by
   Part A; the data needed for it is stored and never retired.
2. **A missing run document faults the run** (`workflow.ts:128-129`). The task says no migration is needed because
   there is no data yet. If an M1 database with a live run were opened, that run would fault; `deliver` would create
   a default document for it (`runs.ts:165`, `:272-286`), which would not contain its old checkpoint operations.
3. **The base threshold is count-based.** `run-doc.ts:72-80` compares `deltasSinceBase` to the number of stored
   operation, session and step entries. A pure step run therefore keeps one small delta per step until a commit that
   adds no entry (park or terminal) writes a base; the chain is linear, not quadratic.
4. **The abort document write is the only thing that makes a cancellation visible in the document.** If that write
   fails, Durable sees a failing abort handler; the run would fault or orphan rather than be reported cancelled.
   Normal storage failures already fail the whole Session.
5. **The document's `status` can lag the task while the run is working.** Between the commit that resumes a run and
   its next step or park commit, the document still says `waiting` while the task is `running`. Readers use the task
   record for status, as the task requires.
6. **Fault and cancellation were reasoned, not exercised.** No tests are allowed, and the two examples only run
   workflows to completion. The abort handler's document write, the failed terminal document write and the fault
   “last state” behavior have not been demonstrated.
7. **Child input `runId` is the parent.** This follows from Durable's create-time id assignment; it is recorded the
   same way in the child's run document, but a reader that expects `runId` to be the child's own id would be wrong.

## Fixes after review

1. **Run document growth.** The run document is now written through `writeRunChanges()` (`src/engine/workflow.ts:139-195`), which keeps dirty sets for operations, sessions and step states plus the count of order keys already written. Every commit writes only `doc.ops[key]`, `doc.sessions[name]`, `doc.steps[key]`, pushes only new `doc.order` keys, and writes `status`, `endedAt`, `error` and `opsCount` only when they differ (`workflow.ts:157-184`). `markWritten()` clears the dirty marks only after the commit resolves (`workflow.ts:186-195`); a rolled-back commit leaves them dirty, and a newer step state replacing one captured for an in-flight commit stays dirty. The park and terminal commits flush all dirty facts and remaining order keys (`workflow.ts:612-665`, `673-701`), so a step result already stored by its own commit is never rewritten or lost by a later step, park or terminal commit. `StepRunner` marks each state change through `stepChanged` (`src/engine/steps.ts:22-23`, `:87-88`, `:165-168`, `:186-190`, `:196-198`), and the executor supplies it at `src/engine/workflow.ts:369-371`. `RunDoc.checkpointWhen` (`src/engine/run-doc.ts:72-80`) now stores a complete base once `deltasSinceBase` reaches the number of stored operation, session and step entries; order keys count on both sides (one push per delta, the same keys in a base) and are left out. This keeps the document linear and bounds replay.
2. **SQLite extended result codes.** `src/host/lock.ts:55-61` compares the primary result code, `errcode & 0xff`, so `SQLITE_BUSY` and `SQLITE_LOCKED` are recognised whatever extended code (`SQLITE_BUSY_SNAPSHOT` and others) accompanies them. Every other failure still gets the separate “Could not take the database lock” message.
3. **One clock for the run document: the harness clock everywhere.** `openHost` now passes `Date.now` as `HarnessOptions.now` and the same function to `createRuns` (`src/host/host.ts:37`, `:55`, `:71`); `RunsOptions` carries it (`src/engine/runs.ts:77-87`) and `runs.start` uses `now()` for the initial `createdAt` (`runs.ts:134`). Child document creation (`workflow.ts:454`), terminal `endedAt` (`workflow.ts:619`, `:636`, `:646`, `:659`, `:680`) and the abort handler (`workflow.ts:98`, `:103`) use `runtime.now()`, which is the same harness clock. No run-document timestamp comes from `Date.now()` directly any more.

## Summary

Part A moves every run's durable facts out of the task checkpoint into a never-retired `wf.run-doc` document in a
per-execution conversation, creates that conversation with the default model at start, records each session in its
own `wf.session` document, and puts `{ executionId, runId, key }` (plus the session name for agent turns) into the
inputs of agent turns, waits, timers and child runs. The checkpoint is now only a phase and a progress counter. The
three M1 minors are fixed: step-commit failures reach the loop and stop the step runner, and the process lock only
calls a busy database “already open”.

Completed, failed and cancelled runs write their final document state in the terminal commit; faulted and orphaned
runs keep the last state they committed, and status is always taken from the task record. `pnpm check` is clean and
both examples run. Part B's reading API, triggers, tags and the event log were not built.
