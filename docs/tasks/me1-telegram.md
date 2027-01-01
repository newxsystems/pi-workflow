# ME1: Telegram

Read `AGENTS.md`, `docs/plan.md` ("The next six steps", step 5), `docs/tasks/mp1-pause.md` and `docs/tasks/mn1-continue.md`,
then `src/engine/`, `src/triggers/webhook.ts` and the webhook part of `src/host/http.ts`.

A bot on our server. A person mentions it and a run starts; a person replies to one of its messages and the session that sent
the message hears it. The engine learns only two general things: a message a run sent, and a reply to it. Telegram is one
connection that uses them.

## Shape

```ts
const bot: Telegram = telegram({
  path: "/hooks/telegram",
  token: () => process.env.TELEGRAM_TOKEN,
  secret: () => process.env.TELEGRAM_SECRET,
  allow: [123456789],     // Telegram user IDs
  home: 123456789,        // the chat for runs that nobody asked for in Telegram
  onMention: chat,        // the workflow that a mention or a reply starts; its input is TelegramMessage
});
defineApp({ webhooks: [bot.webhook], agents: [defineAgent({ name: "operator", tools: [bot.sendMessage] })], … });
await ctx.send("reply", { via: bot, text, session: "chat" });
```

`TelegramMessage`: `text`, `by` (the person's name), `chat`, `message`, and for a reply `session` and `agent`. The workflow passes them on:
`agent: m.agent ?? "operator"`, `continues: m.session`.

## Rules

1. **What does something.** A message of an allowed person that mentions the bot starts a run of `onMention` in a new session; when it
   is itself a reply, the text of the message it replies to goes along as a quote. A reply to a message of the bot, without a
   mention, goes to the session that sent it (rule 3). Everything else is answered 204 and stored nowhere, also what others write.
2. **Sent messages** are recorded with their run and session: `send_message` records the session of the agent, `ctx.send` the one it
   names. A reply to a message without a session (a notice), or to one we do not know, starts a run in a new session with that
   message as a quote.
3. **A reply to a session** is one commit that looks at the newest continuation of that session:
   - its agent works: the reply is queued and joins after the tools that run now. `finish` and `give_up` are refused while a reply is
     queued, without counting as a failed answer, so the agent always sees it;
   - its next prompt is still to come (it waits for a slot, is paused before it, or follows up): the reply goes along with that prompt;
   - a run that an earlier reply started has not made its copy yet: the reply is kept for the copy;
   - it is at rest: a new run of `onMention` starts and continues it (MN1), also when its old run still goes on with something else;
   - it is ending this very moment: the webhook waits a few seconds and then answers 503, so Telegram sends the reply again.
   So several replies to one message stay one conversation, in the order they came.
4. **Once.** Telegram repeats a delivery it got no answer for. A message has one key, `telegram/<bot>/<chat>/<message>`, and is taken once.
5. **Access** is per person: `allow` lists user IDs, an empty list allows nobody. Runs carry the tags `asked-by` (`telegram:<id>`) and
   `telegram` (where it was asked); a reply that joins writes the event `message.received` with `by`.
6. **Where messages go:** a reply to the message that asked for the run, also from its child runs, or to `home`. Text is sent plain.
   A text above Telegram's limit is sent in parts, each recorded.
7. **`ctx.send`** is a step: its record and its result are one commit. A crash between Telegram's answer and that commit sends twice.
   An interrupted `send_message` is reported to the model as interrupted; it is not sent again by itself.
8. **I17:** the token and the secret are functions, read at use. The token is part of Telegram's URLs, so errors carry only the method
   and Telegram's own description. The webhook's secret header is compared in constant time.
9. `api` sets another Bot API server (Telegram supports self-hosted ones); the example uses it for a local fake.

10. **What the agent reads** (2027-01-01): the owner's first real conversation showed that the agent did not know it was in Telegram. Each message is a
    `<telegram_message>` with the writer, the chat, the time, `conversation="new"` or `"continued"`, and the message it replies to. This takes the place
    of the plain quotes of rules 1 and 2.

## Work items

1. `src/engine/sent-messages.ts`: `Messenger`, the records. `src/engine/replies.ts`: rule 3. `src/engine/send-tool.ts`: the tool.
2. `finish`/`give_up` and the agent step: queued replies, and messages that go along with the next prompt.
3. `ctx.send`; `host.runs.reply`; webhook action `reply`; event `message.received` in the CLI and the index.
4. `src/triggers/telegram.ts` and `telegram-api.ts` (calls, rate limit, parts).
5. `examples/27-telegram.ts` with a fake Bot API server in the same process: a mention, a stranger, a plain message, a reply while the
   agent works, two quick replies after it ended, a reply to a notice, a repeated delivery, a long text, a restart, a wrong secret.
6. README "Telegram" with the setup (webhook registration, privacy mode, which path to publish), plan, report `docs/reviews/me1-coder.md`.

## Not in this step

Buttons and questions (MQ1). Photos, files and voice: only text and captions are read. Markdown. Edited messages. Rights per person.
Discord and Slack.
