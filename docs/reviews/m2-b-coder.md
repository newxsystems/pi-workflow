# M2 Part B coder report
Built on `@earendil-works/pi-durable` 1.6.0. No new dependencies, no tests, no files outside the repository.

## 5. App definition
- `src/host/app.ts:8-37` — `AppHttp`, `AppDefinition`, and the normalized `App`: database, workflows, webhooks,
  schedules, models, defaultModel, limits, http (port, hostname?, token?).
- `src/host/app.ts:39-59` — `defineApp()` fills `webhooks`/`schedules` with `[]` and returns exactly what `serve` opens.
- `src/host/app.ts:61-85` — `isApp()` checks that shape, including `defaultModel`'s provider/modelId.
- `src/index.ts:45-46` — public export of `defineApp` and its types.

## 6. Command line
- `package.json:10-12` — bin `pi-workflows` → `src/cli.ts`; `src/cli.ts:1` is the `#!/usr/bin/env node` line.
- `src/cli.ts:16-26,89-115` — `node:util` `parseArgs`, options and positionals; usage also says `--` goes before a
  JSON argument that starts with `-`, e.g. `start note N-1 -- -5`.
- `src/cli.ts:117-137` — `serve` runs, then exits itself with its code after queued stdout/stderr writes, so an app's
  leftover timer, pool or socket cannot keep the process alive. Failures follow the same path with exit 1.
- `src/cli.ts:144-196` — `serve <app file>`: signals registered before loading, token resolved, host/server opened;
  stop order is `api.close({ graceMs: 10_000 })`, then `host.close()`. A signal during opening stops before listen or
  after opening; a second signal exits 1 at once.
- `src/cli.ts:198-223` — `loadApp()` is the one dynamic import; only a default export accepted by `isApp()` is taken.
  Missing export: `The app file <path> must export default defineApp({...})`, exit 1. Token comes from `http.token` or
  `PI_WORKFLOWS_TOKEN`; the error names neither value.
- `src/cli.ts:225-291` — `start`, `runs`, `show`, `events`, `cancel`, `send`; each uses HTTP only.
- `src/cli.ts:274-290` — `send` treats every result except `delivered`/`duplicate` as an error: stderr and exit 1;
  with `--json` the server JSON is still written to stdout and the exit code is 1.
- `src/cli.ts:293-335` — URL and token check, `fetch`, and one error path for refused connections and non-2xx answers.
- `src/cli.ts:351-370` — `--json` writes the server's body unchanged; plain output is formatted.
- `src/cli.ts:497-512` — plain text strips Unicode control and format characters (`\p{Cc}`, `\p{Cf}`).
- `src/cli.ts:407-410,438-443,497-501` — `runs` prints `created=` and every event line starts with its time, both as
  ISO 8601 UTC via `Date.prototype.toISOString()`.
- `src/cli.ts:515-532` — default `serve` report: one stderr line with kind, webhook path / schedule name / task, and
  the error message; the API token is redacted.

## 7. Stopping
- `src/host/http.ts:27-41` — `close({ graceMs? })`; a plain `close()` has grace 0 and keeps the examples' old
  behaviour.
- `src/host/http.ts:49-95` — every accepted socket is tracked; stopping refuses new requests with 503 and
  `connection: close`; sockets without a running request are dropped immediately.
- `src/host/http.ts:116-143` — running responses get `connection: close`; their sockets end only after the last
  response. Silent TCP connections and half sent headers, which are not requests, are dropped at once. After
  `graceMs` every remaining socket is destroyed. Nothing is cut off before its response is done.
- Clean stop is not a crash: `host.close()` → `Harness.close()` → `beforeClose()` → `TaskScheduler.join()`
  (`node_modules/@earendil-works/pi-durable/dist/harness/scheduler.js:382-397`) signals every invocation, waits, and
  writes each still-`running` task back as `pending`; its comment says a close is not a crash and the next open counts
  no restart. `Harness.open()` only counts restarts for tasks left `running`.

## Example
- `examples/05-app.ts:15-34` — a completed `note` workflow and an `approval` workflow that parks on `waitFor`.
- `examples/05-app.ts:36-55` — a slow poll and webhook for the hand stop tests; `:57-67` the command header now uses
  `node src/cli.ts`; `:69-78` the `export default defineApp({...})` with the webhook secret from the environment.

