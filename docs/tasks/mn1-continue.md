# MN1: continuing sessions

Agreed with the owner on 2026-12-31. Fourth of the six steps in `docs/plan.md`.

No tests, no new dependency, no commit. **Never touch `apps/`.** Report: `docs/reviews/mn1-coder.md`.

## Problem

A session lives in one run. When the run has ended, a later run cannot go on with the same conversation, which is what an answer to
an old message needs (ME1).

## Rules

1. **Option.** `ctx.agent(key, { continues: 42 })`, where 42 is the number of a session (its conversation), as `sessions` shows
   it. The step's session then starts as a copy of that one: the model sees everything said there, as it saw it, compaction
   included. The source can belong to any run of the database, ended or not.
2. **A copy.** The source never changes and can be continued many times. The copy belongs to the new run: its cost, transcript,
   cancel and pause are the new run's; what the source cost is not counted again.
3. **When.** The option counts for the step that creates the session, like `tags` and `environment`. Later steps of the same
   session go on in it.
4. **Agent.** The copy keeps the agent of the source; the step names it, as for every session.
5. **Environment.** The step's `environment`, or else the one of the source. A kind that gives every execution a new, empty
   workspace (Docker) cannot be taken over silently: then the step must name one itself.
6. **Refusals** fail the step with a clear message, which the workflow may catch: no such session, a source that is working right
   now, another agent, rule 5.
7. **Crash.** The copy and the step are one commit, so there is never a second copy.
8. **Seen.** `SessionInfo.continues` names the source, in `sessions` and the UI.

## Design

- `src/engine/continue-session.ts`: `sessionEnd()` reads where a session ends and whether it is at rest; `forkSession()` creates
  the copy. The read comes before the run's commit, because a commit cannot scan after its first write. If the source goes on in
  between, the copy still ends at a real earlier end.
- A refused continuation creates an ordinary empty session and a step whose input carries the problem; the step fails with it
  like with any other setup problem.

## Cost, to be measured

Durable stores a copy as a pointer to its source and an end, and reads through the chain. Measure starting and reading with a chain
of a few hundred copies, and the growth of the database, before ME1 relies on it.

## Work items

Engine, `SessionInfo.continues`, CLI `sessions`, UI session list, README, `examples/26-continue.ts` (scripted model): a second and a third
run that continue, the source unchanged, two copies of one source, a restart in between, every refusal.

## Out

Continuing a session inside its old run; merging copies; taking over a Docker workspace.
