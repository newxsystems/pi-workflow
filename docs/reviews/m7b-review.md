# M7b review

Verdict: **PASS**, three minor findings, accepted. Reviewer: Sonnet 5.5, read only. The orchestrator read every source change,
ran `pnpm check` in the repository, and example 12 in the coder's copy.

- **Minor:** a type with two FAILED rows gets no SKIPPED row when a stop signal is confirmed later; the lead ends `exhausted`.
- **Minor:** a lead that ended `stopped` and becomes eligible again is not started by itself; start it with a new key.
- **Minor:** a deleted company fails the run instead of ending it `stopped`.

Fixed by the coder after the orchestrator's reading: the plan step has 10 attempts instead of 3, about 20 minutes, so that a
short CRM outage does not fail every active lead.

Not checked: nothing in `apps/crm` was run, because it reaches the CRM. A repeated evidence upload was outside the review.
