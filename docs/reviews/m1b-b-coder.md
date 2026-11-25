# M1b Part B coder report

Part B only: work items 5 to 8 and the rest of the acceptance list, including `examples/03-records.ts`. No tests, test
helpers or scripts were written. Nothing was committed.

## Checks

`pnpm check`:

```
$ tsc --noEmit
```

All three examples ran:

```
node examples/01-feature.ts   -> Example 01, hard and easy feature results
node examples/02-parallel-children.ts -> Example 02, acme and globex results
node examples/03-records.ts   -> delivery: delivered, result ..., tree, sessions, events
```

Example 03 output ends with the tree, the four sessions grouped by run (`planner`/`coder` on run 15 and one `writer` on
each child run), and 39 events from storage after closing and reopening the host. Node prints its usual
`ExperimentalWarning: SQLite is an experimental feature`; that is a warning.

## Work item 5: trigger and deliver `by`

- `src/engine/run-doc.ts:6-12` defines `Trigger`; `:21` stores it in the run document. A child run stores `trigger: null`
  and keeps its parent in `parentRunId`/`parentKey` (`run-doc.ts:18-19`).
- `src/engine/runs.ts:49-52` adds `StartOptions`; `:186-205` defaults the trigger to `manual`, validates its shape and
  writes it in the start document. `src/index.ts` exports `StartOptions` and `Trigger`.
- `src/engine/workflow.ts:628-681` creates a child document with `trigger: null`; the parent fields are written there.
- `src/engine/runs.ts:263-317` accepts `{ by? }`, stores it in the wait's inbox and writes it on `event.delivered`.
- `src/engine/waits.ts:7-11` adds `by` to the inbox state.

## Work item 6: tags

- `src/engine/tags.ts:2-38` holds the exact limits: 32 tags, key `[a-z0-9][a-z0-9_.-]{0,63}`, value 1 to 256 characters,
  with messages that name the bad or extra tag.
- `src/engine/context.ts:33`, `:68`, `:79` add session tags, `ctx.tag` and `defineWorkflow({ tags })`.
- `src/engine/run-doc.ts:14-37` stores the creation tags and the current tags separately plus `tagCalls`, the number of
  `ctx.tag` calls already reflected in the current tags. `initialRunDoc` (`:62-86`) copies the creation tags into both
  and starts `tagCalls` at 0.
- `src/engine/runs.ts:195-198`, `:227-240` merge definition tags then start tags, validate them and write them as both
  creation and current tags in the start document, and as `tag.set` events.
- `src/engine/workflow.ts:156-160` starts each execution from the stored creation tags, not the stored current tags.
  `:740-760` applies every `ctx.tag` call in program order to that observable set and checks the 32-tag limit on that set,
  so a conditional replay sees the same tags as the first execution at the same program point.
- A call at position `tagCall` only becomes dirty when `tagCall > storedTagCalls` (`workflow.ts:752-759`). An older
  value replayed on the way to a later stored call is applied to memory but never written or logged. `writeRunChanges`
  (`:200-288`) compares dirty tags with the stored current tags only when writing and advances `doc.tagCalls`;
  `markWritten` (`:262-285`) clears dirty tags and pending tag events only after the commit resolves.
- Child tags are at `src/engine/workflow.ts:628-681`: the child definition's tags first, then the parent's observable
  tags at that moment. Child `tag.set` events are in the same parking commit.
- Session tags are at `src/engine/workflow.ts:586-606` and `:1008-1037`; they are written in the `SessionDoc` in the
  commit that creates the session (`src/engine/session-doc.ts:5-22`).

## Work item 7: event log

- `src/engine/events.ts:14-34` is the one tagged union and the `wf.event` entry kind. `:37-49` cuts error text at 2 KiB
  on a UTF-8 character boundary. `:51-58` builds `op.ended`; `:62-68` appends data-only entries (no `model`).
- `src/engine/workflow.ts:326-398` derives a run's events from the same writes that store their facts, with a sequence
  number and time recorded when each event happened. `appendInOrder` (`:400-403`) appends the events of one commit in
  that program order. Nothing is queued outside a commit, so a rollback writes nothing and a replay after a cut-off finds
  the stored fact and does not write the entry again.
- `op.created` is written by the parking commit (`workflow.ts:962-974`) from the newly written `ops`, at the program
  position of the `ctx.agent`/`ctx.child`/`ctx.waitFor`/`ctx.sleep` call. Internal retry timers have no `createEventInfo`
  (`workflow.ts:477-484`) and are skipped by `eventsForWritten` (`:326-348`), so they get no `op.created`.
