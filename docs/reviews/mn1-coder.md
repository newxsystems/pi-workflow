# MN1 report: continuing sessions

Built 2026-12-31 by Claude against `docs/tasks/mn1-continue.md`. No new dependency, no commit, nothing under `apps/`.

## Files

| File | What it does |
|---|---|
| `src/engine/continue-session.ts` | where a session ends, why it cannot be continued, and the copy |
| `src/engine/workflow.ts` | the option `continues`; `prepare` reads the source before the commit that creates the step |
| `src/engine/agent-step.ts` | a step whose input carries a problem fails with it |
| `src/engine/session-doc.ts` | `continues`, and one place that fills a session's facts |
| `runs.ts`, `cli.ts`, `ui/*` | `SessionInfo.continues`; `show` also prints session numbers |

## Rules and where they hold

- **1, 2** `forkSession` uses `tx.forkConversation`, owned by the new run. Durable starts a copy with an empty usage document.
- **3** `createAgentTask` looks at the origin only when the run has no session of that name.
- **4, 5** `continueProblem`. **6** `sessionEnd`, and `AgentInput.problem`, so the workflow gets a `StepFailed`.
- **7** the copy, the session's facts and the step are in the run's parking commit.

## Checks run

- `pnpm check` clean, example 26 exits 0.
- Cost, 400 runs with one short question each, scripted model. New sessions: 6 to 7 ms and 16 KB per run throughout. A chain: 8 ms at
  the start and 17 ms at link 400, where the model saw 1,199 messages, and 15 KB per run. Reading the last session took 8 ms.

## Review

A Claude Sonnet reviewer found two things. Major: the end of a session and whether its agent works were two reads, so a source that ended
between them was copied from within its last turn. `restsAt` now takes only an entry that is the newest before and after it saw
the session at rest. Minor: the example did not show the refusal of a session with its own workspace; it does now.
