# M7: port `crm-research` to pi-workflows

Read `AGENTS.md`, `docs/plan.md`, `docs/guides/schedule-intake.md`, `docs/tasks/m6c-schedule-limits.md` and this
file. The source is the old Twenty project at `/Users/ammi1378/Documents/Personal/temporal-test`, read-only. One
task, one session. No tests. Report: `docs/reviews/m7-coder.md`.

## Goal

Bring the Twenty CRM research loop to this framework as `apps/crm/`: a schedule finds one work item per (company,
research type), one run researches one item with one agent, and the result, skip or failure is written back to
Twenty. No coordinator, no Temporal, no gateway process.

## Decisions (owner, 2026-11-26)

| # | Decision |
|---|---|
| P1 | Full behaviour: plan, skip, measure, six research types, five CRM tools, evidence screenshots, FAILED rows. Outreach, sending and forms are out. |
| P2 | Six separate agent definitions, one per research type, so each can have its own prompt, tools, model and thinking. No factory. |
| P3 | The research rules are applied in code. The CRM repo's rules JSON is not read at run time. |
| P4 | The start key is `<companyId>:<TYPE>:<kind>:<attempt>`, `kind` is `run` or `skip`, `attempt` is the FAILED row count. |
| P5 | The per-schedule/per-type active-run cap is M6c (`docs/tasks/m6c-schedule-limits.md`), not part of this task. |
| P6 | App code lives in `apps/crm/`, not `src/`; no new npm dependency. |

## Files

```
apps/crm/
  app.ts                 defineApp: database, workflows, agents, docker environment, schedule, UI
  intake.ts              the crm-intake schedule
  workflow.ts            crm-research@1
  agents.ts              six agent definitions
  config.ts              env reads, model, image, prompt loading, constants
  rules.ts               the planner and the research rules, ported
  schemas.ts             the workflow input and the findings schema
  prompts/               common.md and six type prompts
  twenty/
    client.ts            Twenty GraphQL/metadata client, one rate-limited queue
    json.ts              JSON value helpers
    types.ts             company, row, signal, channel, person, lead, work item
    load.ts              queries and one lead
    work-items.ts        eligible companies, plan, ordered work items
    measure.ts           PageSpeed, platform detection, home facts
    upload.ts            evidence upload
    write.ts             writeSkip, writeResearch, writeFailed, evidence names
    evidence.ts          copy evidence out of the agent's workspace
    tools.ts             the five twenty_* host tools
  image/
    Dockerfile           node, curl, python3, Playwright CLI, Chromium
    playwright-cli       wrapper that keeps the CLI config off the read-only root
    playwright-cli.config.json
docs/tasks/m7-crm-research.md
```

Also: `tsconfig.json` includes `apps`; `README.md` gets one section when accepted.

## Behaviour

- `listOpenWork` reads eligible companies (`stage` in the four configured stages, not `doNotContact`, not
  `researchComplete`), their rows, signals and channels, and runs the planner. `RUN` and `SKIP` items below
  `maxAttempts` are returned, oldest first and round-robin by type.
- `poll` returns at most `MAX_OFFERED` (3) starts. Start keys make repeated ticks safe.
- Per-type active-run limits are M6c (`docs/tasks/m6c-schedule-limits.md`), not this task. Once M6c is accepted, split this
  single schedule into `crm-research` and `crm-skip` as that task's closing note says.
- A `skip` run writes a SKIPPED row after re-checking the plan; no agent.
- A `run` re-reads the lead, measures a TECHNICAL site in code, asks the type's agent for `findings`, then writes
  a DONE row, links signals and uploads evidence. Every write is idempotent.
- A failure writes one FAILED row for that run id, retried a few times. The next tick sees the higher attempt
  count and starts the next attempt.
- The five tools are scoped by the session's `company` and `type` tags; `SLOW_MOBILE` needs the score this run
  measured.

## Verification

- `pnpm check` clean.
- Read every new file once more; trace a crash between each step and its CRM write.
- The owner runs it live: build the image with `docker build -t pi-workflows-research:1 apps/crm/image`, put the
  Twenty variables and `PI_WORKFLOWS_TOKEN` in `apps/crm/.env`, and run
  `node src/cli.ts serve apps/crm/app.ts`. The first tick intakes at once; the research
  schedule is capped by `maxActive` 3 and its group limits, the skip schedule by 10. Start with one company in the
  CRM. The first live run checks the Twenty GraphQL/upload flow and Playwright in the read-only container.
