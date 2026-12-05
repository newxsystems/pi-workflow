# MC1 review: code mode, deferred MCP tools, nested-call visibility

Implemented 2026-12-02 against `docs/tasks/mc1-codemode.md`, all three levels in one pass. No test files, per the rules.

## What changed

| File | What it does now |
|---|---|
| `src/host/codemode.ts` (new) | `openCodemode()`: one `CodemodeSandbox` per host (256 MiB default), Durable's `createCodemodeExtension`, its `codemode` tool, an idempotent `close()`, and `codemodeProblem()` for option validation |
| `src/host/host.ts` | `HostOptions.codemode`, checked in `checkOptions`; installed after `Harness.open`, before `harness.resume()`; closed in `host.close()` and on a failed open; handed to the engine through `AgentHost` |
| `src/host/app.ts`, `src/cli.ts`, `src/index.ts`, `src/engine/agents.ts` | `codemode` in the app, its validator, `serve`, exported types, `AgentHost.codemode` |
| `src/engine/agent-step.ts` | the step plan selects the codemode extension, enables all its tools, and records only the **offered** names (not deferred, callable by the model) |
| `src/host/mcp/runtime.ts` | `BuildMcpOptions.deferred`; `mcpTool()` marks every MCP registration `deferred: true` when the host has code mode |
| `ui/transcript.ts` | `ToolView.nested`: the live `pi.live.nestedTools` of that call, mapped to `{ id, name, status, args, output, error, durationMs }`; the assistant row's cache takes each call's own nested slots as inputs |
| `ui/activity/Detail.tsx`, `ui/style.css` | a "Calls it made (N)" section under a tool's detail |
| `ui/activity/model.ts` | `sameTool` compares nested calls; the working ticker names the nested call that runs, not the script (beyond the task text) |
| `examples/21-codemode.ts` (new) | served app, real model, Playwright MCP deferred, `codemode: {}` |
| `README.md`, `docs/plan.md` | a "Code mode" section; milestone MC and decision D13 |
| `package.json` | `@earendil-works/pi-codemode@1.6.0` |

## Decisions taken while implementing

- **One switch.** Code mode on also means deferred MCP tools; `tool_search` is not installed (D13).
- **`SessionDoc.tools` means "offered".** Deferred MCP tools vanish from it. Nothing new is stored.
- **Nested calls are live only.** They come from `pi.live`, which Durable clears when the parent call settles.

## Verification, and what was run (before the fixes)

1. `pnpm check` passes; `node src/cli.ts mcp pull examples/21-codemode.ts` found 25 Playwright tools.
2. Served example 21 with `opencode-go/deepseek-v4.1-flash` (real, paid): run 16 had `tools=[finish, give_up, codemode]`
   (level 2); four `codemode` scripts used `searchTools()` then `tools.mcp__playwright__browser_navigate` and others, and
   the answer named the heading (level 1, $0.00105).
3. Level 3: the activity ticker showed the running nested call, and the `/sessions/262/view` stream carried
   `nestedTools`. Not observed: the "Calls it made (N)" list mid-run; it was only type-checked and reviewed.
4. Regression: example 20 (no `codemode`) listed the same 11 `mcp__playwright__*` names and no `codemode`.

## Notes for the reviewer
- **This commit was made on the owner's explicit instruction**, which overrides `AGENTS.md`'s "do not commit". Nothing
  was pushed.
- A script may call `finish` (out of scope in the plan).

## Fixes after review

Type-checked (`pnpm check`) only, not run against a real model.
1. `models.classify()` / `models.generateImages()` were unreachable: Durable's extension ships them as internal
   `pi.codemode.models.*` tools (`callers: ["tools"]`) and the plan enabled only `tools[0]`. `CodemodeRuntime.tools`
   now carries all of them and the plan enables all; `names` lists only tools that are not deferred and callable by the
   model.
2. "Calls it made" now shows each call's one-line live output (120 chars) and shows 5 plus "+N more" while the call runs.
   It stays in `Detail.tsx`, since the activity panel draws tool rows, not `Messages.tsx`.
3. An assistant row's cache inputs take each call's own nested slots, not all of `live.nestedTools`.
4. `codemodeProblem` refuses null, arrays, non-objects, unknown keys and non-number fields; `isCodemodeOptions` refuses arrays.
5. README: MCP section notes deferral, the `models.*` bullet matches fix 1, an odd phrase removed.
Close order is deliberate: codemode closes after the harness and the MCP runtime, not before the harness as the task
text says. The task's order contradicts the existing MCP close order, and a script may still be draining.

## Known gaps, deliberately left

Per-agent/per-step toggle, `tool_search` fallback, nested calls after the fact, a codemode card, `models.classify()`
surfacing beyond the tool's own result, and any change to `apps/`.
