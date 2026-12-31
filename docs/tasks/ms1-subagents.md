# MS1: subagents

Agreed with the owner on 2026-12-31. Second of the six steps in `docs/plan.md`, "The next six steps". Built on MP1.

No tests, no new dependency, no commit. **Never touch `apps/`.** Report: `docs/reviews/ms1-coder.md`.

## Problem

An agent can only do its work itself, in its own context. Some agents should be able to hand parts of it to other agents and
get back only the answers. Few agents will have this, and the app sets the limits for each one.

## Rules

1. **Definition.** `defineAgent({ subagents: { agents, atOnce, total } })`. `agents` names agents of the same app; `atOnce` and
   `total` are integers of 1 or more. All three are required. A new optional `description` says in one line what an agent is
   good for; `openHost` refuses a name in `agents` that is not defined or has no description.
2. **The tool.** Such an agent gets one tool, `subagent({ agent, task, name? })`. Its description lists the agents it may call.
   A step's `tools` filter can take it away like any tool of the agent. Scripts of code mode cannot call it.
3. **A subagent** is an agent step with its own new session: its agent's own model, instructions and tools. It starts with the
   task text only. It shares the parent session's environment. Its answer is one text of up to 40,000 characters, stored
   through `finish`.
4. **It never gets** the `subagent` tool or the reminder tools, whatever its agent has.
5. **Waiting.** The parent's call waits for the answer without holding an invocation. Several calls in one answer run at the
   same time.
6. **Limits.** Both count per step of the parent. Calls above `atOnce` queue, first come first served. After `total` calls the
   tool answers that none is left. A call refused for its arguments does not count.
7. **Slots.** A subagent takes no agent slot (D15). Its parent keeps its own while it waits.
8. **Names.** Each subagent has a name within the parent's step: the one given (`[A-Za-z0-9_-]`, up to 40, first a letter or digit), or `<agent>-<n>`. The
   answer says it. A later call of the same step with that name and the same agent continues the session. Another agent under
   the name, or a call while it still works, is refused. The next step of the parent starts without subagents.
9. **Failure.** A subagent that fails gives the parent an error with the reason. The others go on.
10. **End.** The parent's end, its time limit or a cancel ends its subagents first (I11). Transcripts stay (I15).
11. **Time.** A subagent has its own time limit, the same length as its parent's step has, counted from when it starts to work.
    The parent's limit stands still while at least one of its subagents has not ended.
12. **Pause.** A pause holds subagents like every agent step. An answer that arrives while paused reaches the parent after the
    resume, when it has its slot again.
13. **Restart.** Nothing is lost or started twice: a subagent goes on, and the parent's call finds it again.
14. **Records.** A subagent is an operation of the run, kind `subagent`, key `wf:subagent:<id>`, with `parent` = the key of the
    agent step that called it and session `<parent key>/<name>`. It has `op.created` and `op.ended`, and its session, tokens and
    cost count like any other.

## Durable 1.6.0 facts (checked 2026-12-31)

- **A child task lives in its owner's conversation** (`session/transaction.js createTask`). A step owned by the tool call lives in
  the parent's session, not in the execution's conversation; what it writes for the execution must name that conversation.
- **A call may only wait for tasks it owns** (`harness/tool.js park`).
- **A call that parked itself does not pass `beforeTool` when it wakes** (`tool.js`, phase `parked`). So this tool must look at the
  pause itself before it hands over an answer.
- `callers: ["model"]` keeps a tool away from scripts.
- Table reads, then signals, then creations, within one commit (see MP1).

## Design

- `src/engine/subagents.ts`: one session-scoped document per parent step (key: its task ID). It holds places and a queue, the
  same shape as the slots; the calls with their child step, name and whether they are open; the sessions by name; and a
  counter that names the signal `subagents-<n>`, sent to the parent step when the first call opens or the last one closes.
- `src/engine/subagent-tool.ts`: the tool, one extension per agent that has subagents (`wf.subagents.<agent>`), because the
  description and the allowed names differ. First run: one commit checks the limits, creates session and step, and records the
  call under the tool task's ID, so a rerun finds it. Then it waits for the step. On the wake it stays held while the gate is
  closed, then returns the answer. The subagent's own end closes the call.
- Agent step: `input.parent = { step, atOnce, records }` marks a subagent. `acquire` and `releaseSlot` use the parent's document
  instead of `Slots`. Its events go to `records`, the execution's conversation.
- The parent's clock: the step itself stops and restarts it, woken by `subagents-<n>`; a stopped clock is only the time left.
- `runs.pause` looks for live steps by execution, not by conversation.
- A run document of subagents (`wf.subagent-list`) so that `runs.execution` finds them with one read per run.

## Crash points

Between the call's start and its commit; between the commit and the wait; while queued for a place; between the subagent's end
and the parent's wake; between the closing commit and the tool's result; the same with a pause in between; a cancel in each.

## Work items

Engine as above; `ExecutionOperation.parent`; `show`, the UI's run tree and the index with the new kind; `openHost` checks;
exports; README; `examples/24-subagents.ts` with a scripted model: two at once and a third queued, a continued name, `total`
used up, a failing one, a parent with a limit shorter than its subagents' work, pause and restart in the middle, cancel.

## Orchestrator's checks

Kill checks (owner, 2026-12-31): random kills and pauses with subagents at work; no subagent starts twice, no tool call runs
twice, the parent always gets every answer. One real DeepSeek Flash run.

## Out

Subagents in the background (a run is that, MG1), subagents of subagents, a model per call, progress of a subagent inside the
parent's transcript.
