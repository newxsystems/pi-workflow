# M7m: CRM settings and the supervisor in Telegram

Asked for by the owner on 2027-01-01. Built on MV1 and the six steps of 2026-12-31. No tests, no commit.

## Settings

1. `apps/crm/settings.ts` declares them: models and thinking levels of research, writing, forms and harvest; runs at once; forms per hour and
   quiet hours; attempts and rounds; the harvest goal; the peak-hour gate. The environment variables give the defaults as before, so a deploy
   changes nothing; a value changed in the database wins.
2. Identity, addresses, images, keys and paths stay in the environment.
3. **Outreach stays paused** (owner, 2026-12-26). Its two schedules are back in the app behind `outreach.on`, off by default, for people only.
   While it is off they do not even ask Twenty.
4. What a workflow needs from a setting it reads in a step, so a replay sees the same value (I4). Runs begun before go on.
5. The agent limit is the sum of the highest limits, so a raised limit never waits for a slot, nor does the supervisor.
6. The model-limit guard watches every provider, as models can change now. It remembers which one is limited.

## Supervisor

7. An ordinary agent (D14) with a Telegram bot: a mention starts a conversation, a reply goes on with it. Without `TELEGRAM_BOT_TOKEN` neither exists.
8. It has the tools to read runs and sessions, pause, resume, cancel and retry; the schedules; the settings and figures; two lookups in Twenty
   that only read; `ask` and `send_message`. No `start_run`: a lead started past its schedule could be researched twice at once.
9. **It never makes outreach happen.** The two outreach workflows are `peopleOnly` (new in the core: agents may look at, pause and cancel their runs,
   not start, retry, resume, branch or answer them), so are their schedules (agents may pause, not resume them), and `outreach.on` has no agents rule.
10. Agents get bounds on limits, thinking levels and the models in use; quiet hours, attempts and its own model are for people.

Core additions: `peopleOnly` in `defineWorkflow`, and the tools `list_schedules`, `pause_schedule`, `resume_schedule`.

## Checks

A served app with a fake Twenty and a fake Telegram, driven like a person in a group, with `deepseek-v4.1-flash`.
