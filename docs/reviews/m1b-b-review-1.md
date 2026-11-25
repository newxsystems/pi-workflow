# M1b Part B review 1

Verdict: FAIL (Sonnet 5.5, diff review). 2 major, 3 minor.

1. **Major.** Tags are seeded from the stored run document, so a replay can give a child other tags than the first
   execution, and can write an older value with a spurious `tag.set`.
2. **Major.** `op.ended` is derived from the delivery order, so operations that end without being delivered never get one
   (cancelled runs, operations a run never awaited).
3. Minor. Events of one commit are not in program order; `op.ended` can be older than the entries before it.
4. Minor, accepted: list paging rescans from the newest task; cost grows with the page. M4's index replaces it.
5. Minor. `clipError` can cut inside a character and exceed the limit.
