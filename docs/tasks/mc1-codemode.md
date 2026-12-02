# MC1: code mode (codemode), deferred MCP tools and nested-call visibility

> **STATUS: REQUESTED (owner, 2026-12-02)**, to be implemented in one pass with no test files. Owner asked for all three
> levels together: the tool, the token win, and the live view.
>
> Report when implemented: `docs/reviews/mc1-codemode.md` (at most 60 lines). No test files, no new dependency beyond the
> two pinned ones below, no network at run time, no real model call in the examples' default path. **Never touch
> `apps/`.**

## Goal

Give an agent one extra tool, `codemode`, that runs model-written JavaScript in a QuickJS sandbox whose only capability
is calling the tools the step already enables. Three levels, all in this task:

1. **The tool.** A host option installs the `codemode` tool and its prompt section.
2. **The token win.** While code mode is on, MCP tools are *enabled but not offered*: the model finds them inside a
   script, so 100 servers no longer means 2500 tool schemas in every request.
3. **The live view.** The session screen shows the nested calls a script makes, as they run.

```ts
// host
codemode: { memoryLimitBytes: 256 * 1024 * 1024 }

// what the model writes instead of forty tool calls
const pages = await Promise.all(urls.map((url) => tools.mcp__playwright__browser_navigate({ url })));
for (const page of pages) text(summarize(page));
```

## Why it fits

- `@earendil-works/pi-durable@1.6.0` — already pinned — ships `createCodemodeExtension` (`./codemode`) and the
  `deferred` tool flag this needs. Nothing is added to the engine.
- `@earendil-works/pi-codemode@1.6.0` is a standalone QuickJS-WASI sandbox (`quickjs-wasi@3.6.2`, no pi dependencies),
  same version line as every other `@earendil-works/*` package here (D5).
- Nested tool calls are **durable**: `pi-durable/codemode` journals every nested call and replays the VM from stored
  start data, so a crash does not repeat a click. The existing per-call durability survives; this replaces the objection
  in the earlier discussion that a script would collapse it.
- `pi.live.nestedTools` is already published by Durable and the session screen already reads `pi.live`
  (`ui/transcript.ts:190`), so level 3 is a data mapping plus a render, not a new event log.

## Rules

1. **One host option, no per-agent switch.** `openHost`/`defineApp` take
   `codemode?: { memoryLimitBytes?: number; inlineBudget?: number }`. Absent means off and today's behaviour is
   unchanged: same tools, same prompt, same cost. There is no per-agent or per-step toggle in this task.
2. **Code mode on implies deferred MCP.** When the option is present, every MCP tool registration is built with
   `deferred: true`. The step still *enables* the tools its `mcp` filter keeps (a script can call them); the model is
   not offered any of them (`modelTools` stays unset, which Durable defines as "every tool except deferred ones").
   An agent with no MCP servers sees no difference beyond the `codemode` tool and its section.
3. **`tool_search` is deliberately not installed.** With code mode on, script discovery (`searchTools`, `describeTool`,
   `describeNamespace`, `ALL_TOOLS`) is the only path to a deferred tool. Installing Durable's search extension as a
   fallback for "code mode off but tools deferred" is out of scope, because code mode off means tools are not deferred.
4. **The per-step filters are unchanged.** `tools` and `mcp` still narrow what the step enables, with the same patterns
   and the same `unmatched` record (`src/engine/tool-filter.ts`, `docs/tasks/mt1-tool-filters.md`). They now also bound
   what a script can reach, since a script resolves among the step's enabled tools. `finish` and `give_up` stay offered
   as today; whether a script may call them is not narrowed by this task.
5. **The session record stays truthful.** `SessionDoc.tools` and `sessions` print what the **model is offered**, so
   deferred MCP tools disappear from that list when code mode is on. The codemode prompt section is the record of what a
   script can call. No new session field.
6. **One sandbox per host.** Created in `openHost`, closed in `host.close()` after the runtime and before storage, and
   on a failed open. Scripts run on worker threads of the host process; nothing is per execution.
7. **Level 3 shows live nested calls only.** `pi.live.nestedTools` is removed by Durable when the call settles, and the
   journal is internal. After the fact, a script's nested calls are gone; the `codemode` tool's own result and the
   transcript remain. This task does not add an event or an entry for nested calls.
8. **No behaviour change in `mcp pull`, the lock, OAuth, or the MCP manager.** Deferral is a presentation flag on a tool
   registration; it does not touch the wire.

## Level 1 — the tool

New file `src/host/codemode.ts` (one concept per file):

```ts
// Code mode: one QuickJS sandbox per host, its Durable extension, and the close that ends its worker threads.

export type CodemodeOptions = { memoryLimitBytes?: number; inlineBudget?: number };
export type CodemodeRuntime = {
  extension: Extension;                    // createCodemodeExtension({ sandbox, ...options })
  tool: ToolRegistration;                  // extension.tools[0], what the step plan enables
  close(): Promise<void>;                  // sandbox.close()
};
export async function openCodemode(options: CodemodeOptions): Promise<CodemodeRuntime>;
```

- `new CodemodeSandbox({ ...(memoryLimitBytes ? { memoryLimitBytes } : {}) })`, `memoryLimitBytes` checked as an
  integer ≥ 1 MiB and ≤ 4 GiB; a bad value refuses `openHost` naming it (same style as `mcpStdio` validation).
