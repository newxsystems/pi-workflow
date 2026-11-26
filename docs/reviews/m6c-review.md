# M6c review

Verdict: **PASS**, one minor finding. Reviewer: Sonnet 5.5, read only. The orchestrator read every source change, ran
`pnpm check` in the repository, and example 12 in the coder's copy.

- **Minor, accepted:** a key listed twice in one poll takes two places in that tick but starts one run, so another entry
  may wait for the next tick. A limit is never exceeded. `apps/crm` offers each key once.

Traced: crash before and after the commit, a run ending or a webhook taking the key in between, a replaced schedule task,
every terminal status freeing its place, order of checks, the 100 starts, a schedule without limits, the two CRM schedules.

Not run: anything in `apps/crm`, because it reaches the CRM.
