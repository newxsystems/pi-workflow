# MS1 report: subagents

Built 2026-12-31 by Claude against `docs/tasks/ms1-subagents.md`. No new dependency, no commit, nothing under `apps/`.

## Files

| File | What it does |
|---|---|
| `src/engine/subagents.ts` | one document per parent step (places, calls, sessions by name), one list per run, the signal to the parent |
| `src/engine/subagent-tool.ts` | the tool: checks and stores the call, waits for its step, hands over the answer |
| `src/engine/agents.ts` | `description` and `subagents` of a definition, checked |
| `src/engine/agent-step.ts` | a subagent's places, events and tools; the parent's clock stands still while it waits |
| `src/engine/agent-clock.ts`, `slots.ts` | a stopped clock; `releaseSlot` takes the document it works on |
| `src/engine/pause-gate.ts`, `pause-runs.ts` | `callHold` for a tool that wakes by itself; live steps are found by execution |
| `src/engine/session-doc.ts` | `createSession`, shared by steps and subagents |
| `runs.ts`, `events.ts`, `cli.ts`, `index/indexer.ts`, `ui/*` | operation kind `subagent` with `parent` |

## Rules and where they hold

- **1** `agents.ts checkSubagents`; `subagentExtensions` refuses an unknown agent or one without a description at open.
- **2, 4** `planOf` offers the tool only to a step that is not a subagent; `callers: ["model"]` keeps scripts away.
- **3, 8, 14** `openCall` creates session, step, call record, list entry and event in one commit.
- **6, 7** `slotsOf` gives a subagent the places of its parent's document, so `acquire` is the same code as for slots.
- **9** `resultOf`. **10** the step is owned by the tool call, so Durable ends it before its parent.
- **11** `awaitAnswer` stops the clock while a subagent works; `subagents-<n>` wakes the step when that changes (`subagentEnded`).
- **12** the tool asks `callHold` after its wake, because a woken call does not pass `beforeTool` again.

## After a crash

| Crash | What the next open finds |
|---|---|
| before the call's commit | nothing stored; the call runs again from the start |
| after it, before the wait | the call finds its record by its task ID and waits |
| while queued or working | the subagent is an agent step like any other |
| after the answer, before the parent's wake | Durable wakes the call; it reads the stored outcome |
| after the wake, before the result | the call runs again and gives the same result |
| in a pause | the call sleeps on the gate's key; the parent releases it once it has its slot |

## Checks run

- `pnpm check` clean. Examples 01-04, 06, 08, 09, 12-18 and 21-24 exit 0.
- Random `SIGKILL`, pauses and resumes with four subagent calls, two at once: 24 databases, 72 kills. No tool call ran twice, never
  more than two worked, nothing ran in a pause, the lead got all four answers every time.
- The same ended by a cancel: 20 databases, 36 kills. Every step ended once and the lead last.
- Host down 2.6 s with a 2.5 s limit for lead and subagents: 8 databases, all completed.
- DeepSeek Flash, one agent slot: two subagents at once, host killed while both used a tool, reopened. One was asked again by name,
  one gave up and was replaced by the lead, and the run completed.

## Review

A Claude Sonnet reviewer read the change: no blocker or major, three minor findings, all handled. A call whose tool was gone after a
restart stayed open and stopped its parent's clock for good: now the subagent's own end closes the call, and `awaitAnswer` drops
calls whose step the scheduler ended. A long answer was cut without a word: answers have a limit of 40,000 characters that the
subagent is told, and the tool's result has room for it. A name must start with a letter or digit: the rule now says so.

## Not covered

A tool call that a kill cuts off is reported to the model as interrupted, as everywhere; the model may then call it again.
