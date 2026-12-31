# MV1: settings

Asked for by the owner on 2027-01-01. No tests, no new dependency, no commit. Report: `docs/reviews/mv1-coder.md`.

## Problem

Limits, models and thinking levels are constants or environment variables, so a change needs an edit or a deploy. They
should live in the database and change while the host runs.

## Rules

1. **Declared in code.** `defineSetting({ name, description, schema, default })`, listed in the app's `settings`. The database holds
   only changed values, each with when and who. The code says which settings exist and what fits them (D16 stays: no agent,
   workflow or trigger is stored).
2. **In place of a value** the core takes a setting for: an agent's `model`, `thinking` and `maxTurns`; the host's `defaultModel` and
   `limits.agents`; a schedule's `everyMs`, `maxActive` and `groupLimit`. A model setting is the text `provider/model`.
3. **In app code** `setting.get()` gives the value in force. Before the host is open it throws, so a module cannot freeze a default by accident.
   Workflow code reads it inside `ctx.step`, or a replay could see another value (I4).
4. **When a change counts:** agents at their next step; a step at work keeps what it started with. Agent slots within a second; a lower
   limit ends nobody. A schedule's limits at its next tick, its interval after that tick.
5. **Refused** are values that do not fit the schema, or a place the setting is used in: an unknown model, no slots, an interval below a second.
   A bad default, a setting used but not listed, and two with one name stop the host from opening.
6. **A stored value that no longer fits** after a code change is reported and kept, and the default counts until it is changed or reset.
7. **No secrets**: settings are readable by everybody with the API token (I17).
8. **Changing:** `host.settings`, `/settings` over HTTP, `pi-workflows settings`: list, set, reset, undo, lock, unlock, changes, measure.
9. **History:** each change keeps when, who, why, from and to; the last 100 per setting. The last change can be undone; an undo cannot.

Added the same day, because a manager agent is to change settings itself:

10. **Agents change nothing by default.** A setting that lets them has `agents: { schema, waitMs }` in code: the values they may set, and how
    long they wait after any change. The tool list (D14) says which agent has the tools; this says what the tools can do.
11. **An agent's change** needs a reason and the value it decided from; if that is not in force any more, it is refused. A call repeated after
    a crash changes nothing twice. It may take back at once, without wait or bounds, the last change if an agent made it, never a person's.
12. **A person** is held by none of 10 and 11, and can lock a setting against agents. Whoever holds the API token counts as a person.
13. **Measuring:** `summary` also gives the average time to completion, and per agent, model and thinking level the sessions, step results, tokens,
    cost and step time. `measure` compares the work begun before and after a change over equal time, cut at the neighbouring changes, and
    names other settings changed meanwhile. It gives figures and no verdict.
14. **Tools:** `list_settings`, `change_setting`, `undo_setting`, `measure_setting`, `measure_work`.

## Not in this step

A settings page in the web UI (it is read-only by plan), an automatic undo, approval before a change (an agent can `ask`), the CRM app.
