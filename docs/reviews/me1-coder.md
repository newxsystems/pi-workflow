# ME1 report: Telegram

Built 2026-12-31 by Claude against `docs/tasks/me1-telegram.md`. No new dependency, no commit, nothing under `apps/`.

## Files

| File | What it does |
|---|---|
| `src/engine/sent-messages.ts`, `send-tool.ts` | a connection that posts, the record of each message, the `send_message` tool |
| `src/engine/replies.ts` | one commit that looks at the session and takes a reply |
| `src/engine/session-doc.ts` | `promptAhead`, `early` (replies for the next prompt) and `next` (the run and the copy that go on) |
| `src/engine/answer.ts`, `agent-step.ts` | `finish` and `give_up` wait for queued replies; prompts take early replies along |
| `src/engine/workflow.ts`, `runs.ts` | `ctx.send`, `host.runs.reply` |
| `src/triggers/telegram.ts`, `telegram-api.ts` | the bot: webhook, access, quotes, sending, rate limit, long texts |
| `src/host/http.ts` | the webhook action `reply`, which waits while a session ends |

## Rules and where they hold

- **1, 5** `handle` in `telegram.ts` looks at the sender before anything else. **2** `recordSent`, `takeNoticeReply`.
- **3** `takeSessionReply`; `forkSession` moves kept replies to the copy; `messageQueued` refuses an early finish.
- **4** `TakenReply` and the start key. **6** the tag `telegram`, which child runs inherit. **7** the record is part of the step's commit.
- **8** `telegram-api.ts` passes on the kind of a network error, never its text.

## Known limits

- A reply that joins a step which then fails or runs out of time ends with that step.
- A session whose run lives on is continued as a copy; what that run does later in the session is not in the copy.

## Review

A Claude Sonnet reviewer found four major and four minor things; all were fixed.

- A reply that had joined an agent, or was kept for a prompt, could stay unread when its step ended first (time limit, cancel, a failed
  model). `takeBackUnread` now returns it to the session for the next prompt or reply; example 27 shows it with a cancel.
- Replies kept for a copy could be taken by the old session: they have their own list, `next.early`.
- A copy made by a child run was not recognized: the execution counts now, not the run.
- Two parallel `ctx.send` could store one result without its record: the record is now part of `writeRunChanges`.
- An answer in an agent's last turn was refused because of a queued reply, and lost: it counts now, and the reply is kept.
- A long text could end in an empty part. A text that was sent only in part now says so, and tries its later parts twice.
