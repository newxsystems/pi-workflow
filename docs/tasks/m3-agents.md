# M3: agents, tools, environments, models

Read `AGENTS.md`, `docs/plan.md`, the section "Durable 1.6.0 facts" of `docs/tasks/m1-core.md`, then this file and every
file in `src/`. One task, one session. Report: `docs/reviews/m3-coder.md` (at most 150 lines).

Read your own code once at the end and fix real bugs. No polishing. No tests of any kind. No real model call: never read
`auth.json`, never run `examples/07-real-model.ts`.

## More Durable 1.6.0 facts

- With no selection, a conversation gets every installed extension and all their tools. `configure()` with `extensions`
  and `tools` as arrays selects exactly those, by name; a name that is not registered is skipped silently.
- A tool result with `control: { terminate: true }` ends the run only when every result of the round asks for it.
- A tool that is not `replay: "safe"` is not run again after a crash; the model is told it was interrupted.
- `settings.retry` retries model errors with a durable backoff. `maxTurns` ends a run `unanswered` with `turn_limit`.
- `HarnessOptions.env` builds a conversation's environment at each use and can read its documents (`target.read`).
- `NodeExecutionEnv` and the `bash` tool pass the whole `process.env` to commands. `createBashTool({ prepare })` can turn
  that off with `inheritEnv: false`.

## Work items

1. **Agent definitions** (`engine/agents.ts`).

   ```ts
   export const researcher = defineAgent({
     name: "researcher",
     model: { provider: "opencode-go", modelId: "deepseek-v4.1-flash" },  // default: the host's defaultModel
     thinking: "high",                                                    // default "off"
     instructions: "...",
     tools: [lookupLead],                  // host tools; default none
     environmentTools: ["read", "bash"],   // offered when the session has an environment; default none
     maxTurns: 60,                         // default 50
   });
   ```

   - `openHost({ agents })` and `defineApp({ agents })`. Two agents with one name are refused.
   - `ctx.agent(key, { agent?, prompt, schema, session?, environment?, tags?, timeoutMs? })`; `agent` is a name. Without
     it: the built-in agent `default`, with the host's default model and no tools.
   - Only the agent step decides what the agent is. Its first phase looks up the definition, checks the environment and
     configures the conversation in the same commit as the prompt. An unknown agent, or an environment that is refused,
     is a failed step with a clear message, stored like every other outcome. The workflow code never sees a check that
     could answer differently on a later execution.
   - A session keeps the agent and the environment it was created with. A step that names another one fails with a clear
     message. A changed definition applies from the next step on.
   - How the agent step reaches the host's definitions is your choice; two hosts in one process must never mix.

2. **`finish` and `give_up`** (`engine/answer.ts`), instead of parsing text. They replace `readAnswer`.
   - One document per session, kind `wf.answer`: the step it belongs to, the schema, the number of refused answers, and
     the answer. It is opened in the commit that submits the prompt and closed in the commit that ends the step.
   - `finish({ value })` checks the value against the step's schema inside the tool. A valid value is stored in the
     document and the result asks to terminate. A value that is refused is an error result with the validation errors,
     and the model corrects itself in the same run. A string that is refused but is JSON text of a valid value is taken
     as that value. A `finish` outside an open step is an error result.
   - `give_up({ reason, attempted, evidence })`: all three are required and not empty, 16 KiB together. It fails the step
     with the reason; the three fields are in the failure's detail.
   - When the model calls `finish` together with other tools, the run goes on; a later valid `finish` replaces the value.
   - I8: an answer that is refused, or a run that ends without an answer, gets at most 2 more chances in the same
     conversation, counted together. Then the step fails with the last problem.
   - A run that ended badly (model error, turn limit) after an accepted `finish` still counts as finished.
   - `finish` and `give_up` are replay-safe: a crash between the stored answer and the end of the step changes nothing.
   - The schema goes into the prompt, not into the system prompt, so that the system prompt of a session stays the same.
   - Bounds as in I13.

3. **Host tools.** `defineTool` is re-exported.
   - `sessionOf(api, context)` tells a tool where it runs: execution, run, session, agent, tags.
   - One extension holds all host tools. `finish`, `give_up`, `read`, `write`, `edit`, `bash` are reserved names; two
     different tools with one name refuse to start.
   - Every step configures the exact list: the agent's tools, `finish`, `give_up`, and the agent's environment tools when
     the session has an environment. Never more (I16).

4. **Environments** (`engine/environments.ts`, `host/local-environment.ts`).
   - `ctx.agent(..., { environment: { kind: "local", cwd } })`. The reference is plain JSON, stored in the session
     document by the commit that creates the session.
   - `openHost({ environments: { local: localEnvironment({ env: ["LANG"] }) } })` maps a kind to a check and a Durable
     `ExecutionEnv`. A second kind must need no change to the engine.
   - `local`: `cwd` is an absolute path of an existing directory, checked by the agent step. It is a starting directory,
     not a protection. Commands get `PATH`, `HOME`, `USER`, `SHELL`, `LANG`, `TMPDIR` and `TERM` from the host, the names
     listed in `env`, and nothing else (I17).
   - Tools `read`, `write`, `edit`, `bash` come from `@earendil-works/pi-durable/tools`.
   - A session without an environment has none of them, also when its agent lists them. An environment on a session whose
     agent lists no environment tools is allowed and gives nothing.
   - Cancelling a run and closing the host stop running commands.

5. **Models** (`host/models.ts`). `openModels({ authFile? })`: pi-ai's built-in providers with a read-only credential store
   over pi's `auth.json` (default `~/.pi/agent/auth.json`).
   - The file is read when a credential is needed, so a changed key works without a restart.
   - Only literal API keys. A key that is a command (`!...`) or a variable (`$...`), and an OAuth credential, are refused
     with a message that names the provider and nothing else: refreshing OAuth here would break pi's own sign-in.
   - `modify` and `delete` reject. Nothing of the file is ever logged, reported or stored.
   - The host sets `settings.retry` so that a provider outage of about 20 minutes does not fail a step.

6. **Time limit.** `timeoutMs` (default 1 hour) for one agent step, from the commit that submits the first prompt; follow-ups
   keep the same deadline. It is durable. When it passes: abort the conversation, free the slot, fail the step.

7. **Records.** The session document also holds model, thinking, the tool names and the environment, kept up to date by the
   commit that configures a step. `runs.sessions()` and the HTTP API return them. `op.created` names the agent. The CLI's
   `show` prints agent and session of agent operations.

8. **Examples.** 01 to 04 keep working; their scripted models call `finish`.
   - `examples/06-agents.ts` (scripted model, no network): a refused and a corrected `finish`; a `give_up` the workflow
     catches; a host tool that uses `sessionOf`; a session with a `local` environment in a folder under `data/` that
     writes and reads a file and runs `bash`, and shows that a variable of the host is not in the command's environment;
     the same session in a second step; the sessions with their agent, model, tools and environment. It ends by itself.
   - `examples/07-real-model.ts`: one agent step through `openModels()` with `opencode-go` / `deepseek-v4.1-flash`, one
     small host tool, and `finish`. It prints the answer, the tool calls and the cost, and does nothing unless
     `PI_WORKFLOWS_REAL=1` is set. You write it, you never run it.

## Out

MCP, containers, remote environments, image input, sandboxing, streaming to a UI, the search index, tests, new dependencies.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06 run.
2. I1 to I15 still hold, with I8 as above. I16 and I17 hold; the report names the code that keeps them, and what happens
   when the process dies between any two commits of an agent step.
3. No `any`, no TODO, no tests.
