# M1 review 2 (fixes only)

Verdict: PASS. F1 to F4 fixed. No blocker or major. M1 accepted 2026-11-25.

Open minors, moved to M1b Part A:

1. `steps.ts` / `workflow.ts`: a step commit that fails while the run is not aborted surfaces only when the loop is in its
   race at that moment; otherwise it is swallowed and the run parks without the result, or fails with the misleading
   "not a workflow operation" message. Record the error and rethrow it from the loop.
2. `workflow.ts`: when that error is rethrown, the execution ends without `stepRunner.stop()`.
3. `lock.ts`: every failure is reported as "already open". Only a busy database is.

Not a finding: a step that finishes after the host started closing runs again after the restart (at least once).
