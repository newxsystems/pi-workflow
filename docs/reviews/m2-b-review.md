# M2 Part B review

Reviewer: FIX, one minor.

Fixes sent to the coder:

1. [major, orchestrator] The stop never ends while a client holds a connection that sent nothing or half a request (reproduced).
2. [major, orchestrator] The process stays after the stop when the app file keeps a timer or pool open (reproduced).
3. [minor, orchestrator] `pnpm exec pi-workflows` works only through a hand-made link in `node_modules`.
4. [minor, orchestrator] `send` exits 0 when the value was refused.
5. [minor, reviewer] A JSON value that starts with `-` needs `--`, which the usage does not say.
6. [minor, orchestrator] `events` and `runs` print no time.

Reproduced and fine: a plain stop, a half-sent body (dropped after 10 seconds), a step that ignores its signal (the stop waits for it).

Accepted after the fixes. Checked: 1 to 6 are fixed; seven stops during a running step count no restart and the run completes afterwards.
Correction to the coder's report: the stop does not wait for a step that ignores its signal. The process exits, and the step runs again at the next start (at least once, as I3 says).