- `step.ended` and `step.attempt-failed` are written by the step commit (`workflow.ts:521-540`); their sequence and time
  are recorded in `stepEventInfo` when the step state changes (`:561-576`).
- `op.ended` now comes from the operation task's own terminal commit:
  - agent turn, completed/failed/aborted: `src/engine/agent-step.ts:203-205`, `:224-226`, `:234-236`;
  - wait, immediate value/completed/aborted: `src/engine/waits.ts:61-63`, `:93-95`, `:102-104`;
  - sleep timer, completed/aborted: `src/engine/waits.ts:122-125`, `:132-135`; internal retry timers are skipped;
  - child run, completed/failed: `src/engine/workflow.ts:886-909`, which writes the child's `run.ended` and the parent's
    `op.ended` in that one commit; child run aborted: `workflow.ts:114-122`.
  The event uses the task input's `runId` and `key`. A faulted or orphaned operation has no commit of ours and therefore
  no `op.ended`. The delivery path no longer writes `op.ended`.
- `run.started` is in the start commit (`src/engine/runs.ts:243-246`) and in the child-creating parking commit
  (`workflow.ts:661-681`). `run.ended` is in the terminal commit for a completed run with no leftover work
  (`workflow.ts:877-910`), in the finish phase when there was leftover work (`workflow.ts:1030-1067`), and for session
  conflicts (`:947-961`). Failed runs use `workflow.ts:877-910`. A cancelled run gets `run.cancel-requested` and
  `run.ended` in its abort commit (`workflow.ts:95-123`). A scheduler-ended fault/orphan has no `run.ended`.
- `event.delivered` is in the delivery commit (`src/engine/runs.ts:292-317`), after the table reads and `tx.signal`.
- `ctx.note` is at `workflow.ts:762-790`: JSON, at most 64 KiB, and a key in `RunDocState.notes` makes the replay skip it.
  The note entry is written in the next commit that stores the note (`writeRunChanges`, `workflow.ts:215-242`).

## Work item 8: reading

- `src/engine/runs.ts:345-366` `execution(id)`: reads the top-level run, scans the tasks of its conversation, builds the
  run tree, takes status from the task record and operations from `doc.order` then the remaining ops and steps
  (`:634-692`). Inline step values are exposed (`:722-784`).
- `src/engine/runs.ts:368-407` `sessions(id)`: one `scanConversations({ ownerConversationId })` scan, paged, then
  `SessionDoc` and `UsageDoc` per session. Token use and cost are summed from Durable's usage document (`:793-824`).
- `src/engine/runs.ts:409-443` `events(id, { limit, cursor })`: oldest first from the execution conversation, paged.
- `src/engine/runs.ts:445-459` `transcript(conversationId, { limit, cursor })`: oldest first, paged.
- `src/engine/runs.ts:328-343` and `:595-618` `list`: when a workflow is named, it scans by the registered task kind(s);
  with no filter it merges the kinds of all registered workflows. It never scans all tasks.

## I15, per way a run ends

The run document and session documents are never retired (`run-doc.ts:89-108`, `session-doc.ts:15-24`); the event entries
are ordinary table rows. The readers above are `runs.execution`, `runs.sessions`, `runs.events` and `runs.transcript`.

- **Completed:** with no leftover work, `commitTerminal("completed", ...)` writes the final document and events in one
  terminal commit (`workflow.ts:877-910`, called at `:950`). With leftover work, the run first stores a `finish`
  checkpoint with the result and pending records (`workflow.ts:930-948`), then the `finish` phase aborts that work and
  writes the terminal document and `run.ended` (`workflow.ts:1030-1067`). `execution` reads the final document and task
  record; `sessions` reads the session documents and usage; `events` reads every entry including `run.ended`.
- **Failed:** the same terminal commit is used for a fatal workflow error, a non-JSON result and a thrown workflow error
  (`workflow.ts:916-933`), and for the two-live-agents-in-one-session conflict (`:947-961`). It stores the final document
  and `run.ended` failed. The readers are the same.
- **Cancelled:** the run task's abort handler writes `status: "cancelled"`, `endedAt`, `run.cancel-requested` and
  `run.ended` cancelled, plus the parent `op.ended` for a child, in its terminal commit (`workflow.ts:95-123`). Durable aborts child runs bottom up, and each
  child run's own abort handler writes its document too. The readers are the same.
