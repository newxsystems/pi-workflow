# M7e code: research-quality fixes (Builder C)

No tests, no commit, no Docker run, no model call. Prompt files are Builder P's and untouched.

## Part 1 (C1–C10)

- **C1 done** — `apps/crm/twenty/tools.ts` `twenty_add_signal`: a rejected code returns `rejected:true`; one this run
  retracted is restored; otherwise the evidence gets `\n\n— also (<TYPE>): ...` inside the 2 000-character field with
  `appended:true`/`trimmed:true`, `full:true` when no room, and a replay never appends the same text twice.
- **C2 done** — new `twenty_retract_signal`, offered by all six research agents; the run proof is the durable
  `crm.signal-run` document in `apps/crm/twenty/signal-run.ts`, keyed by run id.
- **C3 done** — `apps/crm/twenty/write.ts` `writeResearch`: stop-all exits make the row `BLOCKER`,
  `NOT_OUR_BUSINESS` sets segment `F`, one engine note; a replay updates the row once.
- **C4 done** — `jobTitle` required, whitespace refused, at most 2 people per company after the identical check.
- **C5 done** — `HORIZONTAL_SCROLL` moved to DESIGN_REVIEW; `NO_WRITTEN_CHANNEL` is checked after `waitsFor` with a
  usable EMAIL, CONTACT_FORM or social channel.
- **C6 `schemas.ts` done; the JSON-string refusal is not done** — it needs an engine change in
  `src/engine/answer.ts` (`parseAnswerValue`/`finishValue`/`prepareFinishArguments`); C6 asks for the finding.
- **C7 done** — the PROFILE row in `Lead.research` carries `resultMd` cut to 6 000 characters.
- **C8 done** — `src/host/local-environment.ts` `createEnvironmentTools`: bash gets 120 s by default and a 600 s cap.
- **C9 done** — `apps/crm/image/playwright-cli.mobile.config.json` is copied to
  `/opt/crm/playwright-cli.mobile.config.json`; command:
  `playwright-cli open <url> --config=/opt/crm/playwright-cli.mobile.config.json`.
- **C10 done** — `apps/crm/twenty/measure.ts` counts only loaded subresources, not `<a href>`.

## Part 3 (D1, D2, D4)

- **D1 done** — `PERMANENTLY_CLOSED` is a PROFILE signal with `needsReview:false` and the first stop-all code, so the
  planner leaves every other type `SKIPPED` and C3 stores the PROFILE row as `BLOCKER`. The external CRM's
  `ResearchSignal.code` select needs the new option (owner adds it); no CRM repo was edited.
- **D2 done** — `twenty_set_company` requires `^[A-Z][A-Za-z .'-]+, [A-Z]{2}$` for metro; long CBSA titles are
  refused.
- **D4 done** — `SEGMENTS` is `E, A, B, C, D, F`. D3 is prompt-only (Builder P).

## Fix round 1

- **F2 done** — one `enforceExits` in `write.ts`, used by `writeResearch`, `writeSkip` and `writeFailed`: a confirmed
  stop-all code of the row's type sets `verdict: BLOCKER`, `NOT_OUR_BUSINESS` sets segment `F`, and the note is added
  once. The FAILED row and the next round's SKIPPED row now carry the enforcement.
- **F3 done** — `twenty_add_signal`: a replay of this run's create/append answers
  `{created:false, appended:false, id, reason:"Already recorded by this run."}` when the evidence equals or contains
  the new text; the equality case also records the id a crash between `create` and `rememberSignal` lost.
- **F4 done** — the engine note is added whenever an exit is recorded, even when nothing changed:
  `Engine note: verdict BLOCKER because <CODE> was recorded.`; a changed segment adds `/ segment set to F`.
- **F6 done** — `boundedBashArguments` parses a numeric string (`Number`, finite) and clamps it to 600 s; a
  non-numeric value passes through for the schema.
- **F7 done** — `twenty_retract_signal` cuts the old evidence to fit the retraction note, so the note is never dropped.
- **F9 done** — `write.ts` prefers the run's `signal-run` record (a bounded process index over the durable document);
  the unlinked-signal fallback is used only when that record is empty, also after a restart.
- **F10 report** — this file is under 100 lines and ends with the required line.

## Checks

- `pnpm check`: exit 0.
- Examples 01–06, 08, 09, 12 exit 0 after the fixes; 07 self-skips; 10 (paid model) and 11 (Docker) not run.
- No tests, no commit, no Docker, no model call, no prompt files edited.

## Risks

- F9's process index is filled by the tools; after a restart it is empty and the allowed unlinked fallback applies,
  which can attribute an earlier attempt's confirmed exit to the current row.
- F3 treats equal evidence text as this run's creation, as instructed; another run's identical text would then be
  retractable by this run.
- C6: until the engine refuses a string `value`, a model can still get one accepted; the summary cap is in the schema.
- D2: existing metros stored as long CBSA titles are refused on the next BUSINESS_FIT write and need the short form.
- C8: the bash tool's own schema still says "no default timeout"; the host enforces 120/600 and the prompt states it.

M7E FIX 1 CODE COMPLETE
