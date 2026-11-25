# M5b coder report
## What changed
- `src/engine/answer.ts`: `finishTool(schema, hash)` declares `finish({ value: <step schema> })`. A schema without a root
  `$id` gets one on pi-schema's default base directory, so `$defs` and local or relative `$ref`s keep their meaning inside
  `value`. `prepareArguments` parses JSON text in a string; `execute` reads the value the model sent from the assistant
  entry named by the tool task's own input, validates that raw value, and stores it, so the argument checker's coercion is
  never stored. `give_up` is unchanged in the fixed `wf.answers` extension, which also has the hook below.
- `src/engine/finish-tools.ts`: `FinishExtensions` installs `wf.finish.<32 hex of the canonical schema>` once per equal
  schema, with one finish tool object, and keeps a set of open task IDs per schema. `adopt` returns the extension and tool
  before the configuring commit; `release` uninstalls only when the last open step using that schema ends. The registry is
  per host.
- `src/engine/open-steps.ts`: session-scoped `OpenSteps` map, keyed by the agent task ID; the configuring commit writes
  `{ schema }` and every terminal commit deletes its key.
- `src/engine/agent-step.ts`: the first prompt is exactly `task.input.prompt`; the follow-up names the problem and says to
  call `finish` or `give_up`, with no schema. `adopt` happens before the configuring commit, `rememberOpenStep` in that
  commit, `forgetOpenStep` in `terminalCompleted`, `terminalFailed` and `abort`, and the extension is released after the
  terminal commit. The host is resolved before that commit, because the task runtime may refuse reads after it.
- `src/engine/agents.ts` carries the per-host `FinishExtensions`; `src/host/host.ts` registers `wf.invalid-finish` and,
  before `harness.resume()`, reads `OpenSteps`, adopts every live schema and deletes entries whose task is missing,
  terminal, completing or not an agent step.
- `ui/activity/Detail.tsx`: a refused `finish` still shows its attempted answer and now also shows the refusal output.
- `docs/plan.md`: I8 includes `invalid_arguments`; the M3 bullet and source layout describe the declaration and the two new
  engine files. `README.md` had no finish description that needed changing.

## Refused calls (I8)
A Harness `invalid_arguments` result for a finish call is counted after that tool round by `RefusedFinishHook`
(`afterTools`), which asks the `wf.invalid-finish` task for the call IDs and problem text. The task stores each call ID in
`AnswerDoc.refusedCalls`, increments the same `failures` counter as an in-tool refusal or a run without `finish`, sets
`lastProblem`, and signals the step at `MAX_FAILURES` (3). It returns `{ terminate: true }`, so the run ends without
spending the remaining `maxTurns`. A replay skips already-counted call IDs. In-tool refusals use `refuseAnswerInTx` with
the same call-ID map.

## Crash windows of one agent step
- Before the configuring commit: no prompt, no answer document and no open-step entry; no model runs.
- In that commit: session configuration, the finish extension name, the answer document, the `OpenSteps` entry and the
  prompt are one commit; a crash leaves either all or none.
- While the model or its tools run: the entry is durable. The next open installs the extension before `harness.resume()`,
  so the same conversation has `finish` again.
- After `finish` stored the answer but before the step read it: the restart installs finish, the read completes, and the
  terminal commit removes the entry.
- In a terminal commit: the outcome and entry removal are one commit; a restart sees the step open or ended, never half.
  After it, only the dead process still held the in-memory extension.
- A step that faults or is orphaned without running its own code leaves its entry; the next open deletes it as stale.
  Until then the surviving process still has its extension installed.

## Same and different schemas, ending and restart
Equal canonical schemas share one extension and its user set: `same-a` finishing early while `same-b` was still open left
the extension installed for `same-b`. A different schema gets another extension; `diff-a` and `diff-b` both finished. On a
restart the `OpenSteps` entries adopt one extension per schema and one user per task, so releasing one leaves the other.
Two hosts in one process have separate registries and separate `FinishExtensions`.

## A step open from the old version
It selected `wf.answers`, which still exists as the fixed `give_up` extension, but it has no `OpenSteps` entry and no
per-schema finish. `give_up` remains available; `finish` is not declared, so a finish call is `tool_unavailable`. If it
had already stored a valid finish answer before the update, its read completes; otherwise it fails after the usual
chances or its timeout, unless it gives up. No migration code runs.

## Commands and evidence
```
pnpm check                                        # clean for src/examples and ui
for f in 01-feature 02-parallel-children 03-records 04-triggers 05-app 06-agents 08-search; do node examples/$f.ts; done
                                                  # all exit 0
# a copy of examples/09-ui.ts under data/m5b, port 8797, its own database
PI_WORKFLOWS_TOKEN=m5b-token node src/cli.ts serve data/m5b/09-ui.ts
# Listening on http://127.0.0.1:8797; UI login link printed; GET /info with the token: 200; SIGINT: exit 0
node data/m5b/probe.ts
# correct result: {"item":{"text":"ok"},"count":1}
# user: "[correct] this is the owner's prompt, unchanged"
# finish declared: {"type":"object","properties":{"value":{...,"$defs":{...},
#   "$id":"https://json-schema.invalid/wf-finish-bbfe...json"}},"required":["value"],...}
# finish result: error "Your answer was not usable: /item/text: expected string, got integer;
#   /count: expected integer, got string. Call finish again with a corrected value."
# finish result: ok "The answer was recorded."
# limit result: ... Validation failed for tool "finish": value.item: expected object, got integer ...
# limit model requests: 3
node data/m5b/restart-a.ts   # finish declared, model request pending, SIGKILL
node data/m5b/restart-b.ts   # restarted result: {"text":"survived"}
node data/m5b/schemas.ts     # schemas result: {"a":"ok","b":"ok","c":"ok","d":2}
```
The probes and their databases lived under `data/m5b/`, now removed; `data/` is empty. No test file, no real model call, no `auth.json` read, no new dependency, no commit. `pnpm check`, the examples, serve, probe, schemas and restart-b exited 0; restart-a exited 137 by design (`SIGKILL`).

## Two corrections made in M6
- `src/engine/open-steps.ts`: `OpenSteps` no longer keeps `checkpointWhen: () => false`. A session-wide document that
  gets two entries per agent step would never be rebased, so every later read would replay every step ever run. It now
  rebases like `RunDoc`: a base stores every open step, a delta stores the entry that changed.
- `src/engine/answer.ts`: `finishParameters` adds `$id` only when the step schema contains a `$ref` and has no root
  `$id`. Without `$ref` the declared `value` is the step schema exactly as written, because some providers refuse `$id`.
