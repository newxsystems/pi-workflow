# M6b coder report: a session sidebar in the web UI

Implemented. `pnpm check` is clean. No tests were written. Deviations at the end.

## Index (`src/index`)

- `SessionRow` gains `running`. The index stores each session's `state` (`running`, `done`, `failed`,
  `cancelled`) from the agent operations of the same run and session: a live operation wins (`pending`,
  `running`, `waiting`, `sleeping`, or a `completing` task), then `failed`/`faulted`/`orphaned`, then
  `aborted`, then `completed`. `running` is `state = 'running'`, so the flag and the line cannot disagree.
  The index schema version is now `2`, so an old file rebuilds.
- `search.sessionGroups({ text?, agents?, running?, limit?, cursor? })`: executions by `created DESC, id DESC`,
  each with its matching sessions in start order (earliest agent start, null last). A page is 50 by default,
  at most 100. The cursor is `<created>:<id>`; the next page is `created < c OR (created = c AND id < i)`, so
  new executions do not shift it. Each execution lists at most 100 sessions; `sessions` and `running` are the
  matching counts, `more` counts the rest. With no agent/Running filter an execution without sessions is shown
  (`sessions: 0`, no arrow); an agent/Running filter keeps only executions with a matching session. Text
  matches `workflow_lower` or `start_key_lower`, both folded with JavaScript `toLowerCase` at index write, and
  `instr` keeps `%` and `_` plain.
- `search.agents()`: `SELECT DISTINCT agent FROM sessions ... ORDER BY agent`, so names the app no longer
  defines stay. The types are exported from `src/index.ts`; `Search` and the indexer implement both queries.

## HTTP (`src/host/http.ts`)

`GET /session-groups` and `GET /agents` sit with the other search routes, are in `apiPath` (reserved for
webhooks) and `isReadPath` (the UI cookie may GET them). Bad filters are 422 before the index is asked
(`running` only `true`, limit 1..100, `created:id` cursor, text at most 200 UTF-16 units, non-empty agents);
`searchAnswer` gives 503 when the index is unavailable. The bearer token and the cookie both work. `/agents`
answers a JSON array, like `/workflows`.

## Sidebar (`ui/sidebar/`)

`Sidebar.tsx` (state, route marking, Escape), `SidebarSearch.tsx` (200 ms debounce, Escape, 200 characters),
`FilterToggles.tsx` (agent buttons then Running, `aria-pressed`), `ExecutionItem.tsx` (workflow@version link,
start key, `Time`, status, running count, arrow), `SessionLine.tsx` (name, agent, state, transcript link),
`filters.ts` (request and empty sentences), `storage.ts` (expanded, agents, running, open), `use-sidebar-data.ts`
(the shown pages reread in order every 2 s, paused while the tab is hidden, pages kept on filter changes, one
read at a time) and `use-sidebar-open.ts`. `App.tsx` puts the sidebar beside the screens and the toggle in the
bar; `ui/data.ts` has the shapes and reads; `ui/icons.tsx` the button glyph; `ui/style.css` the 280 px sidebar,
the drawer below 900 px, and the activity panel's beside-breakpoint moved from 900 to 1200 px. With a filter on
matching items open; a hand-closed item stays closed until the filters change; stored expansion changes only by
the arrows and by opening an execution/session. Only those four choices go to `localStorage`. `README.md` has
the sidebar paragraph and `docs/plan.md` the M6b milestone.

## Evidence

- `pnpm check`: clean (both configs). Examples `01` to `06` and `08` run, exit 0.
- `probe-groups.ts`: 32/32. A shared session is `running` in its second step (`ended` set, `running` true);
  `Running` includes a live execution and drops it with its last session; a run waiting for an event has no
  running session; a child session is under its execution; two agents show only their sessions and an
  execution with neither is gone; `%`/`_` are plain and case folds; a sessionless execution shows without
  filters; `agents()` is `planner,reviewer,writer`; a 50-row cursor page stays put when a new execution
  arrives; bearer/cookie/422s/cursor page/bundle answer over HTTP.
