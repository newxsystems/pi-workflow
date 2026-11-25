# M4: search, inspection, retry

Read `AGENTS.md`, `docs/plan.md`, the section "Durable 1.6.0 facts" of `docs/tasks/m1-core.md`, the section of the same
name in `docs/tasks/m3-agents.md`, then this file and every file in `src/`. One task, one session. Report:
`docs/reviews/m4-coder.md` (at most 130 lines).

Read your own code once at the end and fix real bugs. No polishing. No tests of any kind. No real model call: never read
`auth.json`, never run `examples/07-real-model.ts`.

## Why

The owner will build a web UI later. It needs: executions filtered by workflow type, status, tag, trigger and time, with
paging; all sessions of one execution together; costs. Durable stores all of it, but can only be scanned by task kind.

## More Durable 1.6.0 facts

- `harness.observeCommits({ advance, end })` gets every stored commit with its changes (`conversation`, `entry`, `task`,
  `submission`, document changes). `advance` is synchronous, must be quick, must not call the Session and must not throw.
- There is no scan by commit. What changed while nothing listened must be found by comparing.
- A terminal task never changes again. Ids grow with creation.

## Work items

1. **Index** (`index/index-db.ts`, `index/indexer.ts`): `<database>.index.sqlite`, with `node:sqlite`, WAL, owned by the host.
   - Tables: executions, runs, tags, operations, sessions, events, meta. Only what can be searched or shown in a list:
     ids, names, keys, states, times, counts, tokens, cost, tags, triggers, error texts (cut at 2 KiB). Never prompts,
     answers, inputs, step results, note data or environment contents.
   - It is a copy. The database stays the only truth: `runs.get`, `execution`, `sessions`, `events` and `transcript` keep
     reading Durable. Deleting the index file and opening the host rebuilds it.
   - The commit observer only notes which executions changed. A background loop (at most one pass per 500 ms) reads the
     changed executions with the existing readers and writes each one in one index transaction, replacing its rows.
     Events are appended from the last indexed entry on. The cost of one pass depends on the changed executions, never on
     the number of all executions.
   - A session belongs to an execution through its session document; usage changes of a session mark its execution.
   - Opening the host: a stable random database id is kept in a session document, and the index stores it with its own
     schema version. A missing or unreadable index, another schema version or another database id: delete it and build it
     again. Otherwise catch up: executions newer than the newest indexed one, and every execution that was not final
     when it was indexed. Final: every run task of it was terminal. Catching up runs in the background and does not
     delay `openHost`.
   - A crash at any point leaves an index that the next open completes.
   - A failure of the index (disk, SQL) never touches a run: it is reported once through `onReport`, searches answer that
     the index is not available, and the next open starts it again. Closing the host finishes the pass in progress, then
     closes the file.

2. **Search** (`host.search`).
   - `executions({ workflow?, version?, status?, tags?, trigger?, startKey?, since?, until?, limit?, cursor? })`: newest
     first, keyset paging (a cursor stays right while new executions arrive). Every given filter must match; `tags` is an
     object, all of its pairs must match a tag of the top-level run; `trigger` is `{ kind, name? }`. Each row: id,
     workflow, version, status, start key, trigger, tags, created, ended, duration, error, number of runs, operations and
     sessions, tokens, cost, and the execution it retries, if any.
   - `sessions({ execution?, workflow?, agent?, model?, since?, until?, limit?, cursor? })`.
   - `summary({ since?, until? })`: per workflow the number of executions by status, tokens and cost.
   - Every answer carries `pending`: how many changed executions are not indexed yet.
   - Filters reach SQL only as bound parameters. Every filter combination uses an index for its leading condition.
   - Status always comes from the run task's record, so a faulted run is shown as Durable knows it.

3. **Retry.** `runs.retry(id, { by? })`: a new top-level run of the same workflow and version with the same input.
   - Only for a top-level run that failed or was cancelled (a fault counts as failed); anything else is refused with a
     reason. A workflow version that is not registered is refused.
   - Trigger `{ kind: "retry", name: by, ref: <old id> }`, the old run's final tags, start key `retry:<old id>`: a second
     retry of the same run gives the run the first one started. A failed retry is retried by its own id.
   - The old run stays as it is. `search` shows the link in both directions.

4. **HTTP.** `GET /executions`, `GET /sessions`, `GET /summary` with the filters as query parameters (`tag=key=value`, may
   repeat; `trigger=kind` or `trigger=kind:name`; times as epoch milliseconds or ISO 8601), `POST /runs/:id/retry`, and
   `GET /info` (package version, database and index size, number of executions by status, index state). Same token,
   limits and error rules as the other routes; a bad filter is a 422 that names it; an index that is not available is 503.

5. **Command line.** `search` (the filters as options), `sessions <run id>`, `log <session id>` (the transcript as readable
   text: prompts, answers, tool calls with arguments, tool results cut at 2,000 characters, `--full` for everything),
   `summary`, `retry <run id>`, `info`. `show` also prints times, durations, sessions with agent, model, tokens and cost,
   and errors. `--json` as everywhere. Text from the server is made safe for a terminal, line by line in `log`.

6. **A leftover of M3.** A refused `finish` is counted once per call: after a crash between the count and the tool's result
   the same call must not count again.

7. **Example** `examples/08-search.ts` (scripted model, no network): three workflow types, tags, triggers and a failed run;
   searches by type, status, tag and time with two pages; the sessions of one execution; a retry and its link; the index
   file deleted and rebuilt with the same answers. It ends by itself.

## Out

A UI, full text search, live streaming, database rotation, deleting runs, tests, new dependencies.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06 and 08 run.
2. I1 to I17 hold. The report names the code that keeps a run independent of the index, and what a crash leaves at each
   point of a pass and of catching up.
3. Measured by hand and reported: building the index for 2,000 executions, one pass after one change among them, and each
   kind of search on them.
4. No `any`, no TODO, no tests.
