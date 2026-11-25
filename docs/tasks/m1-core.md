# M1: core engine

Read `AGENTS.md`, then `docs/plan.md` in full, then this file. Invariants I1–I14 are defined in the plan.

## Scope

In: project setup, `defineWorkflow`, the executor, `step`, `agent` (no tools), `child`, `waitFor`, `sleep`, agent slots,
start, cancel, deliver, read runs, `openHost()`, process lock, two examples.

Out (do not build): tests of any kind, HTTP, webhooks, schedules, CLI, tools, containers, workspaces, UI.

## Durable 1.6.0 facts

Read the types in `node_modules/@earendil-works/pi-durable/dist/**/*.d.ts` and the README in that package. Never guess an
API. Do not use the source in `/Users/ammi1378/Documents/OS/pi`: that is `main`, and it differs from 1.6.0.

- `runtime.commit()` returns nothing. Read new values from the next phase or keep them in a closure.
- `runtime.entry()` sees only the task's own conversation. Read another conversation's entry with `tx.entry()` in a commit.
- A commit's table reads, `tx.signal()` and submits come before its first table write, or they throw `ReadAfterWrite`.
  Documents may be read and written at any point.
- `conversation.submit(tx, draft)` admits a prompt inside a commit. With `notify: { taskId, key }` the task gets a
  `SubmissionSettled` signal. Prompt and sleep can then be one commit.
- `readSignal()` gives `{ value } | { expired: true } | undefined`. A key serves one wait, so each wait needs a new key.
- A `waiting` state with `policy: "any"` resumes when one task in `on` is terminal.
- A phase that returns without committing a changed state faults the task.
- Task records hold `endedAt`. Memos are part of the task record and are rewritten with it, so keep them small.
- A task that fails aborts the work it owns first. Abort runs bottom up.

## Work items

1. **Setup.** `package.json` (private, ESM, pnpm, exact versions, `@earendil-works/pi-durable`, `pi-ai`, `pi-schema`,
   `chord` at `1.6.0`; dev: `typescript`, `@types/node`), `tsconfig.json` (strict, `noEmit`, `erasableSyntaxOnly`,
   `verbatimModuleSyntax`, `noUncheckedIndexedAccess`, excludes `docs`), `pnpm check` (types).
   Install with scripts disabled.
2. **Executor** (`engine/workflow.ts`). As in the spike, plus:
   - Delivery order (I4). Operations that have an outcome are resolved one at a time, in the stored order first, then new
     ones by `endedAt` and task id. Between two, let the workflow run until it is quiet. The order is stored in the
     checkpoint by the commit that parks or ends the run. `step` results take part in the same order.
   - I1, I6, I13 with clear messages. A thrown error in the workflow ends the run `failed` with message and cause chain.
   - Input is checked against the workflow's schema at start, before anything is stored.
   - An unhandled rejection must never escape: an operation that failed but is not awaited yet must not crash the process.
   - When the invocation is aborted (close, cancel), stop without committing an outcome the workflow did not produce.
3. **Steps** (`engine/steps.ts`). `attempts` (default 1), `backoffMs` (default 1000, doubling, at most 5 minutes),
   `timeoutMs`; `fn` gets `{ signal, attempt }`. The wait between attempts is durable (a timer child), not an in-memory
   delay. Final result or failure is stored (I3). Two steps may run at the same time.
4. **Agent turn** (`engine/agent-step.ts`). Takes a slot, submits with `submit(tx, …)` in the commit that sleeps, reads the
   answer, validates, follows up (I8), releases the slot in the commit that ends it. `session` shares one conversation
   between steps of a run; two live steps in one session are refused with a clear message. Keep "read the answer" in one
   function: M3 replaces it.
5. **Slots** (`engine/slots.ts`). A durable FIFO queue (I7). A holder that ended without releasing (fault, orphan) is
   found and dropped. A waiter must not depend on one lost signal: it also wakes on a deadline and looks again.
6. **Waits** (`engine/waits.ts`). `waitFor` validates the delivered value against its schema at delivery; an invalid value
   is refused and the wait goes on. The deadline is fixed when the wait is created and does not move on restart.
7. **Runs** (`engine/runs.ts`). `start(workflow, key, input)`, `cancel(runId)`, `deliver(runId, stepKey, value)`,
   `get(runId)`, `list({ status?, workflow?, limit, cursor })`. The start index is one document per start key (a
   document family), not one growing document. `deliver` to a step the run has not reached yet is kept and used when it
   gets there; a second delivery answers `duplicate`.
   Statuses: `running`, `waiting`, `completed`, `failed`, `cancelled`.
8. **Host** (`host/host.ts`, `host/lock.ts`). `openHost({ database, workflows, models, defaultModel, limits, onReport })`
   returns `{ runs, close }`. Runs are background tasks of the root conversation. Two workflows with one name and version
   are refused. The lock (I14) survives `SIGKILL` of its owner: a stale lock never needs manual cleanup.
9. **Examples.** `examples/01-feature.ts` (the plan's review loop) and `examples/02-parallel-children.ts`, scripted model.

## Acceptance

1. `pnpm check` is clean.
2. Both examples run and print what their header says.
3. No `any`, no non-null assertions without a comment saying why, no TODO, no test files or test scripts.
4. `docs/reviews/m1-coder.md`: what was built, deviations from this file with reasons, open doubts, and for each
   invariant in scope the place in the code that keeps it (file and line).
