# M7m CRM settings and supervisor: report

Task: `docs/tasks/m7m-crm-supervisor.md`. Guide: `docs/guides/crm-supervisor.md`.

- New: `apps/crm/{env,settings,supervisor,supervisor-tools}.ts`, `prompts/supervisor.md`. `config.ts` keeps what is fixed.
- Core: `peopleOnly` workflows and three schedule tools; example 25 shows both.

## Review

A fresh read-only Sonnet reviewer found 1 blocker and 4 minor points; all are fixed:

- Blocker: with `outreach.on` true, the supervisor could resume an outreach schedule that a person had paused. Schedules can be `peopleOnly` now.
- Minor: `FORM_MAX_ACTIVE` above 5 stopped the app; a limited provider held back work that had moved to another; a message could name a model
  that did not write it; the supervisor's command lacked the `--url`.

## Checks

- `pnpm check` clean; wrong environment values stop the app with a message that names the setting.
- The real app with a fake Twenty, a fake Telegram, schedules that find nothing, and `deepseek-v4.1-flash` as the supervisor: two mentions at once and a
  reply. It read a lead and reported, without following it, an instruction planted in the evidence; raised `research.active` from 6 to 7; did not switch
  outreach on; paused the harvest; asked with buttons what an unclear "put that back" meant.
- Not checked: the real Twenty (`find_leads` is a new query), a real Telegram group, Docker, a deploy, and the schedules with real work.
