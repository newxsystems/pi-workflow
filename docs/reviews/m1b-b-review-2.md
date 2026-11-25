# M1b Part B review 2

Sonnet 5.5, two findings.

1. Confirmed: the session-conflict branch of the parking commit (`workflow.ts`) writes `run.ended` but not the parent's
   `op.ended` for a child run. Fixed afterwards.
2. Rejected: child events are not outside the sort. `appendInOrder` sorts the whole list by sequence, and the log of
   `examples/03-records.ts` shows `op.created` before the child's `run.started`.

Found and fixed before this review by the orchestrator: aborting an agent step did not stop its model turn.
Accepted 2026-11-25; the orchestrator checked the last fix.
