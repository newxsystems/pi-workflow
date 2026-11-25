# M5b review

Accepted on 2026-11-25. One review by Sonnet 5.5, together with M6. Verdict: pass.

- Read by the orchestrator before the review, fixed by the coder: `OpenSteps` was never rebased; `$id` was added to every schema.
- Scenarios S1 to S9 and S46 (`m6-scenarios.md`): all pass but S9, where the fault window was only simulated.
- Left as it is: a step ended by a Durable fault runs no code of ours. Its open-steps entry and `finish` extension stay until
  the next open, which removes them.
- While M5b was built the coder ran `rm -rf data/*` against its rules; the owner's example databases were lost. Coders have
  worked in an isolated copy since.
