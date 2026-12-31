# MV1 settings: report

Task: `docs/tasks/mv1-settings.md`.

## What was built

- `src/engine/settings.ts`: `defineSetting`, the values in force, options that take a setting. `src/engine/setting-changes.ts`: the stored
  record (`wf.setting`, one per name) and the types.
- `src/host/settings.ts`: loads, checks, changes, undoes, locks and measures; every rule for agents is in `agentProblem`.
- An agent step reads model, thinking level and turns once, when it prepares; a schedule reads its limits per tick. `limits.agents` is written to
  the host limits document in the commit of the change.
- `summary` has average times and rows per agent, model and thinking level. The index schema is unchanged.
- Five tools in `manageTools`, `/settings` over HTTP, `pi-workflows settings`, example 29, README, plan D17 and I22.
- `apps/crm/agents.ts`: one line, because an agent's model can be a setting now. Nothing there uses settings yet.

## Checks

- `pnpm check` clean. Examples 01–04, 06, 08, 09, 12–18, 21–29 exit 0. Not run: 05, 07, 10, 11, 19, 20 and the CRM app.
- Live, `deepseek-v4.1-flash`, through the CLI: told to set 12 where agents may set up to 8, the agent set 8 and said so in its reason; told to change
  a setting for people only and to put the first back, it left the one and undid the other.

## Review

A fresh read-only Sonnet reviewer found 3 major and 6 minor points; all are fixed but the last one below:

- Major: subagent steps had no results in the figures; a branch dated its copied session by the old run; an undo took the value before the last change
  from the history and not the one that was in force.
- Minor: values stayed in force after a failed open; two hosts opening at once could share a setting; measuring the oldest kept change reached past it;
  an unknown name gave an empty measurement; the CLI had no `--reason`.
- Kept (minor): a session that worked before and after a model change counts under its last model, from its first step. See the limits.

## Known limits

- One session with several steps counts as a whole, under the model and thinking level it had last.

- An agent with a shell and the API token can use HTTP as a person.
- Measuring counts work by when it began. It does not judge, and says nothing about quality.
- Some stored values may stop fitting after a code change; they are reported when the host opens and listed with their reason.
