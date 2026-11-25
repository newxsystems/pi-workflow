# M5: a session viewer web UI, adopted from p2

Read `AGENTS.md`, `docs/plan.md`, this file, then `src/host/http.ts`, `src/engine/runs.ts` (the `sessions` and
`transcript` parts), `src/host/app.ts`, `src/index/search.ts` and `examples/04-triggers.ts`. Read p2 only at the paths
this file names; never change anything under `/Users/ammi1378/Documents/OS/pi`. One task, one session. Report:
`docs/reviews/m5-coder.md` (at most 150 lines).

p2's files are copied, not imported: p2 is a private app and its checkout is ahead of npm 1.6.0. The source commit is
`d4760131e`; the copy is recorded in `ui/NOTICE.md` with that commit and p2's MIT licence text.

The UI only shows. It adds no tool, no agent ability and no write, and nothing in `src/engine` changes for it.

No tests of any kind. No real model call. Nothing new is adopted that this file does not name.

## Why

The owner wants to see the sessions of a workflow execution in a web UI, and p2 already has a good renderer for it
(`/Users/ammi1378/Documents/OS/pi/apps/p2`). Everything else p2 does — settings, composer, projects, sharing, plugins,
Chord RPC — is out. The read API already exists (`GET /executions`, `/runs/:id`, `/runs/:id/sessions` grouped by run,
`/runs/:id/events`, `/sessions`, `/sessions/:conversation/transcript`); only a browser can see none of it today.

## What p2 is, in two layers

| Layer | p2 files | Verdict |
|---|---|---|
| Renderer: transcript rows, tool cards, markdown, code, icons, virtual scroll | `src/web/Chat.tsx` (`Messages`, :752 — takes `transcript`, `rows`, `list`, `range`, `stopped`, `earlier`, `onEarlier`; no send callback), `src/web/transcript.ts`, `src/web/activity/*`, `src/web/{Markdown,Code,icons,Time}.tsx`, `src/web/{virtual-list,use-chat-scroll,row-estimate,long-press}.ts` | adopt, cut down |
| Host/RPC: Chord `startPage`, websocket `/chord`, facets, `hold`/`whenLive`, plugin bootstrap, principals, cookies | `src/hosts/web/main.tsx`, `src/hosts/web.ts`, `src/api/v1/*`, `src/runtime/web.tsx` | write fresh; nothing of it is adopted |

Evidence that the renderer is portable:

- `src/web/transcript.ts:1-18` and every activity card import Durable's own `TranscriptItem`, `TranscriptView`,
  `EntryRecord` — not p2 types. This repo pins the same `@earendil-works/pi-durable` and `pi-ai` 1.6.0.
- `Messages` alone bundles with esbuild in 0.4 s to 340 KB of JS and 21 KB of CSS, minified (tried 2026-11-25, not run
  in a browser).
- Not free of p2's client runtime: `activity/ActivityRow.tsx` and `activity/ActivitySheet.tsx` import `useRoute`,
  `getNavigation` and `useScrollMemory` from `src/runtime/web.tsx`, which holds Chord, connection state and plugin slots.
  They are rewritten against the UI's own router; `runtime/web.tsx` is never copied.
- The renderer pulls 8 small p2 helpers, all pure functions over Durable entries, ≈530 lines together:
  `src/runtime/{entries,entry-images,conversation-stats,input,references,sender,shell,tool-calls}.ts`, plus
  `image-size.ts` (96), `schema.ts` (34) and `Author` from `principals.ts:118` (one type, not the auth machinery).
- The look is `@earendil-works/{design-tokens,elanor-react,elanor-fonts,elanor-icons-react}` 0.1.0 — published on npm,
  not workspace-only. `style.css` is 3,698 lines and mostly p2-wide (composer, settings, sheets, command menu); the
  viewer needs a subset.

Not portable, and why:

- The session list lives in `plugins/sessions` (396 KB; `sidebar/{Row,Sidebar,model,drag}` = 574+488+508+231 lines) on
  projects, branches, rollups, locks, drag targets and a versioned `Sessions` facet with UUID ids. This repo's model is
  `SessionRow` (`src/index/search.ts:57`) and `SessionGroup` (`src/engine/runs.ts:159`): execution → run → session key,
  agent, model, tokens, cost. No titles, no branches. Write the list fresh.
- The chat surface (`plugins/chat/web.tsx`) brings the composer, command menu, drafts, voice, sharing, artifacts, MCP,
  terminals, Radius, Discord. All out.

`busy`, `working`, `retry`, `compactions` and the queue of `Transcript` are kept. `buildTranscript` computes them from the
documents of Durable's `ConversationView` (`pi.live`, `pi.inbox`, `pi.agent`), not from p2's chat facet; the server only
has to send that view.

