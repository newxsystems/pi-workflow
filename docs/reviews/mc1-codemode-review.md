# MC1 review: code mode, deferred MCP tools, nested-call visibility

Reviewed commit `2f0899c` against `docs/tasks/mc1-codemode.md`. `pnpm check` passes.

**Verdict: not PASS** — 2 major, 5 minor findings.

## Major

### `ui/activity/Detail.tsx:132-162` (and `ui/Messages.tsx`, unchanged)

Level 3 is not the specified list. Nested calls render only inside the expanded step detail, not under the tool
row; `NestedView.output` is mapped (`ui/transcript.ts:370`) but never displayed; there is no first-5 + "+N more"
cap. The `step-icon` span is empty and no CSS colours the `li`'s `data-state`, so there is no status dot either.

Sequence: a script makes N nested calls → every `pi.live` delta is parsed anew (`ui/data.ts:347`) so the row's
cache inputs change → `nestedOf` scans all slots for every call part (`ui/transcript.ts:359-375`) → the panel maps
every slot to an `<li>` → cost grows quadratically and thousands of rows render while the script runs. Durable's
own comment says "a tool may make thousands of nested calls".

### `src/engine/agent-step.ts:126` (with `README.md:239`)

Only `extension.tools[0]` is enabled, so the codemode extension's internal tools
`pi.codemode.models.classify` / `pi.codemode.models.generateImages` are never enabled.

Sequence: script calls `models.classify()` → codemode's `asToolCall` makes it `pi.codemode.models.classify` →
`api.executeTool` → `resolveTool` looks in `agent.callable` (`pi-durable/dist/harness/tool.js:317-320`) → name
absent → `tool_unavailable`. The codemode description (models defaults true) advertises these globals, and the
README says they work.

## Minor

### `src/host/host.ts:426-431`

Codemode closes after `openHarness.close()`, while the task says after `mcpRuntime.close()` and before
harness/storage close. `Session.close()` runs `beforeClose()`/`join()` first
(`pi-durable/dist/session/session.js:510`), so the sandbox's own close never precedes harness shutdown; the
required order is not kept.

### `src/host/host.ts:501`, `src/host/app.ts:116-122`

No object check for `codemode`. `openHost({ codemode: null })` reads `.memoryLimitBytes` off null and throws a
TypeError instead of a named refusal; `codemode: "x"` passes `codemodeProblem` and silently turns code mode on
with defaults; `defineApp({ codemode: [] })` spreads to `{}` and `isCodemodeOptions` accepts it. The task asks
for "object with known number fields grounded".

### `src/host/codemode.ts:46-50`

The sandbox is created before `createCodemodeExtension`. If that call throws, no close runs (the caller's
`codemode` is still undefined), so the worker pool leaks on the failed open the task says must close it.

### `README.md:179`

The MCP servers section still says nothing about deferral; the task's file table asks for "the MCP section says
deferred while it is on". Only the new Code mode section (`README.md:229`) mentions it.

### `docs/reviews/mc1-codemode.md`

65 lines against the task's "at most 60", and line 11 says the extension is "installed before the Harness opens",
while `src/host/host.ts` opens the Harness at line 190 and installs codemode at line 304.
