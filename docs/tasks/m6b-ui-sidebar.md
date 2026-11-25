# M6b: a session sidebar in the web UI

Planned, not started. Waits for M6 (both touch `ui/` and `src/host/http.ts`) and for the owner's word.

Read `AGENTS.md`, `docs/plan.md`, `docs/tasks/m5-ui.md`, this file, then `src/index/*`, the search routes of
`src/host/http.ts`, `ui/{App,router,data}.ts*`, `ui/screens/*` and the layout part of `ui/style.css`. One task, one session.
Report: `docs/reviews/m6b-coder.md` (at most 80 lines). No tests, no real model call, no new dependency, no commit.

## Goal

A sidebar beside every screen: workflow executions that expand to their sessions, with agent filters and a "Running" filter
on top. A click on a session opens its transcript. The three screens, their routes and their contents stay as they are; they
only get the sidebar beside them. The UI stays read-only.

```
┌ pi-workflows ──────────────────────────────────────────────┐
│ [ search name…              ]   │                          │
│ [planner] [writer] [reviewer]   │                          │
│ [● Running]                     │                          │
│                                 │   the current screen,    │
│ ▾ brief@1  first-run   ● 1      │   unchanged              │
│     planner   planner   done    │                          │
│     writer    writer    running │                          │
│ ▸ brief@1  second-run           │                          │
│   Show more                     │                          │
└─────────────────────────────────┴──────────────────────────┘
```

## Decisions

| # | Decision |
|---|---|
| S1 | An item is one workflow execution (top-level run), sorted by its start time (`created`), newest first, by id when equal. It contains all its sessions, child runs' sessions included. |
| S2 | Agent toggles: none on means all agents. One or more on: only sessions of those agents, and only executions that have one. |
| S3 | "Running" shows only sessions that are running now; an execution without one is hidden. |
| S4 | Both filters together: sessions that match both. Filters apply to sessions; an execution is shown when at least one session is left. With no filter on, an execution without sessions is shown too, without an arrow. |
| S5 | Filtering and paging happen in the index, not in the browser: otherwise a page of 50 could come out empty although matches exist. |
| S6 | A session is **running** when an agent operation of it has not ended: the agent is working, waiting for a free agent slot, or waiting to retry the model. `SessionRow.ended` cannot tell: a shared session has an end from its first step while its second step works. A run that only waits for an event has no running session. |
| S7 | Search input: text contained in the execution's workflow name or start key, case-insensitive; `%` and `_` are plain text. It combines with the toggles. An execution has no other name. |
| S8 | While an agent toggle, "Running" or a search is on, matching items are open. Closing one by hand holds until the filters change. Without a filter each item is as the user left it: filters never change the stored expansion. |

## Work items

1. **Index** (`src/index`).
   - A session row gets `running`, from the not ended agent operations of the same run and session. The index is a copy: a
     changed schema version rebuilds it.
   - `search.sessionGroups({ text?: string, agents?: string[], running?: boolean, limit?, cursor? })`: executions by start time, newest first, each with
     its matching sessions in start order, plus the number of its sessions and of its running ones. Page of 50 (at most 100)
     executions and a cursor, stable while new executions arrive. At most 100 sessions per execution and a count of the rest.
   - `search.agents()`: the agent names that have sessions, sorted. Agents no longer defined in the app stay, because their
     old sessions do.
   - No full scan per poll: the filters use indexes; the report shows the query plans and the time with 20,000 executions.
   - A finished or killed process must leave no session shown as running for good: what the next open says, the index says.
2. **HTTP.** `GET /session-groups?text=&agent=&agent=&running=true&limit=&cursor=` and `GET /agents`, as the other search routes
   (422 for a bad filter, 503 when the index is not available, bearer token or UI cookie). Reserved for webhooks like the others.
3. **Sidebar** (`ui/sidebar/`, one concept per file).
   - On top a search input (200 ms after the last key; Escape clears it; at most 200 characters, also on the server), then
     the toggles: one per agent, several at once, then "Running". Real buttons with `aria-pressed`. Many agents wrap
     and scroll within a bounded height.
   - An item shows workflow, start key, start time, status and the number of running sessions. The arrow expands; the name opens
     `/ui/e/<execution>`. A session line shows session name, agent and running, done, failed or cancelled, and opens
     `/ui/c/<conversation>?execution=<execution>`. The open execution or session is marked and its item is expanded when the
     page opens.
   - Expansion and scroll position stay while polling, while navigating between screens, and when a filter is turned on and off
     again. Expanded items, toggles and whether the sidebar is open are kept in `localStorage`; nothing else is.
   - Polled every 2 s, like the executions: the shown pages again, in order, without jumping. Not while the tab is hidden.
   - Empty results say why: "No running sessions", "No sessions of planner, writer", "Nothing named …".
   - 280 px wide from 900 px on. Below, it is a drawer opened from the bar and closed by a chosen session or Escape. A button
     hides it at any width. The session screen's activity panel keeps working beside it: below 1200 px the panel covers the
     transcript, as it does now below 900 px.
4. **Docs.** `README.md`: one paragraph. `docs/plan.md`: this milestone.

## Out

Changes of the three screens, grouping by workflow type, other sort orders, search by tags, date or transcript text, renaming,
pinning, actions on runs, drag and drop, resizing the sidebar, the CLI, tests.

## Acceptance

1. `pnpm check` is clean; the examples run; the three screens look and work as before with the sidebar hidden.
2. Two agents toggled on show the sessions of both and nothing else; an execution with neither is gone.
3. "Running" follows a live run within one poll: a session appears when its step starts, is gone when it ends, and the
   execution goes with its last one. Its item is open by itself. A shared session shows as running in its second step. A run waiting for an event is
   hidden. After a kill and a restart the answer is right.
4. Child runs' sessions are under their execution. A session click opens the right transcript, also with the browser's back
   and forward buttons, and a reload keeps filters and expansion.
5. With 20,000 executions: a poll of the sidebar answers in under 20 ms, also with a search that finds nothing.
6. No `any`, no TODO, no tests. The orchestrator checks in a browser, light and dark, 1280 px and 390 px.
