# M7 coder report: `crm-research` port

Implemented under `apps/crm/`. No tests, no real model call, no new dependency, no commit.

## What is there

- `config.ts`: loads the repository `.env`, then reads `RESEARCH_MODEL`, `RESEARCH_IMAGE` (default
  `pi-workflows-research:1`), the six prompts, stages, attempts, offered, agents, port, and the one `TwentyClient`.
- `rules.ts`: the research rules and `researchPlan`, ported from the CRM repo's rules. The rules JSON is not read at
  run time; all 43 signals and the waits/skip/run-only rules are code.
- `twenty/`: the GraphQL client, record types and queries, the eligible-company planner, PageSpeed/platform
  measurement, evidence copy/upload, the three writes, and the five tools.
- `agents.ts`: six separate definitions, one per type, each with its own instructions, model, thinking and tool
  list. PROFILE gets all five; BUSINESS_FIT gets read/signal/set-company; TECHNICAL, CONTENT and DESIGN_REVIEW get
  read/signal; CHANNEL_HUNT gets read/channel/person/signal.
- `workflow.ts`: `read-lead` → plan re-check → `write-skip` or `measure` → agent → `write-research`; every
  `StepFailed` → `save-failed` → rethrow.
- `intake.ts`: `crm-intake`, 5 minutes, always intakes, at most 3 starts, key
  `<companyId>:<TYPE>:<kind>:<attempt>`.
- `app.ts`: database `data/crm.sqlite`, the Docker environment, six agents, the schedule, the six-prompt app UI,
  port 8792, 3 agents.
- `image/`: a research image with curl, Python 3, Playwright CLI and Chromium, and a wrapper that keeps the CLI
  config off the read-only root.
- `tsconfig.json` now includes `apps`; `src/cli.ts` reads the repository `.env` so client commands need no exports.
- `docs/tasks/m7-crm-research.md`; `docs/guides/schedule-capacity-gap.md` (context for M6c); the guide links to it.

## Decisions and deviations

- **Rules in code** (owner): `rules.ts` is the single copy used at run time. Signal names and meanings in the
  prompts still match it.
- **Six agents**, no factory. Each can change model, thinking, instructions and tools alone.
- **One schedule.** M6c is not implemented, so there is no per-type `maxActive` and no separate `crm-skip`
  schedule. The start key and `MAX_OFFERED` are the only limits. After M6c, split intake into `crm-research` and
  `crm-skip` as its closing note says.
- **No intake switch** (owner): `CRM_INTAKE` is gone and `poll` always returns work. There is no pause route in the
  framework; stopping intake on the fly needs a webhook/file switch read by `poll`, or a new framework feature.
- `foundBy` says `pi-workflows/crm-research@1`; the run-token check is unchanged.
- `save-failed` retries 5 times with 5 s backoff (the guide's example), not the old day-long loop. If it fails, the
  item needs `pi-workflows retry`.
- `SLOW_MOBILE` uses the old bounded per-run score map. A host restart empties it until the measure step runs
  again, as before.
- The old per-type runtime could change image and resources. Here the six agents change model/prompt/tools; the
  image is one `RESEARCH_IMAGE` for all, and cpus/memory are global to the Docker environment.
- The common prompt now says only the offered tools exist, because the six agents no longer all get all five.
- `writeResearch` trusts the agent schema for `findings` (the old source validated again); evidence names are
  checked against files that really exist, as before.
- Docker writes are `replay: "safe"` and `executionMode: "sequential"`; every write dedupes.

## Checks

- `pnpm check` clean (both projects).
- Examples 01–11 run: 01, 02, 03, 04, 05, 06, 08, 09, 10 and 11 exit 0 with their expected output; 07 reports the
  skip because `PI_WORKFLOWS_REAL` is not 1. Example 11 created and removed its Docker workspace.
- The app was imported with dummy values and `RESEARCH_IMAGE=node:24`: one workflow, six agents, one schedule, UI
  present. No database was opened.
- `.env` is loaded by `apps/crm/config.ts`; it is in `.gitignore`. It holds the two Twenty variables, the optional
  `PSI_API_KEY`, and `PI_WORKFLOWS_TOKEN`. No other export is needed for `serve`.

## Not verified

- No live Twenty request: GraphQL shapes, the metadata upload flow, and PSI are unverified against the running
  CRM. The old project had not run them live either.
- No live Playwright run in the read-only container (16 MB `/home/pi`, 64 MB `/tmp`). The image installs the
  browser and the wrapper copies its config to `/tmp`.
- No paid model call. The first live run is the owner's.

## Open

- M6c (schedule limits) comes before M7 in `docs/plan.md`; M7 is implemented without it and its task file now says
  how to split the schedule afterwards.
- `docs/plan.md` still says M7 is not started, and `README.md` has no CRM section yet; both are for acceptance.
- No pause: after start, every tick intakes. A pause endpoint is not built (see the webhook/file workaround in
  `docs/guides/schedule-capacity-gap.md` or a future schedule feature).
