# MC1 review: code mode, deferred MCP tools, nested-call visibility

Implemented 2026-12-02 against `docs/tasks/mc1-codemode.md` (owner asked for all three levels in one pass). `pnpm check`
passes. No test files were written, per the repository rule.

## What changed

| File | What it does now |
|---|---|
| `src/host/codemode.ts` (new) | `openCodemode()`: one `CodemodeSandbox` per host (256 MiB default), Durable's `createCodemodeExtension`, its `codemode` tool, an idempotent `close()`, and `codemodeProblem()` for option validation |
| `src/host/host.ts` | `HostOptions.codemode`, checked in `checkOptions`; installed before the Harness opens; closed in `host.close()` and on a failed open; handed to the engine through `AgentHost` |
| `src/host/app.ts`, `src/cli.ts`, `src/index.ts` | `codemode` in `AppDefinition`/`App`, its validator, `serve` passing it on, exported types |
| `src/engine/agents.ts` | `AgentHost.codemode?: { extension, tool }` |
| `src/engine/agent-step.ts` | the step plan selects the codemode extension, enables its tool, and records only the **offered** names (`tool.deferred !== true`) |
| `src/host/mcp/runtime.ts` | `BuildMcpOptions.deferred`; `mcpTool()` marks every MCP registration `deferred: true` when the host has code mode |
| `ui/transcript.ts` | `ToolView.nested`: the live `pi.live.nestedTools` of that call, mapped to `{ id, name, status, args, output, error, durationMs }`; the assistant row's cache now takes `live.nestedTools` as an input |
| `ui/activity/Detail.tsx` | a "Calls it made (N)" section under a tool's detail |
| `ui/activity/model.ts` | `sameTool` compares nested calls; the working ticker names the nested call that runs, not the script |
| `ui/style.css` | `.nested-calls` rows |
| `examples/21-codemode.ts` (new) | served app, real model, Playwright MCP deferred, `codemode: {}`, port 8794 |
| `README.md`, `docs/plan.md` | a "Code mode" section; milestone MC and decision D13 |
| `package.json` | `@earendil-works/pi-codemode@1.6.0` (its only dependency is `quickjs-wasi@3.6.2`) |

## Decisions taken while implementing

- **One switch.** Code mode on also means deferred MCP tools. `tool_search` is not installed: with code mode on, scripts
  are the only path to a deferred tool; with it off nothing is deferred. Recorded as D13.
- **`SessionDoc.tools` means "offered".** Deferred MCP tools vanish from it, so `sessions` tells the truth about the
  prompt. Nothing new is stored.
- **Nested calls are live only.** They come from `pi.live`, which Durable clears when the parent call settles; the
  journal is internal. No event, entry or index change.

## Verification, and what was run

1. `pnpm check` — passes (both projects).
2. `node src/cli.ts mcp pull examples/21-codemode.ts` — 25 Playwright tools, unchanged path.
3. Served example 21 and ran it with `opencode-go/deepseek-v4.1-flash` (real, paid calls):
   - run 16 (`MC1-Q1`): `tools=[finish, give_up, codemode]` — no `mcp__playwright__*` offered (level 2).
   - its transcript: four `codemode` calls; the scripts used `searchTools()` and then
     `tools.mcp__playwright__browser_navigate`, `…browser_snapshot`, `…browser_evaluate`; the answer named the heading
     (level 1, 16 344 tokens, $0.00105).
4. Level 3 in the real UI (Playwright against `http://127.0.0.1:8794/ui/c/262`, logged in with the printed link): while a
   script ran, the activity ticker showed `mcp__playwright__browser_wait_for` and later
   `mcp__playwright__browser_evaluate` — the nested call, from the code above. The SSE stream `/sessions/262/view` was
   read directly and carried `nestedTools` with `parentCallId`, `status`, `arguments` and `summary.durationMs`.
5. Regression: served example 20 (no `codemode`) and asked for its tools — the same 11 `mcp__playwright__*` names as
   before, no `codemode` (level 1 is opt-in).

Not verified by screenshot: the "Calls it made (N)" list mid-run. The section renders from the same `ToolView.nested`
value the ticker proved populated, but I did not catch it open in the panel before the call settled, so treat the render
as type-checked and reviewed, not observed.

## Notes for the reviewer

- **This commit was made on the owner's explicit instruction**, which overrides `AGENTS.md`'s "do not commit". Two
  commits: the plan, then this implementation. Nothing was pushed.
- Paid calls made while testing, all on example 21/20's SQLite in `data/` (git-ignored): roughly $0.006 in total.
- Real model runs are also what showed the model *chooses* `searchTools()` first — the prompt section lists few
  declarations, so the first script is usually a search. Worth knowing before tuning `inlineBudget`.
- A script may call `finish` if it is in the step's tool set; this task does not restrict that (out of scope in the plan).

## Known gaps, deliberately left

Per-agent/per-step toggle, `tool_search` fallback, nested calls after the fact, a codemode card, `models.classify()`
surfacing beyond the tool's own result, and any change to `apps/`.
