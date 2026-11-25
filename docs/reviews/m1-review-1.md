# M1 review 1

Scope (per owner): does the code do what `docs/plan.md` and `docs/tasks/m1-core.md` say. Quality, naming and
over-engineering are not judged. Method: reading every file in `src/` and `examples/`, Durable 1.6.0 `dist` types, README
and `harness/scheduler.js`. `pnpm check` is clean. `node examples/01-feature.ts` and `node examples/02-parallel-children.ts`
run and print what the coder reported. No file other than this report was changed.

## Verdict: FAIL

One major finding (F1: step results are not stored when the step finishes, so a finished step can run again after a
crash far from its own effect) and three minor findings. Everything else in scope holds.

## Findings

### F1 (major) Step results and failures are stored only when the run next parks; I2 and I3 break

- Where: `src/engine/steps.ts:155-174` set `steps[key]` in memory only; the only commit that writes `steps` is the parking
  commit `src/engine/workflow.ts:478-486`. The terminal commits (`:416-452`) store nothing, which is fine because nothing
  reads them later.
- Sequence: workflow runs `await ctx.step("charge", chargeCard)` (effect done, result only in memory), then
  `await ctx.step("report", twoMinuteJob)`. Process is killed during `report`. Neither step is stored. On restart the run
  executes from the top and `charge` runs again. With a loop of N effectful steps and no wait in between, a crash at step
  N repeats steps 1..N-1.
- Why it breaks the requirement: I2 "A finished `step` never runs again, also after SIGKILL"; I3 "A crash between the
  effect and its store runs the step again" names a window between the effect and its store, not a window that grows with
  every later piece of work; D10 "every fact is written in the commit that makes it true"; plan section 3 "`step` ... stores its
  result in the run". The coder's reason (a second commit "could race the park commit") does not hold: the executor is one
  sequential loop and `runtime.commit` is serialised on the Session line; a commit returning
  `{ status: "running", checkpoint }` with the changed `steps` (and `order`) is valid in Durable 1.6.0 (`NextTaskState`,
  `types.d.ts:209-216`) and the phase may go on running afterwards (`scheduler.js:2147-2163`: the no-progress fault compares
  only against the checkpoint the phase started with).
- Same cause, second effect: after such a crash the replay can take another path. `Promise.race([ctx.step("a"), ctx.agent("b")])`
  where `a` won, was not stored, and `b` ends before the restart: the re-run of `a` gets a new `finishedAt`, `b` is
  older, so `b` is delivered first (`order.ts:24-29`).
- Direction: commit the step outcome (and the order so far) in a `running` checkpoint commit when each step finishes or finally
  fails, then publish it to the workflow. Retry state (`retrying` plus its timer) can keep going through the parking commit.

### F2 (minor) Stale-lock take-over can leave two holders (I14)

- Where: `src/host/lock.ts:43-53`.
- Sequence (stale lock S after SIGKILL, processes A and B start together): A and B both get EEXIST and both read S (dead).
  A unlinks S and creates its lock (`wx`, line 29). B, which read S before that, unlinks (line 53) A's new lock and then
  creates its own. Both return a lock and both open the SQLite file. The coder lists this as doubt 1.
