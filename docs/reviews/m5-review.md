# M5 review

Reviewer: no blocker; accept once 1 and 2 are fixed.

Fixes sent to the coder:

1. [should fix, reviewer] A client that leaves while its stream is being opened leaks a watch until the host closes.
2. [should fix, reviewer] Executions show one page of 100; the session header depends on the first 100 sessions.
3. [minor, reviewer] No heartbeat, so a client that vanished is never noticed.
4. [minor, reviewer] A stream that opens during the close holds the stop for the grace time.
5. [minor, orchestrator and reviewer] Every stream error says to log in again.
6. [minor, reviewer] A missing asset gives the page; a badly encoded path gives 400 before 401; one filter option per version; unused copied code.
7. [minor, orchestrator] A delta that only removes a document is dropped.
8. [minor, orchestrator] The activity panel covers the transcript; a working agent shows as "sleeping"; no link from a session to its execution.
9. [minor, orchestrator, second round] A run that left the status filter stays listed; a child run that waits for an event shows as "running".

Not taken: polling of finished executions and hidden tabs, and bundling when the app file is loaded. Neither breaks the plan.

Accepted after the fixes. Checked by running: `pnpm check`; examples 01 to 06 and 08; `serve` of 09 (before the fixes) and of a probe app (after them). 401 without credentials, one-time code, cookie GET only, cookie after a restart and after a token change (before the fixes). Stop with an open stream: 0 s. A browser with a live session of 90 tool turns: streaming, loading back to the start, hostile text inert, panel beside the transcript with the scroll position kept, 132 filtered executions over two pages with two leaving, light and dark, execution page at 390 px.

Not checked by running: the leak (1), heartbeat (3), close race (4) and removed document (7) fixes, checked by reading the code only; gaps from a dropped connection; a stream held open for hours; notices for retries and compactions; a real model.
