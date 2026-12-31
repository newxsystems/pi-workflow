# MQ1: asking a person

Read `AGENTS.md`, `docs/plan.md` ("The next six steps", step 6), `docs/tasks/mp1-pause.md` and `docs/tasks/me1-telegram.md`, then
`src/engine/agent-step.ts`, `pause-gate.ts`, `replies.ts`, `waits.ts` and `src/triggers/telegram.ts`.

An agent or a workflow asks a person something and waits, for days if need be. Waiting costs nothing: no slot, no time.

## Shape

```ts
defineAgent({ name: "operator", tools: [bot.sendMessage, bot.ask] });
const answer = await ctx.ask("publish", { via: bot, question: "Publish version 3?", choices: ["yes", "no"], timeoutMs: DAY });
if (answer.kind === "value" && answer.value.choice === "yes") …
```

An answer is `{ text, choice, by }`. `choice` is the choice that was pressed or typed, or null for any other text. The code or the agent
decides what another text means, so nothing a person writes is refused.

## Rules

1. **Answering.** A press on a button, or a reply to the question. The first one counts. A later press does nothing and says so; a later
   reply is an ordinary reply to the session or notice (ME1). Only people on `allow` answer, by button too. The answer keeps `by`.
2. **`ask`** (the agent's tool, `question` and up to 10 `choices`) records the question with its call and then sleeps. Several calls
   in one answer wait side by side.
3. **No slot, no time.** Once every call of the session rests, the step gives its slot back and stops its clock, as for a pause. Another
   tool of the same turn that still works keeps both until it is done. After the last answer the step queues for a slot, and only
   then do its calls go on (I7, I20). Subagents give their place back the same way, and a step whose open subagents all wait for a person
   gives its slot back too; while one of them works, it keeps the slot and its clock stands still, as in MS1. A subagent goes on only
   when its parent has a slot again.
4. **A reply to another message** of a session with open questions ends them: the agent gets the text in place of an answer.
   Otherwise it would wait unread behind the question. For the same reason no question opens while a message is queued, and `finish`
   waits for open questions. A text that an agent did not get to read before its step ended is kept as in ME1.
5. **`ctx.ask`** is a send step (`<key>:question`) and an ordinary wait (`<key>`), so an answer between the two is kept. It works in child runs.
   `timeoutMs` gives `{ kind: "expired" }`. A late press says that the question is closed.
6. **Pause and cancel.** An answer during a pause is stored; the step goes on after the resume. A cancelled or ended step takes no answer.
7. **Telegram:** choices are buttons below the question, one per row. The press names the choice by its number; the text comes from our
   record. After the answer the buttons go away. These calls to Telegram are a courtesy: when they fail, the answer still counts.
8. A crash between Telegram's answer and our record asks twice; an answer to the unrecorded question starts a new session.

## Work items

1. `src/engine/questions.ts`: the open calls of a step, their signals, the answers. `src/engine/ask-tool.ts`: the tool.
2. `agent-step.ts`: suspend for open questions, wake after the last one.
3. `replies.ts`: answers first, then replies; `runs.ts`: delivering to child runs' waits. `ctx.ask` in `workflow.ts`.
4. `telegram.ts`: buttons, presses, taking buttons away.
5. `examples/28-ask.ts`: a press, a typed answer, a slot free for another agent while one waits, a time limit that does not count,
   a restart while waiting, `ctx.ask` in a child run, an expired one, a stranger's press, a second press, rule 4 with its three
   cases, a pause, a subagent that asks.
6. README, plan (steps done, layout, I20), report `docs/reviews/mq1-coder.md`.

## Not in this step

Questions to several people, votes, forms, reminders of open questions.