- **Faulted/orphaned:** there is no terminal commit of ours. The document stays at the last start, step or parking
  commit. `execution` takes the status and error from the task record (`runs.ts:634-665`), not from the document, so the
  run reads as failed while its operations, sessions, step values, tags and events remain readable. Per the task it has
  no `run.ended` entry.

## Deviations and choices

1. **`RunDocState.notes` was added.** The task lists the run document's fields without a note marker. Exactly-once notes
   across replays need a durable marker; `notes: Record<string, true>` is written in the same commit as the note entry
   and takes part in document compaction (`run-doc.ts:36`, `:97-108`).
2. **`EventInboxState.by` was added.** `event.delivered` needs the caller's `by`; it is stored with the inbox in the
   delivery commit (`waits.ts:7-11`, `runs.ts:292-317`).
3. **Child tag order.** A child gets its own `defineWorkflow({ tags })` first and the parent's tags at the moment of
   `ctx.child` last, consistent with "later sources win". The task only says a child starts with its parent's tags.
4. **`step.attempt-failed` is written for the final failed attempt too**, followed by `step.ended` failed in the same
   commit. The task lists both entry types and does not say to omit the last failed attempt.
5. **`run.cancel-requested` and `run.ended` cancelled share the abort commit.** A separate request commit would need its
   own exactly-once marker and could leave a request event for an abort that never happened.
6. **`execution` exposes step values but not durable operation result payloads.** Agent answers stay in their session
   transcripts; the run document owns step results. Operation status, task id, session, timestamps and errors are exposed.
7. **`op.created.agent` is always `null`.** There are no agent definitions until M3; the field is present in the tagged
   event and the session document.
8. **`SessionInfo.usage` is the sum of the Durable usage document's model and tool buckets** into input, output,
   cacheRead, cacheWrite, reasoning, totalTokens and cost. The raw buckets are not exposed.
9. **Document versions stay at 1.** The task says there is no data to migrate; the new fields are part of version 1.
10. **`events` and `transcript` cursors are entry ids as strings**, like `list`'s task-id cursor.

## Fixes after review 1

1. **Finding 1, tags.** `RunDocState` now has `creationTags`, current `tags` and `tagCalls`
   (`src/engine/run-doc.ts:14-37`). `execute` builds its observable tags from `creationTags`
   (`src/engine/workflow.ts:156`) and applies every `ctx.tag` call in program order (`:740-760`). Only calls after
   `storedTagCalls` are dirty or logged; the writer compares those dirty values with the stored current tags and advances
   `doc.tagCalls` (`:200-288`). A replay that passes an older value before reaching the stored later call therefore
   writes nothing and logs no `tag.set`. Child tags come from that observable set (`:628-681`), and the 32-tag limit is
   checked on it at every call, so it is the same on every execution.
2. **Finding 2, `op.ended` out of the run.** `eventsForWritten` no longer emits `op.ended`
   (`src/engine/workflow.ts:326-398`). The agent turn (`src/engine/agent-step.ts:203-236`), wait and sleep timer
   (`src/engine/waits.ts:61-135`), and child run (`src/engine/workflow.ts:886-909` completed/failed, `:114-122` aborted)
   append it in their own terminal commit. A child run also writes its own `run.ended` in that commit. Internal retry
   timers record no `createEventInfo` (`workflow.ts:477-484`), get no `op.created`, and skip `op.ended` in the timer
   (`waits.ts:122-135`). Signals and table reads still come before `appendEntry`: agent release/read first
   (`agent-step.ts:196-226`), then the event; wait reads its signal before its commit (`waits.ts:88-96`).
3. **Finding 3, event order.** Run events carry a sequence and the time they happened: tags/notes at the call
   (`workflow.ts:740-790`), created operations at the operation call (`:477-484`), step events at the state change
   (`:561-576`), child run start at creation (`:661-681`), and `run.ended` at the terminal commit (`:876-909`).
   `appendInOrder` sorts and appends them in that program order (`:400-403`). The old `op.ended` delivery derivation is
   gone.
5. **Finding 5, error cut.** `clipError` (`src/engine/events.ts:37-49`) cuts the UTF-8 bytes at 2 KiB and backs off to a
   character boundary, so it is valid UTF-8 and never longer than 2 KiB.

## Leftover work

A completed run no longer stays `completing` behind work it no longer awaits.

