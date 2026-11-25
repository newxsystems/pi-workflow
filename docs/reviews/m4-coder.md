# M4 coder report: search, inspection, retry

## What was built

1. **Index.** `src/index/index-db.ts`: schema (125), WAL open (247), one transaction per execution (311), queries
   (445, 517, 575), file deletion for a failed or foreign index (656). `src/index/indexer.ts`: observer (184), one
   background pass (331), catch-up (387), open (394), search answers (439), info (460), close (513). The file is
   `<database>.index.sqlite`. `src/index/database-id.ts` keeps a stable database id in a session document; `meta`
   stores it with schema version "1", and a missing, foreign or unreadable file is rebuilt. Every filter's leading
   column is indexed, including `version` alone (150) and `model_id` alone (219). Searches cap at 500 rows (704).
   Persisted data is ids, names, keys, states, times, counts, tokens, cost, tags, triggers and errors cut at 2 KiB;
   never prompts, answers, inputs, step values, note data or environments.
2. **Search.** `src/index/search.ts`: query/row/answer types (9, 24, 50, 90, 99) and the two errors (108, 116).
   `host.search` is wired at `src/host/host.ts:221`. `executions` is newest first with keyset paging and every filter
   bound; tags are `e.id IN (SELECT execution_id FROM tags ...)`; status comes from the run task record; `retryOf` and
   `retriedBy` link both ways. `sessions` filters execution/workflow/agent/model/time; `summary` groups by
   workflow/status. Every page answer carries `pending`.
3. **Retry.** `src/engine/runs.ts:348`. Top-level failed/cancelled only, registered workflow only, same input, trigger
   `{kind:"retry", name: by, ref: oldId}`, start key `retry:<oldId>`, old final tags. A second retry returns the first
   run; the old run is not written.
4. **HTTP.** `src/host/http.ts`: `GET /executions` (261), `/summary` (271), `/info` (281, always 200), `/sessions`
   (287), `POST /runs/:id/retry` (341). Bad filters are 422 naming the filter (760/820/864); a duplicate tag key with
   another value is 422; an unavailable index is 503 with the fixed text (742). `apiPath` (170) keeps webhooks off
   these paths.
5. **Command line.** `src/cli.ts`: `search` (337), `sessions` (358), `log` (375), `summary` (397), `retry` (408),
   `info` (421, state printed at 762). `show` (322/616) adds times, durations, per-run tokens/cost, sessions and
   errors. `log` prints prompts, answers, tool calls with arguments and tool results cut at 2,000 characters
   (`--full` for all), sanitizing every line; `--json` prints the server's data.
6. **M3 leftover.** `AnswerDoc.refusedCalls` (`src/engine/answer.ts:37`, reset at `agent-step.ts:378`) records a
   refused `finish` by `api.callId`, so a replay after a crash does not count it again (139). An abandoned step keeps
   its terminate answer. An M3 answer document without the field is still read safely.
7. **Example.** `examples/08-search.ts`: three workflows (23/43/55), tags, triggers and a failed run; searches by
   type/status/tag/time, two pages (125/144), sessions (147), a retry link both ways (156), then deletes the index,
   reopens and compares all answers (183/193).

## Fixes of the review round

1. **Yield.** `yieldToEventLoop()` (548) is awaited between executions and conversations in a pass and between scan
   pages of catch-up and event reads. Rebuilding 20,000 executions now never blocked the loop for more than 15.9 ms.
   `close()` (497) lets the execution in progress finish and leaves the rest; close during a rebuild took 3 ms.
2. **No `quick_check`.** The open only checks schema version and database id. Any SQL, disk or damage failure during
   use calls `fail()` (137): it closes the file, deletes it (index-db 656), and reports the cause once. If the delete
   fails, that is added to the report only; the 503 text stays fixed.
3. **Observer filter.** `indexedChange` (532) marks only `wf.*` tasks, `wf.event` entries, and `wf.run-doc`,
   `wf.session`, `pi.usage` documents. Answer streaming, generation/tool tasks and other entries cause no pass.
4. **Final map cleanup.** `rememberConversation` keeps a reverse map; after a final write the execution's conversation
   entries are dropped. A later change of that conversation is then resolved by the existing read for unknown
   conversations.
5. **Limit.** Search `limit` above 500 is a `BadFilter`; HTTP answers 422.
6. **Index state.** `IndexUnavailable` has the fixed text (search.ts 116). `info()` always answers: version, sizes,
   `starting`/`ready`/`unavailable`, and counts/indexed only when ready. `GET /info` is 200 and the CLI prints state.
7. **Duplicate tags.** A key given twice with different values is 422 naming the key (`http.ts` near 780).

## Crash points

A pass removes a conversation or execution from its pending set before its reads. A change during the read or the
following yield marks it again, so it is the next pass. Crash before a write leaves the old row (or none); the next
open finds the execution by "newer than the newest indexed" (ascending order makes every unprocessed id newer) or by
`final = 0`. Crash inside `write` rolls back that execution's rows and its new events; the old row stands and is found
the same way. Crash after commit is safe: rows and events were stored together, and a change during the read kept
`final = 0`. Closing interrupts no write: it finishes the current execution, then the pass returns, the loop exits and
the file closes. `fail` closes and deletes; a later search is 503 with the fixed text.

Catching up: the task scan is read-only and yields per page, so a crash during it just repeats it. Candidates are in
memory only; a crash before the first pass loses nothing. A crash in the pass leaves the ascending prefix; the rest is
newer than the newest indexed, and every live prefix row has `final = 0`. The observer is attached before the scan and
searches answer only after `state` is ready, so an early answer does not claim an empty index.

## Measurements (final code, this machine)

- 20,000 small executions started in 16,417 ms.
- Fresh index rebuild of those: **5,312 ms**; longest event-loop delay during it **15.9 ms**; file 15,212,544 bytes.
- Closing in the middle of that rebuild (10,010 rows indexed): **3 ms**.
- A 500-execution close-mid-pass test took 1 ms and the next open caught up to 500.
- Duplicate tag, `limit=501`, unavailable info, fixed 503 text and the 200 `/info` states were exercised directly.

## Checks

`pnpm check` clean. Examples 01, 02, 03, 04, 05, 06 and 08 exit 0. New CLI commands were run against `serve
examples/05-app.ts`; `log` was run against a throwaway in-process server with an agent session and a 2,500-character
tool result (cut without `--full`). No tests or helper scripts were written; data/ is empty and temporary output was
removed.

## Open doubts

- `pending` counts an unresolved session conversation as one pending execution; this can overcount by one while a
  pass resolves it, but it never reports 0 with a change unindexed.
- Deleting the index file while the host is open is noticed at the next open, not during the current one.
- A failed index reports once and stays unavailable until the next open; there is no in-process retry.
- The strict final guard (`pendingConversations.size === 0` at write time) can cause one extra re-index of a live
  execution; that is deliberate.
