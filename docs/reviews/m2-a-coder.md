# M2 Part A coder report

Built on `@earendil-works/pi-durable` 1.6.0, no new dependencies, no tests. Part B was not started.

## What was built, per item

### 1. Starting inside a commit, and the start index

- `src/engine/runs.ts:196-201` — `startIndexKey()`: one document per `name@version:key`.
- `src/engine/runs.ts:203-245` — `prepareStart()`: every refusal a start can have (key, registration, tag set, trigger,
  256 KiB input bound, input schema), returned as a value. An empty key is refused with
  "A start key must be a non-empty string". It reads no table and writes nothing, so a caller can refuse one start and
  keep the others.
- `src/engine/runs.ts:247-304` — `startIn(tx, …)`: reads the index (a document read, allowed after another start's
  writes), returns the stored run for a repeated key even when the repeated input would not validate, then creates the
  conversation, task, run document, the index write (`:297`) and the events in the caller's single commit.
- `src/engine/runs.ts:307-309` — `start()` is only the wrapper that opens its own commit around `startIn`.
- `src/engine/runs.ts:313-318` — `find(workflow, startKey)`: the run a start key belongs to, from the committed index.
- `src/engine/runs.ts:320-323` — `startProblem()`: the refusal of a start without writing it.
- The commit keeps the required order: per start the only read is a document (`tx.doc`), then conversation, task, run
  document, index and entries; no `tx.task`, `tx.entry`, `tx.scan*`, `tx.signal` or `submit` happens anywhere in it.
  Several starts in one commit therefore neither throw `ReadAfterWrite` nor read a table after the first write. The
  example's first tick starts two runs in one commit and proves this path.

### 2. Webhooks (`src/triggers/webhook.ts`)

- `src/triggers/webhook.ts:8-53` — the raw request a verifier sees (`method`, `path`, lower-case `headers`, exact
  `body`), the call a handler sees (plus `json`, added only after verification), and the tagged action union
  `start` / `deliver` / `ignore`.
- `src/triggers/webhook.ts:55-72` — `defineWebhook`, refusing an unusable path, or a missing verifier or handler.
- `src/triggers/webhook.ts:74-122` — `hmacSha256({ header, secret, encoding, prefix })` and `bearerToken({ secret })`:
  constant-time comparison over the raw body or the token; a missing/empty secret refuses and is reported once.
- `src/triggers/compare.ts:8-21` — `constantTimeEqual()` pads both values to the longer length, runs
  `crypto.timingSafeEqual`, and only then checks the lengths; a length mismatch is not an early answer.
- `src/host/http.ts:403-458` — the door: body limit (413), then `verify` on the raw body, only then `JSON.parse` (400),
  then `handle` with a 10 s limit. Answers: 204 ignore, 202 start, 200/404 deliver, 401 not verified, 400, 422 for an
  input, tag or key refusal, 500 generic with the error reported. Runs get
  `trigger: { kind: "webhook", name: path }`.
- `src/triggers/timeout.ts:11-58` — `withTimeLimit()`: one timer and one parent-abort listener, both removed; on the
  limit it aborts the work, resolves `timed_out`, and the losing promise's rejection stays handled by the race.

### 3. Schedules (`src/triggers/schedule.ts`), I10

- `src/triggers/schedule.ts:51-72` — `defineSchedule({ name, everyMs, poll, timeoutMs? })`; at least 1 s per tick,
  `timeoutMs` defaults to 60 s; the poll gets `{ signal, now }`.
- `src/triggers/schedule.ts:113-122` — the one Durable background task per schedule (`wf.schedule`).
- `src/triggers/schedule.ts:124-215` — one tick: the live definition is looked up, the poll runs outside the commit
  with its time limit (a throw or timeout is reported and the tick goes on), then `checkStart()` (`:220-236`) looks
  every item up with `find` and checks it with `startProblem` **before** the commit — a key that already has a run is
  skipped before its input is checked, and a throw for one item is reported like a refusal. The commit then holds only
  the starts and the sleeping checkpoint (`:193-209`). At most 100 new runs per tick; the rest waits and is reported.
- `src/triggers/schedule.ts:251-257` — `nextDue()`: rhythm on the previous due time, missed ticks collapse into this
  tick, and the next sleep is the next boundary after now; "at least 1 second between ticks" is the minimum of `everyMs`.
- `src/triggers/schedule.ts:274-322` — `reconcileSchedules()` at open: a live task with the same name/database and a
  restart count below `DEFAULT_RESTART_LIMIT` is kept; a missing, ended, removed, other-database, or restart-exhausted
  one is aborted and awaited, and a fresh task is created. A replacement after the restart limit is reported through
  `onReport` (`HostReport.kind` = `schedule_error`). The live definition map is read every tick, so a changed interval
  applies from the next tick on.
