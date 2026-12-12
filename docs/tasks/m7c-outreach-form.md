# M7c: outreach-form in the CRM app

Port the old `outreach-form@1` workflow into `apps/crm` beside the lead research workflows. Form only: no
`outreach-write` and no `send`.

## Goal

One approved contact-form Touch becomes one execution:

```
outreach-form@1
  read-form (queued, approved Touch + usable CONTACT_FORM channel)
  one form-filler agent (browser, no CRM tools)
  write-form (SENT / FAILED / BLOCKED on the Touch)
```

The form schedule offers one form at a time, as the old form column did. Research and forms share the same app,
database, Twenty client, model catalog, Docker image, UI and agent limit.

## Decisions

- **Same app.** `app.ts` registers `crmLead`, `crmResearch` and `outreachForm`; agents add `form-filler`; schedules
  add `formIntake`.
- **Existing Touch rows only.** The port reads `Touch` rows that are `OUTBOUND`, `transport = FORM`, `QUEUED`,
  approved and attached to a usable `CONTACT_FORM` channel. Creating those rows is `outreach-write`'s job, out of
  scope here.
- **Write gate.** Same as the old source: `outreach = ACTIVE`, not do-not-contact, `researchComplete = true`,
  `signalsToConfirm = 0`, stage `SCORED` or `CONTACTED`.
- **Pacing (owner, 2026-12-12).** `formIntake` runs `FORM_MAX_ACTIVE` forms at once (default 1), one per company
  (`groupLimit: 1`, group = company id). At most `FORM_PER_HOUR` submissions start in any rolling hour (default 4):
  the workflow records each start in `data/form-starts.json` inside its `put-files` step, and the poll offers only the
  room left, leaving out touches that already started. No form starts during `FORM_QUIET_HOURS` (default
  `00:00-08:00`, Los Angeles time; empty for none; a window like `22:00-07:00` runs past midnight) unless
  `FORM_IGNORE_QUIET_HOURS=true`. A run already going finishes normally.
- **Model (owner, 2026-12-12).** `form-filler` uses `FORM_MODEL`, Muse Ember 1.1 Free
  (`opencode-go/muse-ember-1.1-free`) unless the environment names another.
- **No CRM tools for the agent.** `form-filler` has `read` and `bash` only; `readForm` and `writeForm` run as
  trusted workflow steps.
- **Same image.** `FORM_ENV` uses `RESEARCH_IMAGE` with workspace `form`; the image already has Playwright.
- **Reply address.** `FORM_REPLY_TO` in `apps/crm/.env`; without it the schedule offers nothing and `read-form`
  skips with that reason.
- **Top-level execution.** A form is its own execution; it is not a child of `crmLead` (research has already ended
  by the time outreach starts). Its start tags include `company` and `lead`, so the sidebar card uses the lead name.
- Screenshot evidence is copied to `data/forms/<touchId>/` before the container is removed, as before.

## Files

```
apps/crm/outreach/form.ts          the workflow
apps/crm/outreach/form-data.ts     gate, read/write, evidence copy
apps/crm/outreach/form-schedule.ts the outreach-form schedule
apps/crm/outreach/form-pace.ts     quiet hours and the hourly limit
apps/crm/prompts/outreach-form.md  the prompt
apps/crm/schemas.ts               FormInput / FormResultSchema
apps/crm/agents.ts                form-filler
apps/crm/twenty/types.ts          Company outreach fields, Touch
apps/crm/twenty/load.ts           touch reads, outreach companies
apps/crm/config.ts                FORM_ENV, FORM_PROMPT, FORM_REPLY_TO, FORM_MODEL, form pacing settings
apps/crm/app.ts                   workflow, agent and schedule registration
```

## Verification

- `pnpm check` clean.
- `apps/crm/app.ts` imports with the normal env: workflows `crm-lead`, `crm-research`, `outreach-form`; agents
  include `form-filler`; schedules `crm-lead`, `outreach-form`.
- No live form run: there are no active outreach companies/queued form Touches in the current CRM. The first real
  form needs `FORM_REPLY_TO` and an approved form Touch.

## Out

`outreach-write`, `send`, creating or approving Touch rows, putting form sessions under the lead execution,
changing the form prompt, and tests.
