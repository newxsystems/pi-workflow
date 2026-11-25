# M2 Part A review

Reviewer: PASS, one minor.

Fixes sent to the coder:

1. [major, orchestrator] After a crash loop during `poll` the next open runs with the schedule dead (reproduced: five kills, the sixth open polls zero times).
2. [minor, orchestrator] A malformed URL (`GET //`) answers 500 and reports, without a token.
3. [minor, orchestrator] A bad list cursor answers 500.
4. [minor, orchestrator] A schedule validates items that already run, and reports them on every tick.
5. [minor, orchestrator] An empty start key is accepted.
6. [minor, reviewer] `nextDue` can place two ticks less than 1 second apart after missed ticks or a long poll.

Reproduced and fine: removing a schedule, seven graceful stops during a poll, bad items in a poll, signature and size checks.

Checked after the fixes: 1 to 5 are fixed. 6 was a wrong request: every tick runs some milliseconds after its due time, so a schedule with `everyMs: 1000` ran every 2 seconds. It is reverted; the 1 second minimum is the minimum of `everyMs`.
