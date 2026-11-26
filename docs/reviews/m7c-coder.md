# M7c coder report: `outreach-form` in the CRM app

Implemented. `pnpm check` clean. No tests, no real model call, no new dependency, no commit.

## What is there

- `apps/crm/outreach/form.ts`: `outreach-form@1`; `read-form` step, `form-filler` agent, `write-form` step.
- `apps/crm/outreach/form-data.ts`: the `canWrite` gate, form-channel check, `readForm`, `writeForm`, first-send
  stage move and `data/forms/<touchId>` screenshot copy.
- `apps/crm/outreach/form-schedule.ts`: `outreach-form`, every 60 s, `maxActive: 1`, `groupLimit: 1`, group `form`.
- `apps/crm/prompts/outreach-form.md`: the old form prompt, unchanged.
- `apps/crm/schemas.ts`: `FormInput`, `FormResultSchema` and the `FormResult` type.
- `apps/crm/agents.ts`: `form-filler`, no CRM tools, `read` and `bash`, `maxTurns: 60`.
- `apps/crm/twenty/types.ts` and `load.ts`: `Touch`, `loadTouches`, `loadTouch`, `loadOutreachCompanies`, and the
  Company fields `outreach`, `signalsToConfirm`, `firstSentAt`.
- `apps/crm/config.ts`: `FORM_ENV`, `FORM_PROMPT`, `FORM_REPLY_TO`.
- `apps/crm/app.ts`: workflows `crm-lead`, `crm-research`, `outreach-form`; the form agent; schedules
  `crm-lead`, `outreach-form`.

## Decisions

- The form is a **top-level** workflow and its own execution; research already ends before outreach starts. It is
  not a child of `crm-lead`.
- The form schedule reads only existing `Touch` rows: `OUTBOUND`, `transport = FORM`, `QUEUED`, approved, with a
  usable `CONTACT_FORM` channel. Creating those rows is `outreach-write`'s job and is not ported here.
- The form agent has no CRM tools. The workflow writes `SENT`, `FAILED` or `BLOCKED` to the Touch after the agent.
- `FORM_REPLY_TO` must be set in `apps/crm/.env`; without it the schedule offers nothing and `read-form` skips
  with that reason.
- The prompt's `submitted` outcome without `formFound` is downgraded to `not_submitted`, as before.
- A screenshot is copied to `data/forms/<touchId>/` before the container is removed.
- `submitted` moves `SCORED` to `CONTACTED` and sets `firstSentAt` when it is empty, as the old source did.

## Checks

- `pnpm check` clean.
- `apps/crm/app.ts` imports with the normal `.env`: workflows `crm-lead`, `crm-research`, `outreach-form`; agents
  include `form-filler`; schedules `crm-lead`, `outreach-form`.
- `loadOutreachCompanies` was queried against the live CRM: no active outreach companies yet, so the form schedule
  correctly has nothing to offer.

## Not verified

- No live form submission. There is no approved form Touch and `FORM_REPLY_TO` is not set, so no form run was
  created.
- The browser flow depends on the research image's Playwright setup; that image is shared, but no form run exercised
  it.

## Open

- `outreach-write` is still needed to create and approve form Touch rows; this port only consumes them.
- A form run that fails before `write-form` leaves the Touch queued and its start key used; it needs `retry` or a new
  approved Touch. This matches the old workflow's no-update-on-agent-failure behaviour.
