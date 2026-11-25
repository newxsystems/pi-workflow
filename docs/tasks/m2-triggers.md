# M2: triggers, HTTP, command line

Read `AGENTS.md`, `docs/plan.md`, the section "Durable 1.6.0 facts" of `docs/tasks/m1-core.md`, then this file and every
file in `src/`.

Handed over and reviewed in two parts, each in a fresh session:

- **Part A:** items 1 to 4. Report: `docs/reviews/m2-a-coder.md`.
- **Part B:** items 5 to 7. Report: `docs/reviews/m2-b-coder.md`.

Read your own code once at the end and fix real bugs. No polishing. No tests of any kind.

## Part A

1. **Starting inside a commit.** `runs.start` is split so that several runs can be started in one caller's commit
   (schedules need it). Add `runs.find(workflow, startKey)`: the run a start key belongs to, from the start index.

2. **Webhooks** (`triggers/webhook.ts`).

   ```ts
   defineWebhook({
     path: "/hooks/lead",
     verify: hmacSha256({ header: "x-signature", secret: () => process.env.LEAD_SECRET, encoding: "hex", prefix: "sha256=" }),
     handle: (request) =>
       ({ kind: "start", workflow: lead, key: request.json.id, input: request.json, tags: { source: "crm" } }),
   });
   ```

   - `verify` is required: `hmacSha256(...)` or `bearerToken(...)`. Both compare in constant time over the raw body or
     token. A missing secret refuses every request and is reported once; it never means "accept".
   - `request`: method, path, headers, raw body, parsed JSON. Verification comes before parsing.
   - `handle` returns a tagged action: `start`, `deliver` (`workflow`, `key`, `step`, `value`, `by?`: finds the run by its
     start key), or `ignore`. It may be async and has a 10 second limit.
   - Answers: 202 `{ id, started }` after the run is stored; `deliver` 200 with its result, 404 when there is no such run;
     `ignore` 204; 401 not verified; 413 above 1 MiB; 400 not JSON; 422 input or tags refused, with the reason; 500 without
     details, reported through `onReport`.
   - Runs get `trigger: { kind: "webhook", name: path }`.

3. **Schedules** (`triggers/schedule.ts`), invariant I10.

   ```ts
   defineSchedule({ name: "new-leads", everyMs: 120_000, poll: async ({ signal, now }) =>
     (await fetchLeads(signal)).map((row) => ({ workflow: lead, key: row.id, input: row })) });
   ```

   - One Durable background task per schedule, sleeping between ticks. `poll` runs outside the commit; the runs it starts
     and the sleep to the next tick are one commit.
   - At least 1 second between ticks. Ticks keep their rhythm (no drift); ticks missed while the process was down become
     one tick; ticks never overlap.
   - `poll` has a time limit (`timeoutMs`, default 60 seconds) and a signal. A poll that throws or times out is reported
     and the schedule goes on. One bad start (input or tags refused) is reported and does not stop the others.
   - At most 100 new runs per tick; the rest is left for the next tick and reported.
   - Opening the host creates a missing or ended schedule task, keeps a live one, applies a changed interval from the next
     tick on, and stops the tasks of schedules that are no longer defined.
   - A process killed during `poll` again and again must not end the schedule for good: the next open starts it again.
   - Runs get `trigger: { kind: "schedule", name }`.

4. **HTTP** (`host/http.ts`): `serveHttp(host, { port, hostname?, token, webhooks })` on `node:http`.

   | Route | |
   |---|---|
   | `GET /health` | 200, no token |
   | `GET /workflows` | registered names, versions, input schemas |
   | `POST /runs` | `{ workflow, key, input, tags? }`; `workflow` is `name@version` or a name with one version |
   | `GET /runs?workflow=&status=&limit=&cursor=` | `runs.list` |
   | `GET /runs/:id`, `/runs/:id/sessions`, `/runs/:id/events` | M1b's readers |
   | `GET /sessions/:id/transcript` | only sessions of an execution |
   | `POST /runs/:id/cancel` | |
   | `POST /runs/:id/events/:key` | `{ value, by? }` |
   | webhook paths | as in item 2, without the API token |

   - Bearer token on everything but `/health` and webhooks, compared in constant time. No token configured: refuse to
     start. Default host name `127.0.0.1`.
   - JSON in and out, `{ error }` on failures, body limit 1 MiB, request and header timeouts, `no-store`, no CORS.
   - No internal error text leaves the process: 500 answers are generic and the error goes to `onReport`.
   - Webhook paths must not collide with each other or with the API; that refuses to start.

   Example `examples/04-triggers.ts` (no network beyond loopback, port 0): a signed webhook delivered twice, one with a bad
   signature, a schedule that ticks twice over the same items, a run answered through the HTTP API, and its tree read
   through the API. It ends by itself.

## Part B

5. **App definition.** `defineApp({ database, workflows, webhooks, schedules, models, defaultModel, limits, http })`: plain
   data a project exports from one file.

6. **Command line** (`src/cli.ts`, `bin` in `package.json`).
   - `serve <app file>` opens the host and the HTTP server.
   - `start`, `runs`, `show`, `events`, `cancel`, `send` talk to a running server over HTTP (`--url`, token from
     `PI_WORKFLOWS_TOKEN`), because only one process may open the database.
   - Plain text by default, `--json` for machines. Errors go to stderr with exit code 1.
   - Arguments through `node:util` `parseArgs`. Loading the app file is the one allowed dynamic import.

7. **Stopping.** `SIGINT` and `SIGTERM`: refuse new requests, let running requests finish for at most 10 seconds, close the
   host, exit 0. A second signal exits at once. A stop is not a crash: no restart is counted.

   Example `examples/05-app.ts`: an app file that `serve` can open, and a header that shows the commands.

## Out

UI, live streaming, TLS, the search index, agent definitions, tools, environments, real models.

## Acceptance

1. `pnpm check` is clean; all examples run.
2. I1 to I9 and I11 to I15 still hold, and I10 holds; the report names the code that keeps I9 and I10, including a crash
   between any two statements.
3. No `any`, no TODO, no tests, no new dependency.
