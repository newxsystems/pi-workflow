# M1b: execution records

Read `AGENTS.md`, `docs/plan.md`, `docs/tasks/m1-core.md`, then this file. Starts after M1 is accepted.

## Why

Durable drops a task's checkpoint and memos when the task ends. Today a run's operation keys, session names, step results
and delivery order are only in the checkpoint, so after the run ends nobody can tell which transcript was the coder and
which the reviewer. History that was not recorded cannot be recovered, so this comes before any real data.

No migration is needed: there is no data yet.

## Parts

Handed over and reviewed in two parts:

- **Part A, storage:** items 1 to 4, without trigger and tags. Also fixes the three open minors in
  `docs/reviews/m1-review-2.md`. Examples 01 and 02 still run. Report: `m1b-a-coder.md`.
- **Part B, records:** items 5 to 8 and the rest of the acceptance list. Report: `m1b-b-coder.md`.

Read your own code once at the end and fix real bugs. Do not polish: no defensive copies, no renames, no rewrites.

## Terms

- **Execution**: a top-level run and everything below it. Its id is the top-level run's id.
- **Run**: one workflow function being executed; the top-level run or a child run.
- **Session**: one agent conversation.

## Work items

1. **One conversation per execution** (D9). The commit that starts a top-level run creates an ownerless conversation with
   the default model, and creates the run in it. Child runs, agent turns, waits and timers are created in the same
   conversation (Durable's default for an owned task). Sessions are owned by the run that uses them. The root conversation
   is no longer used for runs. Cancelling still goes through the run's task.

2. **Run document.** A conversation document family, keyed by run id, in the execution's conversation, `history: "latest"`.
   It takes over `ops`, `order`, `sessions` and `steps` from the checkpoint, and holds: execution id, parent run and key,
   workflow, version, start key, trigger, tags, created and ended time, status, error. The checkpoint keeps only the phase
   and a counter.
   - It changes in the same commits as before.
   - Document writes alone do not count as progress for Durable's restart limit, so every stored fact also raises the
     counter in the checkpoint.
   - It is never retired. It can be read after the run completes, fails, is cancelled or faults.
   - A run the scheduler ended itself (fault, orphan) leaves its document at the last state; readers take the status from
     the task record, which is always right.

3. **Session document.** A conversation document in each session: execution id, run id, session name, agent name, tags.
   Written in the commit that creates the session.

4. **Task inputs** of agent turns, waits, timers and child runs carry `{ executionId, runId, key }`, and for agent turns
   the session name. Inputs survive the end of a task.

5. **Trigger.** `runs.start(workflow, key, input, { tags?, trigger? })`, with
   `trigger: { kind: "manual" | "webhook" | "schedule" | "retry"; name?: string; ref?: string }`, default `manual`. A child
   run has its parent instead. `runs.deliver(..., { by? })` records who answered.

6. **Tags.** Free-form `string → string`, per run.
   - Sources: `defineWorkflow({ tags })`, then `start({ tags })`, then `ctx.tag()`; later ones win. A child run starts with
     its parent's tags at that moment. `ctx.agent(..., { tags })` tags the session.
   - At most 32 per run; keys match `[a-z0-9][a-z0-9_.-]{0,63}`; values 1 to 256 characters. A bad tag fails the start, or
     the run, with a message naming it.
   - `ctx.tag()` runs on every execution of the workflow code; it writes only when a value changes.

7. **Event log.** Append-only entries of kind `wf.event` in the execution's conversation, data only (no `model`), written
   in the commit that makes them true. Every entry has `{ at, runId, type }` and, by type:
   `run.started`, `run.ended` (status, error), `run.cancel-requested`, `op.created` (key, kind, session, agent),
   `op.ended` (key, status, error), `step.attempt-failed` (key, attempt, error), `step.ended` (key, status, error),
   `event.delivered` (key, by), `tag.set` (key, value), `note` (key, data).
   - One tagged union type for all of them.
   - Never prompts, answers or step results: those are in the sessions and the run document. Error texts are cut at 2 KiB.
   - A rerun after a crash must not write an entry twice.
   - `ctx.note(key, data)`: at most 64 KiB, written once, its key shares the operation key space.

8. **Reading**, on `host.runs`:
   - `execution(id)`: the run tree; each run with its document's facts and its operations in order.
   - `sessions(id)`: every session of the execution, child runs included, grouped by run, with name, agent, tags, and
     token use and cost from Durable's usage document. One scan by owner conversation, not a scan of everything.
   - `events(id, { limit, cursor })`, oldest first.
   - `transcript(conversationId, { limit, cursor })`.
   - `list({ workflow })` scans by task kind, not through all tasks. `list()` merges the kinds of the registered workflows.

## Out

The search index, HTTP, live watching, UI, environments, tests of any kind.

## Acceptance

1. `pnpm check` is clean; all examples run.
2. `examples/03-records.ts`: a workflow with two sessions, two parallel child runs, tags, a note, a caught step failure and
   a delivered event. It closes the host after the run ended, opens it again, and prints the tree, the grouped sessions
   and the event log from storage.
3. I15 holds for completed, failed, cancelled and faulted runs; the report says which code keeps it for each.
4. The two reports, as in M1.
