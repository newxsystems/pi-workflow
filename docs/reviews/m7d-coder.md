# M7d coder report: `outreach-write` in the CRM app

Implemented. `pnpm check` clean. No tests, no real model call, no new dependency, no commit.

## What is there

- `apps/crm/outreach/rules.ts`: the old write gate, form/email channel choice, and `dueMessages` with the form/email
  phase order and gaps.
- `apps/crm/outreach/write-data.ts`: `readWrite`, `writeTouch` and `listOpenWrites`; Touch rows keep their
  `DRAFT`/`BLOCKED`/`CANCELLED` states.
- `apps/crm/outreach/write.ts`: `outreach-write@1`; writer → deterministic checks → reviewer → revision, at most
  three rounds; a failed run writes a CANCELLED Touch for that attempt.
- `apps/crm/outreach/write-schedule.ts`: `outreach-write`, every 60 s, `maxActive: 1`, `groupLimit: 1`, group `write`.
- `apps/crm/prompts/outreach-write-{common,writer,reviewer}.md`: the old prompts, copied.
- `apps/crm/schemas.ts`: `Draft`, `Review`, `WriteInput`.
- `apps/crm/agents.ts`: `outreach-writer` and `outreach-reviewer`, no tools and no environment.
- `apps/crm/twenty/types.ts` and `load.ts`: the Touch fields the writer needs, plus Company `lives`, `tier`,
  `scoreTotal` and Person `outreach`, `rank`.
- `apps/crm/config.ts`: writer prompts, `WRITE_MAX_ROUNDS = 3`, `WRITE_ATTEMPTS = 2`.
- `apps/crm/app.ts`: workflow, two agents and schedule registered.

## Decisions

- One message at a time; the old write column behaviour is `maxActive: 1`.
- Writer and reviewer have no tools or environment; the task JSON is their whole input.
- Evidence names come from the DONE research rows' `evidenceFiles`, not a local workspace; there is no writer
  container.
- A form write creates the form Touch; a person approves it; `outreach-form` submits it.
- A failed writer/reviewer round writes a CANCELLED Touch and the next poll offers attempt 1. A second failure stops
  there. A passed draft is DRAFT; an exhausted one is BLOCKED with the issues.
- The writer/reviewer prompts and deterministic checks are ported from the old workflow.
- Start keys include the attempt count, so a CANCELLED attempt does not block the next one.

## Checks

- `pnpm check` clean.
- `apps/crm/app.ts` imports: workflows `crm-lead`, `crm-research`, `outreach-form`, `outreach-write`; agents include
  `form-filler`, `outreach-writer`, `outreach-reviewer`; schedules `crm-lead`, `outreach-form`, `outreach-write`.
- Live read against Twenty: `loadOutreachCompanies`, `listOpenWrites` and `listOpenForms` all return empty because no
  company currently has `outreach = ACTIVE`.

## Not verified

- No live writer/reviewer round; no active outreach company exists in the CRM.
- No form submission: `FORM_REPLY_TO` is not set in `apps/crm/.env`, and there is no approved form Touch.
- Email DRAFTs are created by the writer but no `send` workflow is ported, so they will not leave the CRM yet.

## Open

- `outreach-write` creates form and email DRAFTs; approval is still a person's action in Twenty.
- A CANCELLED form write does not need `FORM_REPLY_TO`; an approved form does.
- `send` remains out of scope.