- `src/host/host.ts:64-139` — `openHost` installs `ScheduleTick`, publishes the definitions and run starters,
  reconciles schedules before `resume()`, and exposes `workflows`, `session()` and `report()` for the HTTP file.

### 4. HTTP (`src/host/http.ts`)

- `src/host/http.ts:35-79` — `serveHttp(host, { port, hostname?, token, webhooks? })`: `node:http`, `token` required,
  default host `127.0.0.1`, request and header timeouts, a later server error reported instead of crashing.
- `src/host/http.ts:68-99` — startup refusals: no token, a bad port/host, two webhooks with one path, a webhook path
  that collides with the API.
- `src/host/http.ts:101-155` — routing; `/health` without token; every other API path needs the bearer token, compared
  in constant time; webhook paths are served without it. A request target `new URL` refuses (`//`, `http://[`) answers
  400 without a report.
- `src/host/http.ts:157-401` — the routes: `GET /workflows`, `POST /runs` (an empty key is 422), `GET /runs`,
  `GET /runs/:id` (the execution tree), `GET /runs/:id/sessions`, `GET /runs/:id/events`,
  `GET /sessions/:id/transcript` (only a session document whose execution is a run), `POST /runs/:id/cancel`,
  `POST /runs/:id/events/:key`. A cursor is a safe-integer ID string, checked here so a bad one answers 422 instead of
  a reader's 500 (`:602-611`); nothing else maps reader errors to 422.
- `src/host/http.ts:639-700` — JSON in and out, `{ error }` on failures, the 1 MiB body limit (the rest is drained and
  dropped), `cache-control: no-store` on every answer, no CORS, and 500 answers with the fixed text `Internal error`;
  the error goes to `onReport`.

## Deviations, and why

1. **`GET /runs/:id` answers the execution tree** (`runs.execution`) instead of `RunInfo`, because the route table names
   one route for M1b's two run readers and the example requires a tree read through the API.
2. **`Runs` gained `startIn`, `find` and `startProblem`.** `startIn`/`find` are named by item 1; `startProblem` lets a
   schedule and the API refuse a start before the tick's commit, which must also hold the next sleep.
