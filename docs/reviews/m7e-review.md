Warning: No project session found with id 'm7e-review'; creating a new session with that id.
## Findings

**1. `apps/crm/prompts/design-review.md:12` — the phone command still holds a placeholder, not the path the image ships.**
Sequence: `timeout 120 playwright-cli open <the site> --config=<phone config path>`. The image copies the file to `/opt/crm/playwright-cli.mobile.config.json` (`apps/crm/image/Dockerfile:16`) and the exact command is only in `docs/reviews/m7e-coder.md:45`; the prompt never names it and nothing else tells the agent where it is. The model either passes `--config=<phone` literally (the shell takes `<phone` / `path>` as redirections and creates files named `phone`/`path` in `/workspace`), or retries without `--config` — the default config is the desktop one, so it falls back to `resize 390 844`, which `common.md:98` and this file forbid. The resulting desktop-layout PNG is then attached as phone evidence for `PHONE_LAYOUT_BROKEN` / `TEXT_TOO_SMALL` / `HORIZONTAL_SCROLL`, all `needsReview:false`, so no person ever checks it. **major**

**2. `apps/crm/twenty/write.ts:58-75` — the exit enforcement never runs when the agent's step fails after recording the exit.**
Sequence: (a) the BUSINESS_FIT agent calls `twenty_add_signal {code:"NOT_OUR_BUSINESS"}`, so a CONFIRMED, unlinked signal exists; (b) the agent step then fails (2 h deadline in `apps/crm/workflow.ts:46`, model error, restart limit) and `writeFailed` stores a FAILED row; (c) the next round re-plans — `apps/crm/rules.ts:147` returns `SKIP` for BUSINESS_FIT ("stopped: NOT_OUR_BUSINESS confirmed") — and `apps/crm/workflow.ts:28-31` runs `writeSkip`, which stores a SKIPPED row. `writeResearch` is never called, so the stored row has no `verdict: BLOCKER`, the company's segment is not set to `F`, and no `Engine note:` line exists — decision 2/C3 is bypassed by exactly the retry path this engine has. Same for `PERMANENTLY_CLOSED` on the PROFILE row. **major**

**3. `apps/crm/twenty/tools.ts:196-230` — a replay of a create appends the same finding to the signal it created.**
Sequence: `twenty_add_signal {code:"NO_STOCK_ONLINE", evidence:"X"}` creates the signal and `rememberSignal(created:id)` commits (`:266`); the process dies before the tool result is committed, so Durable reruns `execute()` with the same args (`replay: "safe"`). `first` is now found, `record.created[id]` is never consulted (`:199-200` checks only `retracted`), status is not REJECTED, and the guard at `:223` cannot match because the creation stored `"X"`, not `"\n\n— also (BUSINESS_FIT): X"`. The update at `:244` writes that sentence onto the signal and the reply says `appended:true`, so the evidence now carries the same fact twice. A crash between `TWENTY.create` and the record commit takes the same path. **major**

**4. `apps/crm/twenty/write.ts:68-76` — the promised "Engine note" is missing in the compliant case.**
Sequence: BUSINESS_FIT records `NOT_OUR_BUSINESS`, sets segment `F` itself through `twenty_set_company` (as `business-fit.md:49-51` tells it to), and finishes with `verdict:"BLOCKER"`. Then `changed` stays empty (verdict already BLOCKER, segment already F), `engineNote` is `""`, and neither the row creation nor the replay branch adds a note, so the report has none. `business-fit.md:54` and decision 2 both say the engine adds one line. **minor**

**5. `apps/crm/prompts/common.md:114` — the prompt states a refusal the engine does not perform.**
Sequence: an agent sends `finish` with `value` as a JSON string. `common.md:114` says "a JSON string is refused", but `src/engine/answer.ts:122-133` (`parseAnswerValue`, used by `finishValue` at `:135` and `prepareFinishArguments` at `:227`) parses it and accepts it when it matches the schema. C6's "must be refused every time with 'value must be a JSON object, not a string'" is therefore absent; the only trace is the coder's report. **minor**

**6. `src/host/local-environment.ts:22-26` — the 600 s ceiling is bypassed by a string timeout, in every app.**
Sequence: a model emits `bash {"command":"…","timeout":"900"}`. `boundedBashArguments` clamps only `typeof timeout === "number"`, passes `"900"` through, and the Harness then coerces and validates **after** `prepareArguments` (`node_modules/@earendil-works/pi-durable/dist/harness/tool.js:68-69`, pi-schema coercion `"10"`→`10`), so the command runs for 900 s — the opposite of "any bash timeout above 600 s is cut to 600 s". Because the tool registration is shared, this applies to every app, not only the CRM. **minor**

**7. `apps/crm/twenty/tools.ts:294-296` — the retraction reason can be dropped entirely.**
Sequence: a signal's evidence already holds 2 000 characters; `kept = note.slice(0, Math.max(0, 2 000 - evidence.length))` is `""`, so the signal is stored `REJECTED` with no "Retracted by the research agent:" line. If the crash then falls between the update and `rememberSignal`, the replay's already-rejected branch (`:291-293`) looks for that line, does not find it, and never records `retracted`, so the agent can neither see the retraction nor restore the signal. **minor**

**8. `apps/crm/prompts/design-review.md:66,70` — two of the five required definitions have no "not this" line.**
`TEXT_TOO_SMALL` and `DATED_DESIGN` state the positive condition only; decision 3 asks for "not this" lines for `PHONE_LAYOUT_BROKEN`, `BANNER_CUT_OFF`, `TEXT_TOO_SMALL`, `NO_CLEAR_CTA` and `DATED_DESIGN`, and the other three have one. **minor**

**9. `apps/crm/twenty/write.ts:64` — an exit from an earlier attempt is counted as this run's.**
Sequence: attempt 1 of BUSINESS_FIT records `NOT_OUR_BUSINESS` and fails before `writeResearch`; the lead run is retried with a new run id. The signal's `researchStepId` is still `null`, so attempt 2's `writeResearch` treats it as its own exit and writes "because NOT_OUR_BUSINESS was recorded" — no run proof is used here, although the run-scoped record in `apps/crm/twenty/signal-run.ts` exists for that purpose. **minor**

**10. `docs/reviews/m7e-coder.md` (96 lines) and `docs/reviews/m7e-prompts.md` (85 lines) — the report format requirement is broken.**
Part 1 allows "at most 80 lines" and requires the last line to be exactly `M7E CODE COMPLETE`; Part 2 allows 60 lines and `M7E PROMPTS COMPLETE`. The appended Part 3 sections push both over the limit and make the last lines `M7E PART 3 CODE COMPLETE` / `M7E PART 3 PROMPTS COMPLETE`. **minor**

**11. `newx-bus/crm/06-ai-workflow-per-lead.md:236` — the CRM guide names the old engine's phone config.**
Sequence: the diff adds "`playwright-cli` with `/opt/temporal/.playwright/mobile.config.json`". This image ships the phone config only at `/opt/crm/playwright-cli.mobile.config.json` (`apps/crm/image/Dockerfile:16`), so a reader of the CRM guide looks for a path that does not exist in this engine. The rest of that diff matches this repo's `rules.ts` (44 codes, same `researchType` per code, same stop-all list, segment `C`). **minor**

REVIEW COMPLETE
DONE