## Deviations, and why
1. **`serveHttp.close` takes an options object.** The default stays immediate-close for the examples; the CLI asks for
   the 10-second grace.
2. **The app export is `export default defineApp(...)`.** One format, one file; a named export or bare object is
   refused with the same clear message.
3. **`start` defaults omitted input to `{}`.** The task names no input flag, and `{}` lets a no-field workflow start.
4. **Example 05 contains a slow webhook and a slow schedule.** They make a request and a poll still running at signal
   time, as the hand tests require.
5. **No custom report option in `defineApp`.** `serve` always uses its own default reporter.
6. **`runs` uses `RunInfo.startedAt` as the run's created time.** That is the start commit's task start time; the list
   reader has no separate `createdAt` field.

## What I ran by hand, and its output
`pnpm check`: `$ tsc --noEmit`, clean.

Examples 01-04 all exit 0. Key output: `01` publishes the hard feature and completes the easy one; `02` prints both
leads with three `research:` parts; `03` prints the full tree, sessions and 43 events ending `run.ended run=15
completed`; `04` prints webhook `202`/`202`/`401`, the completed tree, and `schedule: 2 ticks over the same items, 2
runs completed`. Example 05 prints its header.

`node src/cli.ts` missing command: usage on stderr, exit 1. Bad app export (`examples/01-feature.ts`) and missing token
both print their clear message and exit 1. A dead server URL prints `Could not reach ...: fetch failed -> bad port`,
exit 1. A second `serve` while port 8787 was taken exited 1 after 0.18 s.

Against `serve` on `examples/05-app.ts` (port 8787, token `hand-token`):
```
16 completed created=2026-11-25T09:14:45.673Z note@1 key=N-1
2026-11-25T09:14:45.671Z run.started run=16
2026-11-25T09:14:45.675Z run.ended run=16 completed
closed                    (send to the finished run, exit 1)
{"result":"closed"}       (same with --json on stdout, error on stderr, exit 1)
```
`--json` for `start` printed exactly `{"id":27,"started":true}` on stdout. `-- -5` was read as the JSON value, not an
option.

SIGTERM with a silent TCP connection open: `serve exit=0 after 0.07s`.
SIGTERM with half a request sent: `serve exit=0 after 0.07s`.
SIGTERM during the slow webhook: `webhook status=204`, `serve exit=0 after 2.51s`.
SIGTERM during the 5-second schedule poll: `serve exit=0 after 0.08s`.
Two SIGTERMs during the slow request: `serve exit=1 after 0.31s`. After a clean schedule-poll stop the task record was
`{ kind: 'wf.schedule', status: 'pending', restarts: 0 }`. Database files from the hand runs were deleted.

## Open doubts
- **Stop waits for a workflow step that ignores its signal.** `host.close()` joins task invocations, so a `ctx.step`
  whose host code never returns and ignores its abort signal can keep the process open after the HTTP grace. The
  process exits itself only once `host.close()` resolves.
- **`pnpm exec` in the package root:** pnpm 11 does not link a root package's own `bin` into `node_modules/.bin`; the
  local link was removed. The example and this report use `node src/cli.ts`; a consuming project gets `pi-workflows`
  from the normal install link, and `bin` remains in `package.json`.
- **Signals before the CLI runs:** SIGTERM at 0.02 s/0.05 s after process start arrives before Node executes `cli.ts`
  and uses the default signal (exit 143). At 0.1 s, inside the host/server window, it exited 0 after a clean close.
- **Report text:** the default line includes the error message so poll failures stay readable; framework messages contain
  no token or webhook secret, and the API token is additionally redacted. An app that throws its own secret in an error
  would still put it on that line.
- **`GET /runs/:id` shape** remains Part A's execution tree, not `RunInfo`; `show` prints that tree.

## Summary
Part B is complete: one `defineApp` app file, a parseArgs CLI over HTTP only, a forced exit for `serve`, and a graceful
signal stop built on a `serveHttp.close` that drops silent/half-header connections and lets running answers finish.
`pnpm check` and examples 01-04 pass; all requested stop paths and the refused `send` result were exercised.
