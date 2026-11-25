# M3 coder report

`pnpm check` is clean and examples 01 to 06 run. No database files were left behind.

## What was built, by item

1. Agent definitions and host binding
   - `src/engine/agents.ts:18-76` `AgentDefinition`, `defineAgent` (model, thinking, instructions, tools,
     environmentTools, maxTurns). Environment tools are the union read/write/edit/bash; unknown and repeated names
     are refused, and a tool listed twice in `tools` is refused.
   - `src/engine/agents.ts:78-126` per-open `AgentHost` registry, `hostToolsExtension`, reserved names and
     duplicate-tool refusal.
   - `src/engine/slots.ts:26-35` `HostLimits` now holds `{ agents, hostId }`; `src/host/host.ts:79-82`, `:151-156`
     writes a fresh random id in the openHost commit before scheduling resumes.
   - `src/host/host.ts:99-133` builds the built-in `default` agent, refuses two agents with one name, installs the
     answer, host-tool and environment extensions. `src/host/host.ts:167-178` installs the port under the host id.
   - `src/engine/workflow.ts:604-643` reads `agent`, `environment` and `timeoutMs` from `ctx.agent`;
     `:1076-1131` stores agent/environment in the session document in the commit that creates it.
   - `src/engine/agent-step.ts:145-192`, `:333-391` read the host id from `HostLimits`, resolve the definition,
     check the environment, configure the conversation and open the answer document in the same commit as the
     first prompt. Unknown agents and refused environments end the step as a stored failure.
   - No durable run, agent or schedule input holds a database path. Schedule tasks read the same host id
     (`src/triggers/schedule.ts:125-128`); `reconcileSchedules` matches schedules by name only.
   - `src/host/app.ts:16-52`, `src/cli.ts:163-167` pass agents and environments through `defineApp`/`serve`;
     `examples/05-app.ts:73` adds one simple local environment.

2. finish and give_up
   - `src/engine/answer.ts:24-70` per-session `AnswerDoc`: step, schema, failures, answer, give_up, open flag,
     abandoned signal key.
   - `src/engine/answer.ts:86-145` guards a tool call by the open document and its step; the same `failures`
     counter records refused finishes and is also advanced by a normal run without finish.
   - `src/engine/answer.ts:148-181` `finish`: schema check inside the tool, JSON-text fallback, 256 KiB bound,
     terminate result, later valid finish replaces the value.
   - `src/engine/answer.ts:183-217` `give_up`: all three fields, 16 KiB together, failure detail.
   - `src/engine/answer.ts:219` `AnswerExtension` offers both; both tools are `replay: "safe"`.

3. Host tools
   - `src/index.ts:48` re-exports `defineTool`.
   - `src/engine/session-doc.ts:52-58` `sessionOf(api, context)` returns execution, run, session, agent, tags,
     model/thinking/tools/environment.
   - `src/engine/agents.ts:104-126` one `wf.host-tools` extension with all agent tools; duplicate/reserved names
     refuse host start.
   - `src/engine/agent-step.ts:70-105`, `:359-367` each step configures exact extensions and tools; `:393-454`
     compares the resolved agent's names with the names `ask` stored in the session document (I16).

4. Environments
   - `src/engine/environments.ts:1-45` plain JSON reference, `EnvironmentDefinition` check/create/commandEnv,
     JSON equality.
   - `src/host/local-environment.ts:16-45` `localEnvironment`: absolute existing directory check, `NodeExecutionEnv`;
     `create` throws for a relative or missing cwd instead of falling back to home.
   - `src/host/local-environment.ts:47-64` read/write/edit/bash from pi-durable tools; bash prepare turns off
     inherited environment for local sessions.
   - `src/host/host.ts:91-98`, `:137-143` map kind to check/environment and build it from the stored session.
   - `src/host/host.ts:58` `openHost({ environments })`; a second kind only adds a host definition.
   - Environment on a session whose agent lists no environment tools is allowed and adds no tools.

5. Models
   - `src/host/models.ts:16-79` `openModels({ authFile? })`, built-in pi-ai providers, default
     `~/.pi/agent/auth.json`, read on every credential lookup.
   - `src/host/models.ts:21-74` literal API keys only; `!`/`$` keys and OAuth are refused with the provider name;
     `modify`/`delete` reject; file contents are never logged or stored.
   - `src/host/host.ts:135-138` sets `settings.retry` for a ~20-minute provider outage.
   - The store was tried by hand with a file under `data/` holding an invented key; a literal key resolved, an
     OAuth entry was refused with only the provider in the message, and the file was deleted.

6. Time limit
   - `src/engine/agent-step.ts:38`, `:350-351`, `:388` default one hour, deadline stored at the first prompt commit.
   - `src/engine/agent-step.ts:456-525` one read phase handles follow-ups, the shared deadline, abort, slot release
     and failure in one commit.

