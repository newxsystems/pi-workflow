# MG1 report: management tools

Built 2026-12-31 by Claude against `docs/tasks/mg1-manage.md`. No new dependency, no commit, nothing under `apps/`.

## Files

| File | What it does |
|---|---|
| `src/engine/manage-tools.ts` | the eleven tools, exported as `manageTools` |
| `src/engine/manage-text.ts` | runs, operations, sessions and messages as short text, and the size limits |
| `src/engine/find-workflow.ts` | moved out of `http.ts`, used by both |
| `src/engine/runs.ts` | `messages(conversationId)` |
| `src/engine/agents.ts`, `src/host/host.ts` | `AgentHost` carries the runs and workflows |
| `src/engine/context.ts`, `workflow.ts`, `bounds.ts` | the optional one-line `description` of a workflow |

## Rules and where they hold

- **1, 2** a tool is an ordinary host tool; `defineAgent({ tools })` decides, and a step's `tools` filter can narrow it.
- **3** `ownRun` compares with `SessionDoc.executionId`, which child runs and subagents share. A retry or branch of the own run
  is refused by `host.runs`, because the run has not ended.
- **4** `deskOf` builds `by` from the session.
- **5** every tool is `replay: "safe"`. `start_run` uses the key `tool:<task>`. A repeated event says that it already has its answer.
- **6** `cancelRun` races the end of the other run against its own abort.
- **7** `clip` and `clipResult`. **8** `parse`. **9** `refuse`.

## Review

A Claude Sonnet reviewer found seven things; all were handled. A cancel did not say who asked: `host.runs.cancel` takes `by`, and the event
carries it. A long `read_run` lost its newest operations and its sessions, and a long `read_session` its newest messages: both now
drop the oldest part. `start_run` that repeats after a crash looks for its run before it looks at the workflow. A refused event no
longer claims what it cannot know. The size limit includes the note about what is missing. A subagent that the scheduler ended is
closed by the call that waited for it, so the parent's clock always goes on.

## Checks run

- `pnpm check` clean, example 25 exits 0.
- DeepSeek Flash through HTTP: it listed the workflows, started and paused a deploy, approved and resumed it, reported the result,
  and was refused a pause of its own run. It answered that one with `give_up`, which ended the chat; the example workflow now
  catches a failed answer and goes on.