## Gaps this task closes

1. Browser code cannot run here as it does in Node: `tsconfig.json` has no `jsx` and `lib` is `["ES2024"]`, and a bundle
   is needed for the browser. This is the one place plan D7 ("no build step") is relaxed, for `ui/` only.
2. `serveHttp` answers 404 to every non-API path (`apiPath`, `src/host/http.ts:170`) and every request needs the bearer
   token (`authorized`, `src/host/http.ts:233`). A page load cannot set that header.
3. Nothing streams: no SSE, no websocket. Durable's `conversation.watch()` already delivers live views.
4. `/sessions/:conversation/transcript` does not fit `ConversationTranscript`: `merge()` takes a `ConversationView`, and the
   route returns plain entries, oldest first, with no cursor on the last page. The route stays as it is for the CLI; the
   UI gets its own two (item 3).

## Decisions

| # | Decision |
|---|---|
| U1 | D7 is relaxed for `ui/` only. `webUi()` bundles `ui/main.tsx` with `esbuild` in memory when the app starts; there is no build script and no bundle in git. An app without it loads neither React nor esbuild. |
| U2 | Read-only: executions, the run tree, sessions, transcripts. No send, cancel, retry or approve. |
| U3 | Browser login by a random one-time code in the printed link, never the API token. See item 5. |
| U4 | The open session is streamed with server-sent events. Lists and the run tree are polled every 2 s. D6 stays: no Chord host or RPC. |
| U5 | The UI is attached by one line in the app file, and runs in the same process and on the same port as the API. |

Before work item 1, `docs/plan.md` gets three edits: D7 relaxed for `ui/`, the not-goal and the "Not planned" paragraph "a web UI (the owner builds it
later from the recorded data)" replaced by this milestone, and one line saying the UI reads the HTTP API and never the
Durable storage directly.

## Work items

1. **`ui/tsconfig.json` and the bundle.** `jsx: "react-jsx"`, `lib: ["ES2024", "DOM", "DOM.Iterable"]`, extends the root
   config, includes the browser files of `ui/`; `pnpm check` checks both configs. `ui/index.ts` (Node) exports `webUi()`,
   which calls esbuild's `build` with `write: false`; a failed bundle refuses to start with esbuild's message. Scripts,
   styles and fonts come from this server; nothing is loaded from elsewhere. `src/` imports nothing of `ui/`, React or
   esbuild: `webUi()` returns plain data the host serves. Dependencies, exact versions, p2's where p2 has them: `react`,
   `react-dom`, `esbuild`, `marked`, `lowlight`, `@types/react`, `@types/react-dom`,
   `@earendil-works/{design-tokens,elanor-react,elanor-fonts,elanor-icons-react}` 0.1.0. No install scripts are run.
2. **Port the renderer** from p2 into `ui/`, keeping one concept per file and this repo's comment rule (a file's first
   line says what it is for; comments say why):
   - `ui/transcript.ts` from `src/web/transcript.ts` (581), `ui/Messages.tsx` from `Chat.tsx` (844, keep `Messages`,
     `transcriptRows`, `ContextUsage`, the gap/earlier edge).
   - `ui/use-chat-scroll.ts` is copied first, because `Messages` depends on it, and trimmed after it works.
   - `ui/activity/` from `src/web/activity/*`, without the routing imports named above. The tool table
     (`ToolActivityTable`) is not filled from plugins. Nothing of `plugins/coding-tools` is copied: a call of `bash`,
     `read`, `write`, `edit` or a host tool shows through the renderer's generic display: name, arguments, output, status.
   - `finish` and `give_up` calls, which every agent step already makes, get a readable display of the answer, or of reason,
     attempts and evidence. Display only; the tools themselves are not touched.
   - Contexts that act (`ReplyTo`, `BranchFrom`, `OpenTerminal`, `OpenWorkspaceFile`, peer sessions) are deleted with the
     buttons that use them.
   - Transcripts are untrusted content: markdown never renders raw HTML and links allow only `http`, `https` and `mailto`.
   - `ui/{Markdown,Code,icons,Time}.tsx`, `ui/{virtual-list,row-estimate,long-press}.ts`.
   - `ui/runtime/` the 8 helpers from `src/runtime/*` named above, trimmed of p2 concepts: `Author` becomes a plain
     `{ name: string }` (no owner/guest), `shell.ts` keeps only what `localEnvironment`'s shell tool produces, `entries.ts`
     and `input.ts` keep their schemas as they are (they describe Durable entries).
   - Styles: `ui/style.css` carries only the classes that survive. Start from p2's `style.css` (3,698) and delete per
     component as it lands; no selector stays that a ported component does not use.