- `src/engine/state.ts:35-37` adds the `finish` checkpoint phase with the stored result.
- `src/engine/workflow.ts:930-948` checks the run's live owned tasks after the workflow returned a valid result. If any are
  live, it commits the `finish` checkpoint together with the delivery order and every other unwritten run-document fact,
  with status still `running`, then returns. If none are live, it keeps the single terminal commit at `:950`.
- `src/engine/workflow.ts:94` registers the phase, and `:1030-1067` is the handler: it aborts every live owned task with
  `runtime.abortOwned` (`:1035-1036`), retry timers included, then commits the terminal completed outcome with the stored
  result, the run document and `run.ended` (plus the parent's `op.ended` for a child run). A rerun after a crash aborts
  only what is still live; a stored terminal commit ends the task, so no entry is written twice.
- Aborted operations use their normal abort handlers. An agent first gets its session conversation through
  `runtime.conversation()` and calls `ConversationHandle.abort()` (`src/engine/agent-step.ts:231-235`), so the model turn
  in the session conversation stops and the conversation is idle before the step ends. Only then does it release the
  slot, write `op.ended` and commit the aborted terminal outcome in one commit (`:236-241`). A rerun after a crash calls
  `abort()` again on an idle conversation, which is safe; a step still queued for a slot leaves `Slots.queue` through
  `releaseSlot` (`src/engine/slots.ts:35-57`). The agent task stays nonterminal until that commit, so the session
  conflict check still refuses another live step in that session. A run cancel that also aborts the same conversation is
  safe because the conversation abort waits for idle and a repeated abort on an idle conversation resolves.
- A wait writes `op.ended` (`src/engine/waits.ts:100-105`), and a child run writes its cancelled `run.ended` plus the
  parent's `op.ended` (`src/engine/workflow.ts:114-122`). A cancellation that arrives during `finish` still takes the
  run's abort handler and ends the run cancelled.
- Readers still take the task status: `running` through the finish checkpoint and until the terminal commit. `runs.get`
  and `runs.list` are unchanged, and `runs.execution` reads the final document after the task is terminal.
- `examples/03-records.ts:74-82` races an unanswered 30-day `waitFor("leftover")` against an agent, returns at once, and
  the printed tree shows `wait leftover aborted`.

- `src/engine/workflow.ts:68-88` builds every terminal run's `run.ended` and, for a child run, the parent's `op.ended`; `commitTerminal`, the session-conflict branch, the abort handler and `finish` all use it (`:144`, `:910`, `:979`, `:1059`).
- This closes review 2 finding 1: a child run ended by the session-conflict branch now writes both terminal entries.

## Open doubts

1. Failed, cancelled and faulted reading was reasoned from the commit and abort paths, not exercised: examples 01 and 02
   complete, and example 03 completes after a caught step failure. No tests are allowed.
2. An event that arrives before its wait exists is logged as `event.delivered` when it is accepted into the inbox
   (`runs.ts:303-317`). If the wait is created later with a schema that refuses that early value, the log already has the
   delivery entry even though the wait refuses the value at creation. The value itself is still handled by the existing
   wait refusal path.
3. Two concurrent `cancel` calls on one live run are not exercised. Durable runs one abort invocation per task, but the
   duplicate-`run.cancel-requested` case is only reasoned.
4. Session tags are written when the session is created; a later `ctx.agent` with the same session and different tags
   does not rewrite them. The task says the session document is written in the commit that creates the session.
5. A scheduler-faulted run's document keeps its last status (`running` or `waiting`). The reader always takes the task
   status, so `execution` shows `failed`; a direct document reader would see the older status, as the task allows.
6. The tag replay path (an older `ctx.tag` value passed before a stored later value) is reasoned from the position
   counter and is not exercised by an example; no tests are allowed. The examples do replay tags across normal waits and
   child creation, and reopen the host afterwards.

## Summary

Part B adds trigger and delivery attribution, validated per-run and per-session tags, the append-only `wf.event` log with
one tagged union, and the storage readers `execution`, `sessions`, `events`, `transcript` and a kind-based `list`. Run
facts continue to be written incrementally through `writeRunChanges`/`markWritten`, events are derived from the same
commits and therefore cannot repeat on replay, and step values remain readable from the run document. A completed run
with leftover operations now parks in a `finish` checkpoint, aborts them, and only then writes its terminal outcome. Example 03 closes
and reopens the host and prints the tree, grouped sessions and event log from storage. `pnpm check` is clean and all three
examples run.