- `probe-kill.ts`: 4/4. A process was SIGKILLed with a session running; after the restart the run resumed and
  completed, the session came back `done`, running 0, and the Running filter left it out.
- `probe-cap.ts`: one execution with 120 sessions answers `sessions: 120`, `running: 7`, `more: 20`, 100 listed
  in start order.
- 20,000 executions and sessions, 20 iterations each:

| query | ms | plan |
|---|---|---|
| page 1 | 0.8 | `SCAN e USING INDEX executions_created` |
| agents planner+writer | 6.6 | `SEARCH e USING INTEGER PRIMARY KEY`; `LIST SUBQUERY`; `SEARCH s USING INDEX sessions_agent (agent=?)`; temp B-tree |
| running | 1.1 | `SEARCH e USING INTEGER PRIMARY KEY`; `SCAN s USING COVERING INDEX sessions_running`; temp B-tree |
| running + agents | 2.0 | as above, agent index plus the running check |
| text `ALPHA` | 0.8 | `SCAN e USING INDEX executions_created` |
| text, no match | 2.2 | `SCAN e USING INDEX executions_created` |
| page 2 | 1.7 | as page 1 |
| `agents()` | 0.4 | `SEARCH sessions USING COVERING INDEX sessions_agent (agent>?)` |

One execution's sessions uses `sessions_execution` and a temp B-tree for the start order; all are under 20 ms.

## Deviations

- A substring search cannot use a B-tree: `instr` over the folded columns scans `executions` in
  `executions_created` order (plan above; 2.2 ms with 20,000 and no match). Agent and Running use indexes;
  FTS5/trigram was not added because the task names no such index.
- `examples/09-ui.ts` was not run: its app binds port 8787, forbidden by these rules. `webUi()` was built, and
  the page and `assets/main.js` were served in the HTTP probe. `07`, `10` and `11` were not run as instructed.
- No browser was opened (rule), so light/dark, 1280 px and 390 px are unchecked by me.

## Review fixes

Evidence: `pnpm check` is clean, examples 01–06 and 08 exit 0, the UI bundle builds (828,413 bytes of assets), and the probes were removed.
M6-1 Lock: dead pid or mtime older than 30 s is stale; a put-back links exclusively and a lost put-back is dropped; a refresh save checks its token (probe-lock: dead `at once`, old live `at once`, fresh live `kept`, lost save `refused`).
M6-2 copyOut: directories count towards 10,000 and one listing above 10,000 is refused before anything is created (probe-copy: wide listing `refused`, 10,201-directory tree `refused`).
M6-3 Redaction: env functions and secret-named literals, every header except accept/content-type/user-agent, the client secret, 8+ characters; `stripTerminal` scans once (probe-secrets 10/10; no regex left).
M6b-4 Agent filter: correlated `EXISTS … LIMIT 1` and `sessions(execution_id, agent)`, schema 3; 20,000 executions and 100,000 planner sessions: planner 1.0 ms, planner+writer+running 4.6 ms, rare old agent 3.4 ms, running 1.1 ms; plans use `sessions_execution_agent`.
M6b-5 A live operation under a finished run maps to `cancelled` for a cancelled run and `failed` otherwise (`indexer.ts sessionStateOf(status, run)`).
M6b-6 A filter change resets pages to 1; a closed sidebar has no interval and reads on open; a failed `/agents` keeps the previous names (`use-sidebar-data.ts`).
M6b-7 An empty answer with `pending > 0` says `Indexing…` (`Sidebar.tsx`).
M6b-8 The arrow's aria-label is the fixed `<workflow>@<version> <start key>`; opening the drawer focuses `#sidebar-search`, closing focuses `#sidebar-button` (`ExecutionItem.tsx`, `Sidebar.tsx`).
M6b-9 The drawer is transient and closed by default, only the wide `open` is stored, a 900 px crossing closes it, and a session or execution name closes it (`use-sidebar-open.ts`).
M6b-10 Session lines indent to `calc(24px + var(--s3))`, past the name at 28 px (`style.css`).
M6b-11 The search text is stored (`readSearch`/`writeSearch`) and seeds the input (`storage.ts`, `Sidebar.tsx`).
