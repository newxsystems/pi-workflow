# MQ1 report: asking a person

Built 2026-12-31 by Claude against `docs/tasks/mq1-ask.md`. No new dependency, no commit, nothing under `apps/`.

## Files

| File | What it does |
|---|---|
| `src/engine/subagents.ts` | `subagentsDo`: whether a step's subagents work, only ask, or are done; the parent hears of every change |
| `src/engine/unread.ts` | `messageCame`: a message of this turn that the agent has not read, queued or handed to a call |
| `src/engine/questions.ts` | the open questions of a step, their answers and signals |
| `src/engine/ask-tool.ts` | the `ask` tool: posts, records, sleeps, and goes on once the step has a slot |
| `src/engine/agent-step.ts` | `peopleOf`: whether a step waits only for people; `untilWanted`: a step without a slot waits for them, then for the resume |
| `src/engine/replies.ts` | an answer comes first; `closeAll` for a reply beside the question |
| `src/engine/runs.ts` | `deliverIn` delivers to waits of child runs too |
| `src/engine/workflow.ts` | `ctx.ask`: a posting step and a wait |
| `src/triggers/telegram.ts` | buttons and presses |

## Rules and where they hold

- **1** `closeQuestion` in the commit of the answer; `deliverIn` for waits. **2, 3** `awaitAnswer` goes to `pausing`, `suspend` gives slot
  and time back; `acquire` gives a subagent no place while its parent is held.
- **4** `takeSessionReply`, `messageCame` in the tool's commit, `mustWait` in `answer.ts`. **5** `post` and `waitFor`; the inbox keeps an early answer. **6** `untilWanted`, `isLive`.
- **7** `buttonsOf`, `handlePress`, `done` of the webhook action.

## Review

A Claude Sonnet reviewer found four major things and one minor; all were handled.

- A reply that came while a question was being sent waited unread behind it. The question does not open then.
- A reply that took the place of an answer was lost when the step ended before the agent read it. It is kept like any unread reply.
- `finish` beside `ask` in one turn turned later replies away for as long as the question was open. `finish` waits now.
- When a subagent asked, its parent held an agent slot for as long as the person took; when a parent asked beside a working subagent,
  it gave the slot back too early. A step gives it back exactly when everything it waits for is a person.
- The clock stayed stopped when another tool worked on beside the question. It runs again.

Found while fixing: a subagent could go on before its parent had a slot again, after an answer and also after a resume (MP1, MS1).

The reviewer checked these fixes once more: they hold. It found two minor things where a pause and an open question meet, both fixed: after
the resume a clock could stay stopped, and a call that the pause held could wait for the answer to the other question. A step now parks
afresh after each pause. That a held call starts then was not seen in a run: all calls of one turn pass the gate together, so only calls
from a script can be held there.

## Known limits

- A step that is paused, or asks, while another of its tools works looks once a second whether it rests. That second counts as its time.
- A crash between Telegram's answer and our record asks twice (rule 8).
- If an agent step dies of an internal error while one of its calls waits for a person, and the workflow catches that and completes, the
  run stays `completing`: nobody can answer the call any more. By Durable's code a cancel ends it; this was read, not tried.
