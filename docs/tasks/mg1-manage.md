# MG1: management tools

Agreed with the owner on 2026-12-31. Third of the six steps in `docs/plan.md`. Built on MP1 and MS1.

No tests, no new dependency, no commit. **Never touch `apps/`.** Report: `docs/reviews/mg1-coder.md`.

## Problem

Runs can be managed from the CLI, HTTP and host code, but not by an agent. The owner wants to talk to a workflow that looks at
other runs and starts, answers, pauses or cancels them. There is no supervisor role: such an agent is an ordinary one that was
given tools (D14).

## Rules

1. **The tools** are exported as `manageTools`, one property each. An app puts the ones it wants into `defineAgent({ tools })`:

   | Property | Tool | Does |
   |---|---|---|
   | `listWorkflows` | `list_workflows` | names, versions, descriptions and input schemas |
   | `listRuns` | `list_runs` | the newest top-level runs, by status or workflow |
   | `readRun` | `read_run` | one execution: input, result, error, operations, children, sessions |
   | `readSession` | `read_session` | the messages of one session |
   | `startRun` | `start_run` | starts a run |
   | `sendEvent` | `send_event` | answers a `ctx.waitFor` |
   | `pauseRun`, `resumeRun`, `cancelRun` | `pause_run`, … | as `host.runs` |
   | `retryRun`, `branchRun` | `retry_run`, `branch_run` | as `host.runs` |

   `listWorkflows` is not in the owner's list, but without it an agent cannot know what it may start. For the same reason
   `defineWorkflow` takes an optional one-line `description`.
2. **The tool list is the permission** (D14). A tool works on every run of the database. Nothing else is configured.
3. **Not itself.** A tool never changes the execution it runs in: pause, resume, cancel and events for it are refused. An
   agent could otherwise lift the owner's pause or answer the approval its own run waits for. Reading it is allowed.
4. **Who.** Every change records `agent <name>, run <id>` as `by`; a started run has the trigger `manual` with that name.
5. **Crash.** A repeated call changes nothing twice. `start_run` uses the call's own task as start key, so it starts one run.
   The other changes are already safe to repeat.
6. **Cancel** waits for the end of the other run, but gives up when its own run is cancelled. Two runs that cancel each other
   must not wait for each other forever.
7. **Size.** A tool result is at most 30,000 characters and says when something was left out. Long texts inside it are clipped.
   `list_runs` gives 20 runs, `read_run` the last 50 operations of each run, `read_session` the last 30 messages; the first and the
   last can go further back.
8. **Input** of a start and the value of an event are JSON text, because models handle a free-form parameter badly.
9. Refusals are error results with the reason the host gives.

## Design

- `src/engine/manage-tools.ts`: the tools. They reach the open host through `HostLimits.hostId` and `agentHost()`, like steps do;
  `AgentHost` gets `runs` and `workflows`.
- `src/engine/manage-text.ts`: what the model reads of runs and messages, and the size limits.
- `runs.messages(conversationId)`: the model messages of one session, forks included. `findWorkflow` moves from `http.ts` to
  `src/engine/find-workflow.ts`, used by both.

## Work items

Engine, exports, README, and `examples/25-manager.ts`: a workflow the owner talks to with events. Its agent, played by a scripted
model, lists, reads, starts, answers, pauses, resumes, cancels, retries and branches other runs, and is refused its own.

## Checks

One DeepSeek Flash run of the same workflow through the CLI.

## Out

Rights per run or per person, background results delivered to the agent that started a run, search by content.