7. Records
   - `src/engine/session-doc.ts:5-38` session document holds model, thinking, tool names, environment and the host
     id that configured the last step.
   - `src/engine/workflow.ts:619` `op.created` carries the agent name; `src/engine/runs.ts:770` operation agent.
   - `src/engine/runs.ts:137-151`, `:466-474` `runs.sessions()` returns the new fields; HTTP returns the same shape.
   - `src/cli.ts:430-435` `show` prints agent and session.

8. Examples
   - 01/02/03/06 scripted models call `finish`; 01-06 pass.
   - `examples/06-agents.ts` refused then corrected finish, caught give_up, `sessionOf`, a host variable missing
     from a local command, write/read/bash, same session in a second step, session records.
   - `examples/07-real-model.ts` real model path written, never run; it does nothing unless
     `PI_WORKFLOWS_REAL=1`.

## Agent step, commit by commit

1. `acquire`: durable slot queue. A crash leaves the same queue state; a resumed step finds itself in it.
2. `ask`: reads the current host id, prepares the definition and environment outside the commit, waits for the
   session to be idle, then one commit updates the session document (agent, model, thinking, tools, environment,
   host id), configures the conversation, opens the answer document, submits prompt `agent-<taskId>-1` and stores
   `{ phase: verify, deadline }`. Atomic: no prompt without its answer document or session configuration.
3. `verify`: no preparation. It sleeps at once if an answer was already accepted before the deadline. Otherwise it
   compares the resolved agent's tool names with the names ask stored in the session document, but only when the
   host id is still the one that configured the step; a changed definition in a later process start is left for
   the next step. A same-start mismatch aborts the conversation and stores a failed step.
4. `read`: each wake reads the durable signal and the answer document. An accepted answer stored before the
   deadline completes the step even if the model run ended badly. give_up fails with detail. A deadline wake
   aborts the conversation, then still accepts an answer with `answeredAt <= deadline`; later answers change
   nothing. A normal run that ended without finish advances the shared failure count and gets a follow-up only
   while the count is below three. An `unanswered` submission or a model error/abort fails at once with its reason;
   that text is never put into a prompt. Every terminal path closes the answer document, releases the slot and
   appends `op.ended` in the same commit.
5. follow-up commit admits the next prompt, stores the increased failure count and the next read state together.
   Crash before it stores leaves the prior read; the same request ID is reused. Crash after it stores leaves the
   next read.
6. abort closes the answer document, releases the slot and appends `op.ended` after aborting the session run.

No prompt is submitted twice: the first and follow-up request IDs are deterministic and their commits carry the
state that prevents another submission. No answer is lost: finish writes the answer document before returning, and
the read phase checks that document before the submission result. No slot stays held: all terminal and abort paths
release it, and the acquire/release scans drop holders whose tasks are already terminal.

## Code that keeps the invariants

- I8: `src/engine/answer.ts:16`, `:126-145` counts a refused finish in `failures`; `src/engine/agent-step.ts:505-510`
  adds a normal run without finish to the same counter and fails on the third failure of either kind. A refused
  finish returns the validation errors and the model corrects in the same run.
- I16: `src/engine/agent-step.ts:70-105` builds the exact list from the resolved definition; `:359-367` configures
  it; `:428-450` checks the resolved agent's names against the session document's stored names. Environment tools
  are only included when the session environment is non-null.
- I17: `src/host/local-environment.ts:14-15`, `:37-44`, `:51-60`: commands inherit `false`, and the only variables
  are PATH, HOME, USER, SHELL, LANG, TMPDIR, TERM plus the names given to `localEnvironment({ env })`. The local
  example proves a host variable is absent. `src/host/models.ts:21-74` keeps credentials out of answers, logs,
  events, documents and reports.

## Deviations and notes

- The task says to check the resolved agent with `conversation.agent()`. An agent task's runtime only exposes a
  `ConversationHandle` without `agent()`. The host port therefore calls `Harness.conversation(id).agent()` for the
  session conversation (`src/host/host.ts:171-174`), and the step checks that result.
- A verify phase exists so the resolved-tool check can run after the configure+prompt commit without a second
  prompt commit.
- `ask` waits for the session conversation to be idle before opening a new answer document, so a late finish tool
  from the previous step cannot see the new step's document.
- A step that omits `agent` names the built-in `default`; later steps that reuse a named session must name that
  same agent. A step that omits `environment` keeps the session's stored environment.
- The third failed chance abandons the step immediately and signals it, so I8 does not wait for a long model run to
  end.
- Database paths are no longer durable: moving a database file keeps working because each open publishes a new
  host id in `HostLimits` and installs its ports under it.

## Open doubts

- The local command environment adds exactly the listed variables; shell discovery by the environment itself still
  uses the host process, not the command environment.
- Example 07 is type-checked but cannot be verified without the real key and was not run.
