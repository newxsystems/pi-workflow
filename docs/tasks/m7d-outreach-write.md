# M7d: outreach-write in the CRM app

Port the old `outreach-write@1` workflow into `apps/crm` beside `crm-lead`, `crm-research` and `outreach-form`.

## Goal

One due message becomes one execution:

```
outreach-write@1
  read-write (canWrite, research, signals, history, channel)
  writer → mechanical checks → reviewer → revise, at most 3 rounds
  write-touch (DRAFT when it passed, otherwise BLOCKED; CANCELLED on a failed run)
```

A DRAFT is approved by a person in Twenty and becomes the QUEUED Touch that `outreach-form` or a later send workflow
consumes.

## Decisions

- **Same app.** `app.ts` registers `outreachWrite`; `agents` add `outreach-writer` and `outreach-reviewer`;
  `schedules` add `writeIntake`.
- **Existing Touch model.** Reuses the Touch, ContactChannel, Company and Person reads added for `outreach-form`.
  No local `data/workspaces` evidence: the writer's evidence names come from the DONE research rows' `evidenceFiles`.
- **One message at a time.** `writeIntake` has `maxActive: 1`, `groupLimit: 1`, group `write`.
- **Two agents, no tools or environment.** The writer and reviewer get the task data and the prompts only.
- **Rounds.** `WRITE_MAX_ROUNDS = 3`; deterministic checks run before the reviewer, as in the old workflow.
- **Failures.** A writer/reviewer failure writes a CANCELLED Touch for this attempt; `WRITE_ATTEMPTS = 2`, so the
  next poll offers attempt 1, and a second failure stops there. A passed draft becomes DRAFT; an exhausted one becomes
  BLOCKED with the open issues for a person.
- **Due messages.** `dueMessages` is ported from the old source: forms first, then emails, one at a time, with the same
  form/email gaps and the reply/opt-out gates. A company with a DRAFT, QUEUED or BLOCKED Touch is not offered again.
- **Top-level execution.** A write is its own execution; its start tags include `company` and `lead`, so the sidebar
  card uses the lead name.
- **Form creation.** A form write creates the form Touch; a person approves it; `outreach-form` then submits it.

## Files

```
apps/crm/outreach/rules.ts         canWrite, channels, dueMessages
apps/crm/outreach/write-data.ts    readWrite, writeTouch, listOpenWrites
apps/crm/outreach/write.ts         the writer/reviewer loop
apps/crm/outreach/write-schedule.ts the outreach-write schedule
apps/crm/prompts/outreach-write-{common,writer,reviewer}.md
apps/crm/schemas.ts                Draft, Review, WriteInput
apps/crm/agents.ts                 outreach-writer, outreach-reviewer
apps/crm/twenty/{types,load}.ts    Touch fields, Company/Person outreach fields
apps/crm/config.ts                 prompts, rounds, attempts
apps/crm/app.ts                    workflow, agents, schedule
```

## Verification

- `pnpm check` clean.
- `apps/crm/app.ts` imports: workflows `crm-lead`, `crm-research`, `outreach-form`, `outreach-write`; agents include
  the writer, reviewer and form filler; schedules `crm-lead`, `outreach-form`, `outreach-write`.
- `listOpenWrites` queried against the live CRM: no active outreach companies yet, so nothing is due.
- `FORM_REPLY_TO` must be set in `apps/crm/.env` before an approved form can be submitted; without it the form
  schedule offers nothing.

## Out

`send`, sending email/social messages, the approval UI/flow in Twenty, creating research rows or signals, putting
outreach executions under the lead execution, and tests.
