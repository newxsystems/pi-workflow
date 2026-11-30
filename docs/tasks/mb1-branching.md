# MB1: checkpoints and branching

The owner asked for it on 2026-11-30. Design: `docs/future/branching.md` §1–§4 (B1 only; snapshots are MB2 and MB3).

Read `AGENTS.md`, `docs/plan.md`, the sections "Durable 1.6.0 facts" of `docs/tasks/m1-core.md` and
`docs/tasks/m3-agents.md`, `docs/future/branching.md`, this file, then every file in `src/engine/`, `src/index/`,
`src/host/http.ts`, `src/cli.ts`, `ui/data.ts` and the UI files that show `retryOf`, and `examples/08-search.ts`. One task,
one session. Report: `docs/reviews/mb1-coder.md` (at most 100 lines). No tests, no real model call, no new dependency, no
commit. **Never touch `apps/`**: it has the owner's uncommitted work.

## Goal

Continue a past execution from a chosen operation without running again what had completed before it, and without
changing the old execution.

```ts
async run(ctx, input) {
  const plan = await ctx.agent("plan", { agent: "planner", session: "main", prompt: input.text, schema: Plan });
  await ctx.checkpoint("after-plan");
  const code = await ctx.agent("code", { agent: "coder", session: "main", prompt: "...", schema: Code });
  ...
}
```

```
pi-workflows branch <run-id> --from <key> [--by NAME] [--json]
```

```
old run:  plan ✓ → after-plan ✓ → code ✗
branch --from code:   plan ⇠ → after-plan ⇠ → code ▶ live      (⇠ reused: no task, no model call)
```

## Rules

1. **`ctx.checkpoint(key)`** returns `Promise<void>`. An inline operation of kind `checkpoint`: claimed like every key
   (I1), stored in the run document in a commit, delivered in order (I4), counted in the operation budget (I13). It does
   nothing else. It exists so a branch point has a readable name; `show` lists it.
2. **`runs.branch(id, { from, by? })`**, `POST /runs/:id/branch` with body `{ "from": "<key>", "by"?: "<name>" }`, CLI
   `branch`. The result is like `retry`'s: started (with `started: false` for an existing branch), refused with a reason,
   or not found.
3. **Refused** with a reason: a child run; a run that has not ended (only completed, failed, cancelled); a workflow
   version not registered; a `from` key that is not an operation of the run (`ops`, `steps`, or a checkpoint); a source
   execution in which any session had an environment attached (MB2 lifts this for snapshotted workspaces; until then the
   workspace would be empty).
4. **Start key** `branch:<old id>:<from>`; a second identical branch returns the first one's run (as I9). Trigger
   `{ kind: "branch", name: by, ref: "<old id>", at: "<from>" }`. Same workflow, version and input. Tags: the old run's
   creation tags.
5. **What is reused.** Walk the old run's `order`. Every key **before** `from` whose outcome was **completed** is reused;
   failed and aborted ones are not (they run live, or I3 would replay the failure). If `from` was never delivered,
   everything delivered is the prefix. `from` itself and everything after run live.
6. **How it is reused.** The new run document is created already holding the reused facts, in the start commit:
   - steps and checkpoints: their `done` state copied;
   - agent, child, wait, sleep: an `OpRecord` that points at the **old terminal task**, marked with the source run
     (for example `reusedFrom: <old run id>`). The executor already reads outcomes with `runtime.getTask(op.taskId)`;
     a terminal task never changes, so no task is created and nothing runs. Such a task is never aborted, waited for,
     or counted as owned by the new run.
   - `order`: the reused keys, in their old relative order;
   - `opsCount`: the number of reused operations.
   The code may ask for a reused key with a different kind: the run fails with a message naming the key and both kinds.
   A reused key the code never asks for is ignored.
7. **Sessions.** For every session with at least one reused agent operation, the start commit forks its conversation
   with `tx.forkConversation(old, at, { ownership: { kind: "task", taskId: <new run id> } })`:
   - `at` is the newest entry before the input of the first **non-reused** agent operation of that session in the old
     run (its input has request id `agent-<task id>-1`; `tx.submissionByRequest` finds its entry), or the session's
     newest entry when no such operation exists;
   - the fork's documents that fork `"initial"` (`wf.session` and any other the engine keeps per conversation) are
     written for the new execution and run, as `createAgentTask` does for a new session;
   - the new run's `sessions` maps the name to the fork. Later agent operations on that session continue the fork;
     the old conversation never changes.
   Check every Durable call against `node_modules` types; never guess.
8. **Records.** The new execution is its own execution (D9). `show`, `search`, the index and the UI show
   `branch-of <id> at <key>` on the new one and `branched-by` on the old one, as they do for `retry`. A reused operation
   appears in the new run with status `reused` and its source run, with no cost (cost stays with the source). The index
   is a copy: change its schema version so an old index file is rebuilt.
9. Nothing in the old execution is written by a branch, also not its documents, tasks or conversations.

## Invariants to trace

I1, I2 (also: a reused operation never runs), I3, I4 (reused results are delivered in the old order before live ones),
I9 for branch starts, I11 (cancelling a branch never touches the old tasks), I13, I15. Plus a crash at any point of a
branch start: the start, its run document, its forks and its start index are one commit.

## Work items

1. `src/engine/context.ts`, `workflow.ts`, `run-doc.ts`, `state.ts`: `checkpoint`, reused `OpRecord`s, the kind check.
2. `src/engine/runs.ts`: `branch`. If the seeding makes the file hard to read, it goes in `src/engine/branch.ts`.
3. `src/index/*`: trigger kind `branch`, the links, reused operations.
4. `src/host/http.ts`, `src/cli.ts` (`branch`, and `show` marking reused operations and checkpoints), `ui/` (the two
   links only). `src/index.ts`: export new public types.
5. `examples/13-branching.ts`, scripted model, no network, its own fresh database under `data/`, removes only that, ends
   by itself. It prints and checks: a run with agents on one session, a checkpoint, a step, a child and a wait, that
   fails after the checkpoint; a branch from the failing key that completes with **no new model call for reused agent
   operations** (count the scripted model's calls) and with the session continuing from the fork (the scripted model
   sees the earlier turns); the old run unchanged; a second identical branch returning the same run; a refusal for a
   running run, a child run, an unknown key and a run with an environment; host closed and opened between branch start
   and its first live operation, still correct; `show` output of both executions.
6. Nothing else. `README.md`, `docs/plan.md` and `docs/future/*` are written by the orchestrator.

## Out

Workspace snapshots and restore (MB2, MB3), branching inside a child run, a changed input, the UI starting branches,
retention.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09, 12 and 13 run. `data/` keeps every file that was there.
2. The invariants above hold; the report names the code that keeps each one, and what a crash leaves at each point of a
   branch start.
3. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