- `inlineBudget` is passed straight to `createCodemodeExtension` (default 3000, Durable's).
- `close()` must be idempotent; `CodemodeSandbox.close()` may be called once.

`src/host/host.ts`:

- `HostOptions.codemode?: CodemodeOptions`, checked in `checkOptions` (object with known number fields grounded).
- `openCodemode` before `registry.install(...)`; `registry.install(codemode.extension)` next to the other installs.
- failure path: the existing `catch` that closes `mcpRuntime` also closes `codemode`.
- `close()`: `await codemode.close()` after `mcpRuntime.close()`, before storage/harness close.
- `installAgentHost({ ..., codemode: { extension, tool } })`.
- `HostOptions` is spread into `AppDefinition` via `defineApp` (`src/host/app.ts`): add `codemode` there and to
  `isAppDefinition`, and to the `McpOptions`-style copy in `defineApp` (`...{ codemode: { ...definition.codemode } }`).

`src/engine/agents.ts`:

- `AgentHost.codemode?: { readonly extension: Extension; readonly tool: ToolRegistration }`.
- Nothing else: the host object is the only transport.

`src/engine/agent-step.ts`:

- `extensionList(...)` gains the codemode extension when `host.codemode !== undefined`.
- `planOf(...)` adds `host.codemode.tool` to `tools` and its name to `names`.

`src/index.ts`: export `CodemodeOptions` (host-level type) next to `McpOptions`.

## Level 2 — deferred MCP tools

`src/host/mcp/runtime.ts`:

- `BuildMcpOptions.deferred: boolean`; `mcpTool(..., deferred)` sets `deferred: true` when asked.
- `buildMcpRuntime` passes it from `openHost` (`options.codemode !== undefined`).
- Nothing else changes: `perAgent`, `allTools`, the lock check and the filter records are untouched.

`src/engine/agent-step.ts`:

- `plan.names` becomes the **offered** names: `finish`, `give_up`, host/reminder/environment tools, and MCP tools only
  when not deferred. `plan.tools` keeps every enabled registration, deferred MCP tools included.
- The plan is the only place that knows the difference; `SessionDoc.tools` gets `plan.names` unchanged.

Test at runtime (manual, no test file): with code mode on, `sessions` lists no `mcp__*` tool, the transcript shows
`codemode` in the tool list, and a script calling `tools.mcp__playwright__browser_navigate` works.

## Level 3 — live nested calls

`ui/transcript.ts`:

- `ToolView` gains `nested?: NestedView[]`, built from `live.nestedTools` whose `parentCallId` starts with the slot's
  `callId`, in `taskId` order: `{ id, name, status, args, output, error?, durationMs? }` from `NestedToolSlot`
  (`summary.isError`, `summary.error`, `summary.durationMs`).
- Keyed per view by the same cache the other items use, so a stream delta does not rebuild rows.

`ui/Messages.tsx`:

- Under a tool row that has `nested`, a compact indented list: name, status dot, live output (one line, cut at ~120
  characters), result line `ok`/`error` with the summary's error. Collapsed to the first 5 with "+N more" while busy,
  fully listed when the call is done (the list vanishes when Durable removes the slots — that is the intended live
  behaviour).
- Reuse the existing tool-row classes and tokens; no new colour.

No CLI change: `show` and `log` read the transcript, which has no nested calls (rule 7).

## Files touched

| File | Change |
|---|---|
| `src/host/codemode.ts` | new: sandbox, extension, validation, close |
| `src/host/host.ts` | option, install, close, failure path, AgentHost field |
| `src/host/app.ts` | `codemode` in `AppDefinition`/`defineApp`/validation |
| `src/engine/agents.ts` | `AgentHost.codemode` |
| `src/engine/agent-step.ts` | extension list, plan tools/names, deferred MCP names |
| `src/host/mcp/runtime.ts` | `deferred` flag on MCP tool registrations |
| `src/index.ts` | export `CodemodeOptions` |
| `ui/transcript.ts`, `ui/Messages.tsx` | nested calls under their parent |
| `examples/21-codemode.ts` | new: served app, real model, Playwright MCP deferred |
| `README.md` | "Code mode" section, and the MCP section says deferred while it is on |
| `docs/plan.md` | milestone line and a decision row |
| `package.json`, `pnpm-lock.yaml` | `@earendil-works/pi-codemode@1.6.0` |

## Verification (no test files)

1. `pnpm install --ignore-scripts` then `pnpm check`.
2. `node src/cli.ts mcp pull examples/21-codemode.ts` — unchanged path, still 25 Playwright tools.
3. Serve example 21, start one run with a real model (`opencode-go/deepseek-v4.1-flash`): the agent must call
   `codemode`, its script must call a `mcp__playwright__*` tool, and the run must complete with the browser call's data.
4. `sessions` for that run lists `codemode` and no `mcp__playwright__*` name (level 2).
5. Open the run in the UI: while the script runs, the nested calls appear under the `codemode` row (level 3).
6. Re-run example 20 (code mode off) and confirm its tool list and behaviour are unchanged (level 1 is opt-in).

## Risks

- **`deferred` + explicit `tools` list.** The plan assumes an explicitly enabled deferred tool is callable by scripts
  and still not offered to the model. If Durable offers it, level 2 silently loses its token win; verification step 4
  is the check, and the fallback is to keep the tool out of `tools` and inject it through the codemode section only.
- **Sandbox memory.** Each script is a worker thread with a VM; 20 parallel scripts is 20 threads. `memoryLimitBytes`
  bounds one VM, not the host. The default of pi-codemode (no limit) is not used: 256 MiB, as in p2.
- **Model quality.** A weak model writes worse scripts than tool calls. Code mode is opt-in per host for that reason.
- **Replay divergence.** A script that branches on `Date.now()` or randomness can diverge on replay and end with an
  error naming it. This is Durable's documented behaviour, not ours to fix here.

## Out of scope

Per-agent/per-step toggle, `tool_search` fallback, nested calls after the call settles (journal events), a codemode UI
card beyond the nested list, budget/`@options` UI, `models.classify()` surfacing beyond what the tool already returns,
and any change to `apps/`.
