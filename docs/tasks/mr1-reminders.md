# MR1: reminders an agent sets for itself

The owner asked for it on 2026-11-30. Starts after MB1 is accepted, on top of it.

Read `AGENTS.md`, `docs/plan.md`, the sections "Durable 1.6.0 facts" of `docs/tasks/m1-core.md` and
`docs/tasks/m3-agents.md`, this file, then every file in `src/engine/`, `src/host/host.ts`, `src/cli.ts` and
`examples/06-agents.ts` and `examples/13-branching.ts`. Durable's tool API (`ToolExecutionApi` in
`node_modules/@earendil-works/pi-durable/dist/harness/types.d.ts`, the README sections on tools, parked calls and signals):
check every call there; never guess. One task, one session. Report: `docs/reviews/mr1-coder.md` (at most 100 lines). No
tests, no real model call, no new dependency, no commit. **Never touch `apps/`**: it has the owner's uncommitted work.

## Problem

An agent is told "remind me in 5 hours". It must be able to set that reminder with a tool, carry on with its work, and
end its turn. Five hours later it must be woken in the same session, with its tools (for example an email tool), to act
on the reminder. While it waits, it holds **no agent slot and no invocation**. Its answer schema must not change for this:
any agent can use it.

```
turn "triage" (holds a slot)
  remind({ inSeconds: 18000, note: "email Amir about the invoice" })  → { reminderId, at } at once
  ... more work ..., finish(...)                                       → turn ends, slot freed
the workflow goes on, or returns
  ... 5 hours: the run is parked, nothing runs ...
the engine starts a reminder turn in the same session (takes a slot)
  prompt: "Reminder you set at 09:12 (now 14:12): email Amir about the invoice"
  send_email(...), finish({ summary }) → slot freed
the run completes once no reminder is pending
```

## Rules

1. **Opt-in.** `defineAgent({ ..., reminders: true })`. Such an agent's sessions are offered `remind`, `cancel_reminder`
   and `list_reminders`; other agents never see them (I16 grows by exactly this). The three names are reserved.
2. **`remind({ inSeconds?, at?, note })`**: exactly one of `inSeconds` (integer 1 to 2,592,000) or `at` (ISO 8601 with
   an offset, not in the past, at most 30 days ahead); `note` 1 to 2,000 characters. It returns
   `{ reminderId, at }` (`at` as ISO 8601 UTC). Anything else is a tool error the model can correct, not a failed step.
   At most 20 pending reminders per run and 200 per run in total; above that, a tool error saying so.
3. **Stored in one commit.** The tool is `replay: "safe"`. Through `api.commit` it writes the reminder into a durable
   per-run record (id derived from the tool task, so a rerun writes nothing new) and signals the run task, in the same
   commit. The record holds: id, session name, note, set at, due at, the operation key of the turn that set it, status
   (`pending`, `fired`, `cancelled`), and the key of its turn once fired.
4. **`cancel_reminder({ reminderId })`** cancels a pending reminder of the same session; **`list_reminders()`** returns
   the session's pending ones. Same commit-and-signal rule. Cancelling one that fired or does not exist is a tool error.
5. **Waking.** The run, whenever it executes, reads the record. For each pending reminder it owns a durable sleep under
   the reserved key `wf:reminder:<id>:wait` until the due time. When it ends, the engine creates the **reminder turn**:
   an agent operation with key `wf:reminder:<id>`, on the reminder's session, with the session's agent and environment,
   the prompt shown above (set time, current time, note), and the answer schema `{ summary: string }`. A cancelled
   reminder's sleep is aborted. These operations are stored, ordered (I4), counted (I13) and shown like any other, and
   are never delivered to workflow code.
6. **Reserved keys.** A workflow key starting with `wf:` fails the run with a message naming it (I1).
7. **One live turn per session.** A reminder turn whose session has a live agent step waits until that step ends; a
   workflow `ctx.agent` on a session whose reminder turn is live waits until the reminder turn ends. First come, first
   served; no failure. The existing refusal of two live workflow steps on one session stays as it is.
8. **Slots.** A reminder turn takes a slot like any agent step and frees it when it ends (I7). Nothing else of this
   feature holds a slot.
9. **End of the run.**
   - The workflow returned: the run keeps its result and stays `waiting` while any reminder is pending or any reminder turn
     is live, then completes with that result. A reminder turn set by a reminder turn counts too.
   - A reminder turn that fails is recorded (operation failed, event) and does not fail the run.
   - The workflow threw, or the run is cancelled: pending reminders become `cancelled` and live reminder turns are
     aborted, before the run ends (I11, D12).
10. **Branching (MB1).** A branch never carries reminders: keys starting with `wf:` are never reused and the record is
    not copied. `branch --from` a `wf:` key is refused.
11. **Records.** Events `reminder.set`, `reminder.cancelled`, `reminder.fired`. `show` lists each reminder with its
    status, due time, the turn that set it and the turn it started. The index and the UI need no change beyond what the
    operations already give.

## Invariants to trace

I1, I2 (a reminder turn never runs twice; a rerun tool call never stores a second reminder), I4, I5 (a run waiting only
for reminders holds no invocation and survives restarts), I7, I11, I13, I15, I16. Plus a crash at each point: between the
tool's commit and its result, between a sleep's end and the reminder turn's creation, while a reminder turn runs, and
after the workflow returned with reminders pending.

## Work items

1. The engine: the tools (one file, for example `src/engine/reminder-tools.ts`), the record (for example
   `src/engine/reminders.ts`), the executor's handling of reminder operations, the session queue, the end-of-run rule.
2. `src/engine/agents.ts`: the `reminders` option and reserved names; the host offers the tools only to such agents.
3. `src/cli.ts`: `show` lists reminders. `src/index.ts`: export new public types.
4. `examples/14-reminders.ts`, scripted model, no network, its own fresh database under `data/`, removes only that, ends
   by itself. Short delays (a few seconds). It prints and checks:
   - an agent sets a reminder and finishes; the workflow returns; the run reads `waiting` and holds **no slot**; the
     reminder turn runs in the same session (the scripted model sees the earlier turns) and calls a host tool standing in
     for email; the run then completes with the workflow's result;
   - a reminder that fires while the workflow is using the same session waits for that step;
   - `cancel_reminder` before the due time: no reminder turn;
   - invalid arguments give a tool error and the model's corrected call succeeds;
   - the host closed and opened while a reminder is pending: it fires after the reopen;
   - a cancelled run cancels its pending reminders;
   - an agent without `reminders: true` is not offered the tools;
   - `show` of the run.
5. Nothing else. `README.md` and `docs/plan.md` are written by the orchestrator.

## Out

Reminders outside a run, reminders visible to workflow code (`ctx.reminders()`), recurring reminders, a UI for
reminders, changing a reminder's time (cancel and set again), time zones beyond ISO offsets.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09, 12, 13 and 14 run. `data/` keeps every file that was there.
2. The invariants above hold; the report names the code for each, and what a crash leaves at each listed point.
3. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
