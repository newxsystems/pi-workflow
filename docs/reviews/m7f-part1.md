# M7f Part 1 report

## Items

1. **Remove `twenty_get_lead`**: done. Dropped `twentyGetLead` from all 6 research agents in `apps/crm/agents.ts` and removed `twentyGetLead`, `Empty`, and the unused `loadLead` import from `apps/crm/twenty/tools.ts`.
2. **Trim task input**: done. `promptFor(type, lead, measured)` in `apps/crm/workflow.ts` builds a compact `JSON.stringify` payload per research type (`company` 7 fields, `channels` 5 fields, `people` 5 fields including `id`, `research` `aspect`/`status`/`summary` plus PROFILE `resultMd` only for `BUSINESS_FIT` and `CHANNEL_HUNT`, `signals` with `evidence` trimmed to 300 chars ending in `…`, `measured` for `TECHNICAL` only, no `plan`, `today` and `evidenceDir`). `loadLead` and `read-lead` are unchanged.
3. **Summary**: done. `apps/crm/schemas.ts` updates `Findings.summary` description to `"One sentence for a list view, under 200 characters; never more than 500."` (`maxLength: 500` kept); `common.md` Finish section matches.
4. **Shorter reports**: done. `common.md` Finish section sets `resultMd` guidance to ~3,000 chars max, no command log and no copied signal evidence (`maxLength: 20_000` kept; `profile.md` report checklist unchanged).
5. **Exact `playwright-cli` commands**: done. `common.md` "How to browse" lists the 7 exact `timeout 120 playwright-cli` commands and forbids `--help`; `profile.md` search check carries the full phone `open` command.
6. **Screenshots**: done. `common.md` "Screenshots and the shell" enforces viewport-only (no `--full-page` or scroll strips), per-type caps (`TECHNICAL` 0/1, `BUSINESS_FIT` 2, `CONTENT` 3, `CHANNEL_HUNT` 2, `PROFILE` search+2, `DESIGN_REVIEW` phone+desktop+4), and multi-image reads in one step.
7. **Batch**: done. `common.md` "Screenshots and the shell" instructs parallel independent calls (`read`, `twenty_add_signal`, `twenty_upload_evidence`) and batched bash fetches/checks.
8. **CHANNEL_HUNT target**: done. `channel-hunt.md` adds a "Target" section requiring one `CONTACT_FORM` and one email for this location, stopping as soon as both are recorded, recording socials on the way without ending the hunt, and finishing with what was found after searching all listed places. Signal definitions unchanged.

## Prompt sections changed

- `apps/crm/prompts/common.md`: "Screenshots and the shell", "How to browse", "Finish".
- `apps/crm/prompts/profile.md`: intro (removed `plan`), "The search check".
- `apps/crm/prompts/business-fit.md`: intro (removed `plan`).
- `apps/crm/prompts/channel-hunt.md`: new "Target" section.
- Outreach prompts/code and all research rules, signal codes, and CRM writes: untouched.

## Checks

- Type-check (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p ui/tsconfig.json`): pass.
- Scripted offline examples in `examples/`: verified (see final check run).