3. **Reading a session.** Two routes, only for conversations the framework wrote as sessions, with the same check as the
   transcript route:
   - `GET /sessions/:conversation/view`: server-sent events from `conversation.watch()`. The first event is the whole
     `ConversationView` (newest window); later events carry only new entries, `before` and the changed documents, at most
     4 a second. A reconnect starts with a whole view again. A slow reader's pending events are folded, never queued
     without bound. Closing the browser ends the watch; `api.close()` ends all streams at once, so that an open page does
     not delay a stop by the 10 second grace.
   - `GET /sessions/:conversation/entries?min=&max=&order=&limit=`: the `EntryLoader` query, for `loadEarlier()` and
     `fillGap()`; limit at most 100.

   `ui/data.ts` joins events into a `ConversationView`, calls `merge()`, and reads the lists: `/executions`, `/runs/:id`,
   `/runs/:id/sessions`, `/sessions?execution=`. A 401 shows "open the link printed at start".
4. **The shell and the screens** (fresh): three routes under `/ui/`.
   - `/ui/`: executions, newest first, with workflow, status, tags, start and duration; filters by workflow and status.
   - `/ui/e/<execution>`: the **run tree** first: runs, child runs, steps, agents, waits and sleeps with status, timings and
     errors, and what a waiting run waits for; then the sessions grouped by run with agent, model, tokens and cost.
   - `/ui/c/<conversation>`: one session, live, with the earlier edge and the notices.

   Plain `history.pushState` routing, no router dependency. No composer, no command menu, no settings.
5. **Serve it** (`src/host/http.ts`): `ui?` on `ServeHttpOptions`, the value of `webUi()`.
   - Everything is under `/ui`, which becomes a reserved API path for webhooks. Unknown paths below it give the page; assets
     are an exact map in memory, no file system access per request. `GET /` redirects to `/ui/`; without `ui`, `/ui` is 404.
   - Login: the start prints `http://…/ui/login?code=<random>`. The code works once, is compared in constant time, and is
     held in memory only. Login sets a cookie (`HttpOnly; SameSite=Strict; Path=/`, the port in its name) whose value is
     an HMAC derived from the API token, so it survives a restart and ends when the token changes, and redirects to `/ui/`.
   - The cookie opens `GET` on the API's read routes and nothing else; every other method keeps the bearer rule. The page
     itself holds no data.
   - UI answers carry a `Content-Security-Policy` (own origin only), `X-Content-Type-Options: nosniff`,
     `Referrer-Policy: no-referrer` and `frame-ancestors 'none'`. Code and cookie are never logged or reported.
6. **App files and examples.** `defineApp({ ..., ui: webUi() })`: `AppDefinition`, `App` and `isApp` gain `ui`, and `serve`
   prints the login link. `examples/09-ui.ts` is an app file for `serve` with a scripted model: two workflow types, a child
   run, a wait, a failed step, sessions of different agents and a schedule, so every screen has something to show.
7. **Docs.** `README.md` says how to attach the UI and how to run the example. `docs/plan.md` gets the edits named above.

## Out

Writing from the UI (send, cancel, retry, approve), websockets, Chord RPC (only `chord/context`, which `ConversationTranscript` needs, is used in the
browser), new tools, tool cards of p2's plugins, settings, themes beyond light/dark from system, the command menu, file uploads, artifacts, sharing, principals
and guests, projects, branches and session titles, p2's TUI, search inside a transcript, tests, a UI for schedules and
webhooks, and anything that reads the SQLite files from the UI process.

## Acceptance

1. `pnpm check` is clean (both configs). Examples 01 to 08 run unchanged, without loading React or esbuild.
2. `serve examples/09-ui.ts` prints one link and serves the three screens until `SIGINT`, also with a page open. A session
   updates while its agent works, shows its notices, opens at its end and loads earlier entries. The run tree shows a
   run that finishes within one poll.
3. The report shows, with commands: 401 on every API route without token and cookie; a login code works once; the cookie
   gets 401 on `POST /runs`, `/runs/:id/cancel` and `/runs/:id/retry`.
4. No `any`, no TODO, one concept per file, no dependency outside item 1.
5. The report lists every p2 file adopted and dropped, and every p2 behaviour that could not be kept.
6. The orchestrator checks the screens with browser screenshots, light and dark; the coder does not.

## Known risks

- `style.css` (3,698 lines): unused rules are hard to see by reading. Start empty and add per component; start from
  desktop, without drawers and sheets.
- `activity/model.ts` (802): delete what only serves plugin contributions; do not type around it.
- Licences differ: p2 and `elanor-react` MIT, `design-tokens` ISC, `elanor-icons-react` Apache-2.0, `elanor-fonts` OFL-1.1.
  The Elanor packages are installed, not copied.
