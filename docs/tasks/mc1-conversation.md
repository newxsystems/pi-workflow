# MC1: one run per conversation

Asked for by the owner on 2027-01-01. Until now every reply in Telegram started a run with a copy of the session. Built on ME1, MN1 and MQ1.

1. **`ctx.nextMessage(key, { session, timeoutMs })`** waits for the next message of a person in a session of this run: `{ text, by, tags }`, or
   `expired`. It is a wait like `ctx.waitFor`: durable, without a slot, kept through a pause and a restart.
2. **`listens: true`** on `ctx.agent` says that the run waits for such a message after the step. A reply between the answer and the wait is then kept
   for that wait, and one between a message and the next prompt goes along with that prompt (I21).
3. A reply to a session whose run waits is delivered to it, in the one commit that looks at the session. When the wait is over, the run has ended or
   its workflow version is not in the host any more, a new run continues a copy, as before.
4. `tags` say where the message was written; `ctx.tag(tags)` makes the next messages of the run answer it.
5. **A copy keeps the provider's session ID** of its source, so the provider can find its cache. Durable gives every copy a new one.
6. The CRM's supervisor is one run per conversation, version 2. It ends after `supervisor.idle-hours` (24) without a message, or after 100 messages
   (a run has at most 2,000 operations); a later reply goes on with a copy. A failed
   answer is told to the person, and the conversation stays open.

Known limit: when a reminder's turn runs in the session while the wait is open and ends without reading a reply, that reply goes along with the
next one instead of waking the run. The supervisor sets no reminders.