3. **`openHost` gained `schedules`**, and `Host` gained `workflows`, `session()` and `report()`. `onReport` receives
   `HostReport` (Durable's reports plus `http_error`, `webhook_error`, `schedule_error`), since Durable's `Report` has no
   kind for these host failures. None of them carries a token, signature, secret or body.
4. **Schedule tasks live in the root conversation as background tasks**, keyed by name plus the resolved database path.
   Their runs are conversation-owned in their own conversations, so removing a schedule task never aborts its runs.
5. **The live definitions are a process-local map keyed by the resolved database path**, because a Durable task
   definition cannot capture one host's `poll` functions. One writer per database (I14) makes the key unambiguous.
6. **`defineSchedule` rejects `everyMs < 1000`**: that is the "at least 1 second between ticks" minimum; `nextDue` takes the next boundary after now.
7. **`hmacSha256` supports `hex` and `base64`; `bearerToken` reads `authorization`.** No extra options were added.
8. **A webhook handler timeout answers 500 generic** and is reported; the task names the limit but no status for it.
9. **`POST /runs` answers 202** with `{ id, started }`; a wrong method answers 405; a delivery whose run exists answers
   200 with its `DeliverResult` (only `not_found` is a 404).

## I9: starts

- `src/engine/runs.ts:247-304`: the index read, the duplicate answer, the run task, the run document, the index write
  (`:297`) and the run's events are one commit, opened by `harness.commit` at `:307-309`. There is no table read in
  this commit, so the schedule tick starts several runs in one commit.
- Crash **before** the commit: nothing is stored, so a retried delivery starts the run. Crash **after** the commit and
  before the answer: `runs.find` (`:313-318`) and `startIn`'s index read see the stored run, so HTTP answers
  `202 { started: false }` (`src/host/http.ts:300`) and a webhook delivery the same; the first answer is written
  only after `host.runs.start` resolved (`src/host/http.ts:310`).
- Two concurrent requests for one key cannot both start: commits are serialized on the Session line, so the second
  commit's `tx.doc` sees the first commit's index value.

## I10: schedules

- The poll runs outside the commit; the item lookups and checks run outside it too (`checkStart`, `schedule.ts:220-236`);
  the starts, their run documents and events, and the next sleep are the single commit at `schedule.ts:193-209`.
- Crash **before** the commit: no start and no sleep; the stored checkpoint still has the old due time, so the reopened
  host re-polls and the start index decides. Crash **during** the commit: Durable stores it whole or not at all. Crash
  **after** the commit: the next sleep is stored and nothing is started twice.
- A repeated or rolled-back commit starts nothing twice because the start index and the run are written together
  (`src/engine/runs.ts:247-297`).
- Ticks never overlap: one task, one Durable invocation at a time. Missed ticks become one; `nextDue()`
  (`schedule.ts:251-257`) moves to the next future boundary of the stored due time. A failing or timing-out
  poll is reported and the tick still commits the next sleep; more than 100 new runs wait for the next tick and are
  reported.
- The task makes progress on every tick: the sleeping checkpoint changes `progress` and `dueAt`
  (`schedule.ts:204-208`). Durable clears a task's restart count when it commits a changed state, so a long-lived
  schedule never reaches the restart limit. If Durable still ends it for the limit, `reconcileSchedules()`
  (`schedule.ts:274-322`) sees `restarts >= DEFAULT_RESTART_LIMIT`, stops the old task and creates a fresh one in the
  same open, and reports the replacement.
- Opening the host keeps a healthy live task, creates a missing or ended one, applies a changed definition from the
  next tick, and stops tasks of schedules no longer defined.

## Checks

`pnpm check`: `$ tsc --noEmit`, clean.

`node examples/01-feature.ts`, `02-parallel-children.ts`, `03-records.ts` print the same lines as before this part.

`node examples/04-triggers.ts`:

```
Example 04: webhook, schedule and HTTP API
HTTP on http://127.0.0.1:<port>
webhook delivery 1: 202 {"id":38,"started":true}
webhook delivery 2: 202 {"id":38,"started":false}
webhook bad signature: 401
lead runs through the API: 1
delivery through the API: 200 {"result":"delivered"}
tree through the API: lead completed trigger=webhook /hooks/lead ops=[wait approve completed]
schedule: 2 ticks over the same items, 2 runs completed
```

Node prints its `ExperimentalWarning: SQLite is an experimental feature`; it is a warning, not a failure.

## Fixes after review 1

1. A live schedule task whose `record.restarts` reached `DEFAULT_RESTART_LIMIT` (raised by `Harness.open`) is stopped
   and replaced in the same reconcile, and reported; the rhythm restarts from now (`schedule.ts:283-307`).
2. A request URL `new URL` refuses answers 400 and is not reported (`src/host/http.ts:107-115`).
3. Cursors are checked at the HTTP boundary: a non-numeric or non-safe-integer cursor answers 422 for `GET /runs`,
   `/runs/:id/events` and `/sessions/:id/transcript` (`src/host/http.ts:602-611`).
4. A schedule now looks every item up with `find` and checks it with `startProblem` before the commit; a key that
   already has a run is skipped before its input is checked, and a throw for one item is reported like a refusal
   (`schedule.ts:167-236`). `findIn` was removed from `Runs`.
5. An empty start key is refused by `prepareStart`; HTTP and webhook actions answer 422 before looking the key up
   (`src/engine/runs.ts:209-211`, `src/host/http.ts:274-277,474-477`).
6. Point 6 was withdrawn: `nextDue` again returns the next boundary after now; the 1-second minimum between ticks is `defineSchedule`'s `everyMs` check (`schedule.ts:251-257`).

## Read-through fixes

- `ScheduleTick` was missing from the task registry installed by `openHost`; it is now installed.
- A thrown or rejected poll would have faulted the schedule task; it is now caught and reported, and the tick still
  commits its next sleep.
- The schedule's next due time is computed inside the commit, so a long poll cannot store a sleep in the past.
- The HTTP server keeps an `error` listener after startup, so a later server error is reported instead of crashing.

## Open doubts

- **`GET /runs/:id` choice** (tree, not `RunInfo`) is the one API shape the task file leaves open.
- **Removal of a schedule** uses `abortTask` + `waitForTask` before `resume()`; reasoned from the 1.6.0 docs, not
  exercised by an example.
- **The webhook body reaches the verifier as the UTF-8 text of the raw bytes.** JSON webhooks are byte-exact; a
  non-UTF-8 body cannot match and would be rejected as non-JSON right after verification anyway.
- **`everyMs` changes**: the next sleep uses the new interval on the old due time, so the one gap spanning the change
  can be shorter or longer. "From the next tick on" is satisfied.
- **`serveHttp.close()` drops live connections** (Part A needs only a close). Part B's graceful stop waits for running
  requests before it calls this.
