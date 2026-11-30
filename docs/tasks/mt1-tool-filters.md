# MT1: per-step tool filters

> **STATUS: SCHEDULED (owner, 2026-11-30)** together with MD1 in one prompt to the existing coder session after MB4,
> with one review loop for both. Owner decisions of 2026-11-30 are below.

Report when implemented: `docs/reviews/mt1-coder.md` (at most 60 lines). No tests, no real model call, no new dependency,
no commit, no network. **Never touch `apps/`**.

## Goal

One agent definition lists every tool the agent *may* use. Each `ctx.agent` step can narrow that set, for example bug
tools for a bug and feature tools for a feature. A tool that is filtered out is **not offered to the model at all**: its
definition is not in the step's context, so it costs no context window. Filters only remove tools. Nothing can be added
at run time.

```ts
const kind = await ctx.step("triage", () => classify(input));          // "bug" | "feature"
await ctx.agent("code", {
  agent: "coder", prompt, schema, environment: REPO,
  tools: kind === "bug" ? ["reproduce", "read_logs", "read", "bash"] : ["read_spec", "read", "write", "bash"],
  mcp:   kind === "bug" ? ["sentry.*", "github.issue_*"] : ["github.get_file", "github.create_pull_request"],
});
```

## Why it fits

Every agent step already builds its own tool plan (`planOf`, `src/engine/agent-step.ts`), configures the conversation
with exactly those tools, and records the names in the session document (`SessionDoc.tools`). A filter is one more input
to that plan. Two steps on the same session can already be offered different sets.

## Rules

1. **Two optional filters on `AgentOptions`.** `tools?: string[]` and `mcp?: string[]`. They are independent (owner
   decision):
   - `tools` narrows the agent's host tools, environment tools and reminder tools. Without it, all of them stay.
   - `mcp` narrows the agent's MCP tools. Without it, all of them stay.
   - `[]` removes every tool of that kind.
2. **Always offered:** `finish` and `give_up`. A filter cannot remove them.
3. **Patterns** (owner decision: wildcard only).
   - `*` matches any run of characters, including none. No other character is special, and there is no regex.
   - A `tools` entry matches a tool name (`reproduce`, `read*`, `twenty_*`).
   - An `mcp` entry is `<server>.<tool pattern>`. The server name is matched exactly, the tool pattern as above, against
     the tool's name in the lock (the same names `defineAgent({ mcp })` uses). For example `github.*`,
     `github.get_file` or `github.issue_*`.
   - A malformed entry is refused when the step is requested, with a message naming it: empty, characters outside
     `A-Za-z0-9._*-`, or an `mcp` entry without a server.
4. **Only narrowing.** Entries are matched only against the tools the agent's definition already gives it. A pattern can
   never reach a tool, or an MCP server, that the definition doesn't list.
5. **No match is not an error** (owner decision). An entry that matches none of the agent's tools is ignored. The step's
   record lists such entries, and `show` prints `unmatched=…`, so a typo can be seen even though it doesn't fail the
   step.
6. **Durable.** The filters are part of the operation's request, stored in the commit that requests it. A crash or replay
   offers exactly the same tools. Changing the filter in code for a key that already ran has no effect, the same as a
   changed prompt (I2). A branch reuses earlier operations as they were, and live operations use the code's filters.
7. **Sessions.** Each step configures its own set. A later step on the same session can have a different filter. Earlier
   tool calls stay in the transcript as messages, but the definitions of tools that are now filtered out are not sent.
8. **Reminder turns** (MR1) use the tool set of the step that set the reminder, so a reminder never widens what the
   session was offered.
9. **MCP sandbox checks** (`checkEnvironment`) run on the filtered set, so a filtered-out server is not required.
10. **Records.** `SessionDoc.tools` already holds the offered names per step. The operation record adds
    `filter: { tools?, mcp?, unmatched }`, and `show` prints it next to the agent step.
11. **Plan change.** I16 becomes: "A session step is offered exactly its agent's tools, narrowed by the step's filters,
    plus `finish` and `give_up`, and the agent's environment tools only when an environment is attached."

## Note for users

A tool set that differs from step to step changes the start of the model request, so the provider's prompt cache is
reused less between those steps. That's a cost trade-off, not a bug, and is documented in the README.

## Not in scope

- Adding tools at run time.
- Patterns in `defineAgent({ mcp })`. The definition keeps exact names or `"*"`; the filter syntax could be reused there
  later.
- A filter in the CLI or HTTP API, since filters belong in workflow code.

## Work items

1. Filter parsing and matching in their own file (for example `src/engine/tool-filter.ts`), and `planOf` taking the
   step's filters.
2. The MCP side: matching by server and locked tool name, through the host's `AgentMcp`. It needs the server and tool
   name of each registration, not only the name the model sees.
3. `show`, the README, and I16 in `docs/plan.md`.
4. `examples/17-…` or the next free number, with the scripted faux model and no network:
   - one agent with three host tools and the environment tools;
   - two steps on the same session with different `tools` filters, printing the names each step was offered;
   - a pattern, a `[]`, an unmatched entry shown by `show`, and a malformed entry refused;
   - the MCP part using `examples/mcp-servers` the way example 11 does, if that runs without network. Otherwise the
     report says why it was left out.

## Acceptance

1. `pnpm check` is clean, every example runs, and `data/` keeps every file that was there.
2. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
