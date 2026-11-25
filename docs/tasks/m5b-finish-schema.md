# M5b: the answer schema belongs to the `finish` tool

Read `AGENTS.md`, `docs/plan.md`, this file, then `src/engine/{answer,agent-step,agents,state,runs}.ts`, `src/host/host.ts`
and `ui/` where it displays `finish`. One task, one session. Report: `docs/reviews/m5b-coder.md` (at most 80 lines).

No tests of any kind. No real model call. No new dependency. No commit. Never read `auth.json`.

## Problem

`finish` is declared as `{ value: unknown }` for every step, and `promptWithSchema` appends the step's JSON Schema and two
instructions to the owner's prompt. The model should get the schema where tool schemas are given, and the prompt should be
exactly what the workflow wrote.

## Durable 1.6.0 facts

- A conversation selects extensions by name and tools by name. The same tool name may be in several extensions.
- `registry.install()` works at any time and replaces an extension with the same name. A selected name that is not
  registered is skipped **silently**: the model then has no such tool.
- Only a changed declaration is removed and added again in a conversation; an equal one costs nothing.
- `validateToolArguments` checks and coerces arguments before `execute`. A failure is written by the Harness as an error
  result with the diagnostic code `invalid_arguments`; `execute` is not called. `prepareArguments` runs before it.
  `afterTool` and `afterTools` hooks see these results (`dist/harness/types.d.ts`).
- `harness.resume()` starts the scheduler; nothing of a conversation runs before it.

## Work items

1. **One `finish` per schema.** `finish` with parameters `{ value: <the step's schema> }` in an extension whose name is
   derived from a hash of the canonical schema, so that equal schemas share one extension. `give_up` keeps its fixed one.
   The commit that configures the step selects that extension; the registration happens before that commit. A step still
   gets exactly the tools of I16. A schema with `$defs`/`$ref` must mean inside `value` what it means alone.
2. **Restart.** The schemas of open steps are durable and can be found at open without reading all sessions (for example one
   small document keyed by the agent task, written in the configuring commit and removed in every commit that ends the
   step: finished, failed, given up, timed out, cancelled, faulted). `openHost` registers all of them before
   `harness.resume()`. A killed process at any point never leaves a model running without `finish`. An entry left by a step
   that ended without its own code running is removed at the next open.
3. **Memory.** An extension no open step uses is uninstalled, so schemas made at run time do not pile up. It must not be
   uninstalled while another step with the same schema is open. Two hosts in one process never mix.
4. **Answers.** Everything of M3 item 2 holds: a string that is JSON text of a valid value is accepted (`prepareArguments`);
   the validation inside the tool stays and decides; a value is stored as the model sent it, not as coerced by the argument
   check, unless it was coerced before too; a refused value tells the model what is wrong.
   I8: a call the Harness refuses as `invalid_arguments` is a refused answer. It counts once per call, together with the
   others, durable across restarts, and the step fails at the same limit as now, without using up `maxTurns` first. How it
   is counted is your choice; say it in the report.
5. **Prompt.** The first prompt is exactly the owner's text. The tool descriptions say what to do: `finish` ends the step
   with the answer and must be called, `give_up` is for a step that cannot be done. The follow-up after a bad end names the
   problem and says to call `finish` or `give_up`, without the schema.
6. **UI and docs.** The display of `finish` and of a refused call still works. `docs/plan.md` and `README.md` where they
   describe the old way. Examples 01 to 09 keep working. Remove what is no longer used.

A step that is open while the process is updated from the old version needs no special handling; say what happens to it.

## Out

Any other change of tools, sessions or the UI; M6.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06 and 08 run; `serve examples/09-ui.ts` works.
2. I1 to I17 hold. The report names what happens when the process dies between any two commits of a step, and when two
   sessions with the same and with different schemas run, end and restart.
3. A scripted conversation in the report's commands shows: the prompt as written, the declared `finish` with the schema, one
   refused and corrected call, the limit reached by refused calls only.
4. No `any`, no TODO, no tests. `data/` holds no file of yours at the end; the files of the owner stay (see the prompt).