- Ruling (c): not acceptable as a final state, but minor: it needs two starts inside one filesystem round trip, and the
  common cases (live owner, sequential restart, same process twice, reused PID inside this process) are correct.
  Direction: take over by an atomic step that only one process can win (for example rename the stale file to a name
  containing the winner's token and re-read to confirm the content was the stale record), or re-check own token after creating.

### F3 (minor) A lock left by a dead owner whose PID is now used by another live process is never taken over

- Where: `src/host/lock.ts:44-48`, `:90-98`. `isAlive` is only `kill(pid, 0)`; EPERM counts as alive.
- Sequence: host is SIGKILLed or the machine loses power; lock file stays with pid 812. After the reboot (or PID wrap) an
  unrelated process has pid 812. `openHost` throws "already open in process 812". The task file says "a stale lock never
  needs manual cleanup". Only the same-PID case is handled (token set), not another live PID.
- Direction: store a boot id or process start time with the PID and treat a mismatch as stale.

### F4 (minor) An event delivered before its wait exists is dropped silently when it does not match the schema (ruling b)

- Where: `src/engine/runs.ts:171-175` (answers `delivered`), `src/engine/waits.ts:115-130` (refuses it later when the
  wait is created).
- Sequence: sender delivers `{ approved: "yes" }` to "approve" before the run reached `waitFor("approve", { schema })`. The sender is told
  `delivered`. At wait creation the value fails the schema, is discarded and the wait goes on. The sender never learns,
  nothing is reported through `onReport`, and the person who answered waits until the deadline.
- Work item 6 says an invalid value "is refused and the wait goes on". Refusal at delivery is impossible here (the schema is
  unknown until the workflow creates the wait), so keeping the value is right. What is missing is a trace of the refusal.
- Direction: report it (`onReport`), or keep it in the inbox document with a "refused" reason that a later `get`/log can show.

## Invariants (holds / does not hold, with place)

- I1 holds. `workflow.ts:158-185`: `fail` sets `fatal` before throwing, so a caught throw still fails the run (`:385`,
  `:413-421`). The message names the key. Kind clashes with stored ops and steps are also refused.
- I2 holds for agent, child, waitFor and sleep: results are read from the terminal child record by stored key
  (`workflow.ts:117-142`); an existing key never creates again (`:244`, `:262`, `:293`, `:320`). Agent turn replays use stable
  `requestId`s (`agent-step.ts:174`, `:204`). Fails for `step`: F1.
- I3 half holds: stored `done` and `failed` are replayed identically (`steps.ts:49-52`), retry waits are durable timers
  (`steps.ts:161-169`, `workflow.ts:205-221`). Store timing: F1.
- I4 holds as designed. Stored order first, then new outcomes by `endedAt`, task id, key (`order.ts:11-38`); one delivery per
  quiet point (`workflow.ts:381-409`); order stored at park (`:478-486`). Promise.all, race and any resolve the same way on
  re-execution provided the outcomes involved are stored, which is where F1 bites for steps. A retry timer is not in `waiters`, so it is never
  delivered.
- I5 holds. The run commits `waiting` with `policy: "any"` and holds no invocation (`workflow.ts:463-487`); waits and timers
  sleep (`waits.ts:65-74`, `:94`); agent turns sleep (`agent-step.ts:158-163`, `:177-182`). Durable counts restarts only for tasks that
  were running when the process died, and any committed state resets the count (`types.d.ts` `restarts` comment).
- I6 holds. `workflow.ts:456-460`. The run ends `failed` with the message (a Durable fault, reported as `failed` by `statusFromState`).
- I7 holds in steady state. FIFO queue in a session doc, head woken by signal and by a 1 s deadline (`agent-step.ts:114-164`),
  release in the ending commit (`:195`, `:213`, `:220`) and lazily for holders that faulted (`slots.ts:38-43`, `agent-step.ts:120-123`).
  Only agent turns take slots. Only a cancel window exists (see unproven 1).
- I8 holds. `agent-step.ts:39-101`: attempts 1, 2, 3, so two follow-ups, then the step fails with the validation text; follow-ups
  go into the same conversation in the same commit that sleeps.
- I9 holds. One family document per `workflow@version:key` and the run task are created in one commit (`runs.ts:93-117`);
  `start` returns after the commit; input is checked before anything is stored (`:100-105`).
- I11 holds. `runs.ts:123-130`; the run's abort handler (`workflow.ts:87-88`); Durable aborts all non-completed outcomes
  (`failed`, `aborted`, `faulted`) bottom up through owned tasks and owned conversations (`scheduler.js` `#planMarks`, `failedOutcome`);
  `AgentStep` abort frees the slot and wakes the next waiter (`agent-step.ts:218-222`). Cancel in each phase: queued for a slot (the
  sleeping task is aborted and removed from the queue), waiting for the model (the conversation's generation is aborted by the cascade),
  between steps (signal aborts, `workflow.ts:384`, `:411`; steps get the aborted signal, `steps.ts:83`), parked (abort invocation). A failing run calls
  `stepRunner.stop()` before committing (`workflow.ts:415`, `:423`, `:445`).
- I12 holds. Ops are found by key; new keys are created at the next park; stored results are not touched. Key-kind clashes fail with a message.
- I13 holds for the listed items: step result (`steps.ts:144`), start input and child input (`runs.ts:100`, `workflow.ts:263`), event value
  (`runs.ts:134`), agent answer (`agent-step.ts:65-76`), operation count (`workflow.ts:179-184`, `:193-203`; the 2,001st fails).
- I14 holds except F2 and F3.

## Durable 1.6.0 API use

- ReadAfterWrite: every commit puts table reads (`tx.task`, `tx.entry`) and `tx.signal` / `submit` before its first table write: park commit
  (`workflow.ts:463-487`: `sessionConflict` reads first, then `createConversation`, `createTask`; `tx.doc` is allowed after writes),
  `acquire` (`agent-step.ts:115-164`), `releaseSlot` (`slots.ts:35-57`), `read` phase (entry read, then release or `submit`), `ask`, `deliver`
  (`runs.ts:141-176`: reads, one `signal`, then document writes). No violation found.
- Signal keys: `slot-${n}` (n increments each recheck), `answer-${attempt}` (unique per task), `event` (one wait per wait task). Each key serves one sleep.
- A phase never returns without durable progress: `execute` ends in a terminal commit, a `waiting` commit, or a throw (I6, abort, close). A throw
  while the task has an abort mark or the Harness is closing is not a fault (`scheduler.js:2237`, `:2317`); this is how close during a step, cancel
  and reopen end cleanly. Close while a step runs: the step's signal aborts, the step result is discarded (`steps.ts:142`), the phase throws, no commit.
- Aborted or ended invocation: all commits reject; `execute` throws at `workflow.ts:384`/`:411`; no outcome is written that the workflow did not produce.
- Unhandled rejections: every waiter has a no-op catch (`workflow.ts:566`), `sleep` derives one (`:331`), step `running` and `tracked` chains are caught
  (`steps.ts:106`, `:114-119`), the workflow promise has both handlers. No escape found.
- Growth: `order`, `steps` and `ops` are bounded by the 2,000-operation limit. Session documents grow without bound: one `wf.start-index` per start key
  (needed) and one `wf.event-inbox` per `waitFor` ever created (`waits.ts:112`), never retired. Not a stated requirement; retention is M4 (note 3).

## Rulings on the declared deviations

- (a) Step results stored only at the next park: not acceptable, F1.
- (b) Event before its wait schema-checked only later: acceptable as design (cannot be done earlier); the silent drop is F4 (minor).
- (c) Stale lock take-over: finding F2 (minor); also F3.
- (d) Run result not size-bounded: acceptable. I13 lists step result, input, event value and agent answer, and none of them is the run result;
  a child's result lives in the child's task record, not in the parent's checkpoint. (Adding the bound is one line next to `toJsonValue` at `workflow.ts:424`
  if the owner wants it; not required by the plan.)
- (e) Cancelled, failed and faulted runs: acceptable. Durable aborts everything the run owns for any non-completed outcome; slots are freed by the abort
  handler of each agent turn; running steps get an aborted signal on cancel/close and `stop()` on fail. Host code that ignores its signal keeps running in the
  process (declared doubt 3); the engine can do nothing about it.

Other declared deviations: 4 (`closed` instead of `duplicate` once the run is terminal) is acceptable, a retried delivery to an ended run is final either way;
5 (retry timers count toward the 2,000) is correct; 7 (`AgentOptions` without `agent`) matches the task file; 6 and 9 are additions that do not break a requirement.

## Unproven, not findings

1. The cancel window: the `AgentStep` abort handler and the conversation's generation are siblings under the run and abort in parallel, so for a
   moment the slot can be free while the model request is still being cancelled; a waiter in another run could start inside that window.
2. A run whose workflow returns while it still has live operations (a lost `Promise.race` branch, an un-awaited `ctx.sleep`) becomes `completing`
   in Durable (outcome held until owned work ends), which `get` shows as `running`, and the slot of a leftover agent turn stays held. The plan does not say
   what should happen here.
3. Child runs have an owner, so `runs.get`, `deliver` and `cancel` answer `undefined` / `not_found` for them (`runs.ts:125`, `:143`, `:181`). A `waitFor`
   inside a child workflow cannot be answered from outside in M1. The plan does not require child addressing in M1.
4. `runs.list` scans every task of the root conversation (agent turns, timers, waits included) and filters in memory.
5. `StepRunner.stop()` is not called on the unexpected-error rethrow at `workflow.ts:395`; a step started in that case keeps running until the invocation signal fires.
