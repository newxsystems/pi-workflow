# M4 review

Reviewer: FIX, one minor (7 below).

Fixes sent to the coder:

1. [major, orchestrator] A pass never yields to the event loop: rebuilding the index of 20,000 executions blocks the process for 4.8 seconds (measured). Closing would wait for the whole pass.
2. [minor, orchestrator] `quick_check` at every open blocks for 17 ms per MB of index (measured: 213 ms for 12.7 MB).
3. [minor, orchestrator] Every stored progress of a streaming answer marks its execution; changes of unrelated documents should not.
4. [minor, orchestrator] The map from conversations to executions grows for the life of the process.
5. [minor, orchestrator] No upper limit for `limit`; a search is synchronous SQL.
6. [minor, orchestrator] The 503 text carries the failure's text with a path; `info` fails when the index is unavailable instead of saying so.
7. [minor, reviewer] A repeated tag key keeps only the last value.

Reproduced and fine: an index built through random kills (one round of 151) equals a rebuilt one; no prompt, answer, result or note text in the index; a damaged file; a directory at the index path; retry of failed, cancelled and completed runs, also twice; searches on 20,000 executions (0.4 ms, summary 6 ms).

Accepted after the fixes. Checked: 1 to 7 are fixed. 20,000 executions: rebuild 4.6 s in the background, longest event loop delay 10 ms, closing in the middle 2 ms, filtered search 0.3 ms, summary 6 ms. Four rounds of 40 random kills on 90 executions: the index equals a rebuilt one in every table. The M3 kill rounds (52 kills): nothing lost or repeated. Every new command and route tried against a running server, with control characters in prompts, errors and tool results.
