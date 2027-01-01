# pi-workflows: plan

A light framework for durable AI workflows: one Node process, one SQLite file, workflows written as plain `async`
TypeScript.

## 1. Goals

1. Many workflow types in one place. A workflow is one file plus one registry line.
2. Plain control flow: `if`, `for`, `Promise.all`, `try/catch`. No phase machines in workflow code.
3. Everything durable: kill the process at any point, start it again, and every run continues. Finished agent calls are
   never paid for twice.
4. Triggers: webhook, schedule (for example every 2 minutes), manual start.
5. Child workflows, in parallel or in sequence, with joins.
6. Waiting for a person or an outside system, with a deadline, for days, without running code meanwhile.
7. Limits on how many agents run at once.
8. Enough recorded data, with tags, to see later what happened in every execution, grouped with all its sessions.

Not goals for now: several machines, hot reload of workflow code, pi CLI extensions inside agents, tests
(owner decision), multi-tenant isolation, a live web UI that writes (M5 is a read-only session viewer).

## 2. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | `@earendil-works/pi-durable` is the engine. A thin layer on top gives plain-code workflows. | Raw `defineTask` phase machines get hard to follow with loops and parallel branches. |
| D2 | Agents run in the host process on Durable. A session may have an **environment** attached, which its shell and file tools use: `local` (M3) or a Docker workspace (M6). The agent loop, models and credentials stay on the host. | Owner decision. Agents resume mid-session after a crash. |
| D3 | One shared SQLite database. `openHost()` takes the path, so splitting per project later is configuration. | Owner decision. The agent limit is then global without extra work. |
| D4 | One machine, one writer process, protected by a process lock. | Owner decision. Durable supports one writer per storage. |
| D5 | All `@earendil-works/*` packages pinned to exactly `1.6.0`. | Durable is experimental; `main` already differs from npm. |
| D6 | No Chord host, plugins or RPC. `node:http` is enough. | Not needed until hot reload or a live UI. |
| D7 | Node 24 runs the TypeScript directly (type stripping). No build step, no bundler, relaxed for `ui/` only: the app bundles it with esbuild in memory at start (M5). | Fewest moving parts. Only erasable TypeScript syntax. |
| D8 | The Durable task version is the engine's state format. A workflow's own version is in its name: `feature@1`. | A breaking workflow change is a new name; old runs finish on the old code. |
| D9 | One Durable conversation per execution (a top-level run). Everything below it is created inside it. | Durable indexes tasks by conversation and sessions by owner conversation, so one execution's tasks and sessions are two indexed queries. |
| D10 | Every fact is written by the engine in the commit that makes it true. Search data is a copy that can be rebuilt. | Durable drops a task's checkpoint and memos when it ends; history that was not recorded cannot be recovered. |
| D11 | No tests. Quality comes from review by reading, type checks, and running the examples. Exception (2026-12-31): the orchestrator may kill a running host, from a script outside the repository, to check pause (MP1) and subagents (MS1). | Owner decision. |
| D12 | A run that completes cancels its leftover work (for example the loser of a `Promise.race`). Since MR, a run whose workflow returned first waits for its pending reminders; failure and cancel still cancel them. | Owner decision. Otherwise the run and its parent stay `running` until that work ends by itself. |
| D13 | Code mode is one host option, off by default. While it is on, MCP tools are deferred and reached from scripts; no per-agent toggle, and Durable's `tool_search` is not installed. | The token win and the way to call a deferred tool must be the same switch, or a host pays either the schemas or the discovery twice. |
| D14 | The tool list is the permission. An agent that may manage runs, message people or start subagents is an ordinary agent that was given those tools; there is no supervisor role and no separate approval layer. | Owner decision, 2026-12-31. |
| D15 | Subagents take no agent slot. The agents that get them are chosen one by one, each with its own limits. A subagent never starts another one. | Owner decision, 2026-12-31. Parents waiting for a slot their own subagents need could block each other. |
| D16 | Workflows, agents and triggers are code in the app. They are never created at run time or stored in the database. | Owner decision, 2026-12-31: a large surface that is not worth it. |
| D17 | Settings are values for what the code defines, stored in the database and changed while the host runs. Agents may change those the code opens to them, within bounds (MV1). | Owner decision, 2027-01-01. |

## 3. How it works

A **run** is one Durable task. It executes the workflow function from the top each time it wakes. Every durable operation
(`agent`, `child`, `waitFor`, `sleep`) is a **child task** found again by its **key**. `step` runs inline and stores its
result in the run.

Trace of `plan → code → review`, killed while the reviewer works:

1. The run starts. `ctx.agent("plan")` has no child task. The function can go no further, so the run commits
   `waiting on [plan]` together with the new child task, and stops.
2. The `plan` task ends. The run wakes and executes from the top. `plan` resolves at once from its stored result;
   `ctx.agent("code")` creates its child. The run waits again.
3. The same for `review`. The process is killed. On restart the `review` task continues; its conversation is stored.
4. `review` ends. The run executes from the top: `plan`, `code` and `review` all resolve from stored results.

Why it is safe: creating children and parking are one commit, and a result is stored in the commit that ends its task.

`docs/spike/` holds a throwaway proof of this design. It passed kill tests on 1.6.0 with a scripted model. Use it as a
reference for the Durable calls; do not import it or extend it. It has known gaps that this plan fixes: failed steps were not stored,
`Promise.race` was not deterministic, there was no step retry, no result size limit, the run index was one growing
document, and cancellation was untested.

## 4. Public API

```ts
export const feature = defineWorkflow({
  name: "feature", version: 1,
  input: obj({ id: str(), text: str() }),        // pi-schema, checked when a run starts
  async run(ctx, input) {
    const triage = await ctx.agent("triage", { agent: "triager", prompt: input.text, schema: Triage });
    if (triage.complexity === "low") return ctx.agent("worker", { agent: "worker", prompt: input.text, schema: Done });

    const plan = await ctx.agent("plan", { agent: "planner", prompt: input.text, schema: Plan });
    let issues: string[] = [];
    for (let round = 1; round <= 3; round++) {
      const code = await ctx.agent(`code-${round}`, { agent: "coder", session: "coder", prompt: ..., schema: Code });
      const review = await ctx.agent(`review-${round}`, { agent: "reviewer", session: "reviewer", prompt: ..., schema: Review });
      if (review.issues.length === 0) {
        const answer = await ctx.waitFor("approve", { schema: Approval, timeoutMs: DAY });
        if (answer.kind === "value" && answer.value.approved) await ctx.step("publish", () => publish(code));
        return { rounds: round };
      }
      issues = review.issues;
    }
    throw new Error("Review did not pass");
  },
});
```

| Operation | Meaning |
|---|---|
| `ctx.runId`, `ctx.signal` | Run identity; aborted when this execution ends |
| `ctx.step(key, fn, { attempts?, backoffMs?, timeoutMs? })` | Host code. Result or final failure is stored. At least once across a crash |
| `ctx.agent(key, { agent, prompt, schema, session?, environment?, tags? })` | One agent turn with a schema-checked answer |
| `ctx.child(key, workflow, input)` | A child run |
| `ctx.waitFor(key, { schema?, timeoutMs? })` | An outside event: `{ kind: "value", value }` or `{ kind: "expired" }` |
| `ctx.sleep(key, ms)` | Durable sleep |
| `ctx.tag({ key: value })` | Adds tags to the execution (M1b) |
| `ctx.note(key, data)` | One entry in the execution's event log (M1b) |

A failed operation throws `StepFailed` with `key` and `outcome`. A workflow may catch it and take another path.

## 5. Rules every milestone must keep (invariants)

The reviewer traces each one through the code, including a crash between any two statements.

- **I1 Keys.** A key used twice in one execution fails the run with a message naming the key.
- **I2 No repeats.** A finished `agent`, `child`, `waitFor`, `sleep` or `step` never runs again, also after `SIGKILL`.
- **I3 Steps.** `step` results and final failures are both stored. A step that failed and was caught fails the same way on
  every later execution. A crash between the effect and its store runs the step again (documented at-least-once).
- **I4 Determinism.** Results are delivered to the workflow in the order they were first observed, and this order is
  stored, so `Promise.race`, `Promise.any` and interleaved branches take the same path on every execution.
- **I5 Parking.** A run that only waits holds no invocation. It survives more process kills than Durable's restart limit.
- **I6 Not a step.** A workflow that awaits something other than `ctx` operations, with nothing else pending, fails with
  a message that says so.
- **I7 Limits.** Never more than `limits.agents` agent turns at once, subagents not counted (D15); of those never more than
  their parent's `atOnce`, and a new place only while the parent holds its slot. Slots are granted first come first served and freed
  when the turn completes, fails, is aborted, or faults. Only agent turns hold slots, so nested children cannot deadlock.
- **I8 Schema.** An answer that does not match its schema, a call the Harness refuses as `invalid_arguments`, or a run
  that ends without an answer, gets at most 2 more chances in the same conversation, counted together, then the step
  fails with the last problem.
- **I9 Starts.** Starting the same workflow with the same start key twice gives one run. The HTTP answer is sent only
  after the run is stored.
- **I10 Schedules.** The runs a tick starts and the sleep to the next tick are one commit. Ticks never overlap. Missed
  ticks become one tick. A failing poll is reported and the schedule continues.
- **I11 Cancel.** Cancelling a run aborts its whole tree bottom up, ends running agents, frees their slots, and leaves
  the run `cancelled`. A run that fails or completes cancels the work it still has running, before it ends.
- **I12 Edits.** Adding an operation to a workflow that has live runs does not disturb results they already have.
- **I13 Bounds.** A stored `step` result, input, event value or agent answer above 256 KiB fails that operation with a
  clear message. More than 2,000 operations in one run fails the run and suggests child workflows.
- **I14 One writer.** A second process on the same database refuses to start.
- **I15 Nothing lost at the end.** After a run completes, fails, is cancelled or faults, its operations, sessions, step
  results, tags and events can still be read (M1b).
- **I16 Tools.** A session step is offered exactly its agent's tools, narrowed by the step's filters, plus `finish` and
  `give_up`, and the agent's environment tools only when an environment is attached (M3, MT1).
- **I17 Secrets.** The framework never stores, logs or returns a credential, and a command in a `local` environment gets
  only the listed variables of the host (M3). M6 makes one exception: the owner's MCP OAuth file, read by the host (E9).
- **I18 Containers.** An agent with a `docker` environment reaches only its own workspace, the network its host
  definition allows, and the tools its definition lists. I16 and I17 hold for MCP tools too.
- **I19 Pause (MP1).** After a pause an execution starts no new tool call, inline step or prompt; what is
  running finishes and is stored. Held work keeps no slot and survives restarts. A resume repeats nothing.
- **I20 Time limits (MP1).** An agent step's time limit counts only while the host is up, the step holds a slot (a subagent:
  its place), and none of its subagents works (MS1). A step that waits only for people, for its own questions or those of its
  subagents, holds no slot once its calls rest (MQ1).
- **I21 Replies (ME1).** A person's reply is taken once, in one commit that sees what the session does. The agent it joins cannot
  finish before it read the reply; one that a step leaves unread goes along with the session's next prompt or reply. A question takes
  one answer. A run that listens takes the next message of its session (MC1); any other session at rest is continued by one new run at a time, so replies stay in one conversation.
- **I22 Settings (MV1).** The database holds changes of settings, the code what they are and may be. A value that does not fit its schema and every
  place it is used in never comes into force. An agent changes only what the code lets agents change, within its bounds and after its wait;
  a person's change and lock stand against it.

## 6. Source layout

```
src/
  index.ts               public API only
  engine/workflow.ts     defineWorkflow: the run task and its executor
  engine/context.ts      WorkflowContext types, StepFailed
  engine/steps.ts        inline steps: store, retry, timeout
  engine/agent-step.ts   the agent turn task
  engine/finish-tools.ts the finish tool declared with one step schema
  engine/open-steps.ts   the durable map a restarted host declares finish from
  engine/slots.ts        agent slots
  engine/pause.ts        the pause record of an execution or a schedule
  engine/pause-runs.ts   pause and resume of one execution
  engine/pause-gate.ts   holds the tool calls of a paused session
  engine/agent-clock.ts  the time limit of a working agent step
  engine/subagents.ts    what a step keeps about its subagents: places, calls, sessions by name
  engine/subagent-tool.ts  the subagent tool, one extension per agent that has it
  engine/continue-session.ts  a session that begins as a copy of another run's
  engine/sent-messages.ts  which run and session a sent message came from; send-tool.ts is the agents' send_message
  engine/replies.ts      a person's reply: to a question, the agent at work, the next prompt, or a new run
  engine/unread.ts       replies an agent has not read yet
  engine/questions.ts    the open questions of an agent step; ask-tool.ts is the agents' ask
  engine/settings.ts     settings an app declares, and their values in force; setting-changes.ts is their stored record and history
  engine/manage-tools.ts  the tools that let an agent read and change runs and settings
  engine/manage-text.ts  what those tools show a model
  engine/waits.ts        waitFor and sleep tasks
  engine/runs.ts         start, cancel, deliver events, read runs
  triggers/schedule.ts   schedules
  triggers/schedule-pause.ts  pause and resume of a schedule
  triggers/webhook.ts    webhook definitions
  triggers/telegram.ts   a Telegram bot; telegram-api.ts calls Telegram
  host/host.ts           openHost(): storage, registry, harness, schedules
  host/settings.ts       loads, checks, changes and measures settings, and holds the rules for agents
  host/http.ts           HTTP server
  host/lock.ts           process lock
  host/alive.ts          how long the host was down
  host/docker/           the Docker environment kind: one container per execution and workspace
  host/mcp/              MCP server definitions, the lock file, OAuth, the manager and its tools
  agents/                agent definitions (M3)
  env/                   environments a session can have attached (M3)
  cli.ts                 command line
examples/                one runnable example per feature, scripted model, no network
```

## 7. Milestones

A milestone is finished when its acceptance list holds and the reviewer passes it. Each is handed over with its own file
in `docs/tasks/`, written when the milestone before it is accepted.

### M1 Core engine — `docs/tasks/m1-core.md`

`defineWorkflow`, executor, `step`, `agent` (no tools), `child`, `waitFor`, `sleep`, slots, start/cancel/deliver,
`openHost()` without HTTP, process lock. Invariants I1–I9, I11–I14 (I9 without HTTP).

### M1b Execution records — `docs/tasks/m1b-records.md`

One conversation per execution, tags, the event log, and everything I15 needs. Before M2, while no data exists yet.

### M2 Triggers and HTTP — `docs/tasks/m2-triggers.md`

- Webhooks: `defineWebhook({ path, verify, start })`. `verify` checks an HMAC signature over the raw body, in constant
  time. 1 MiB body limit. `start` maps the request to `{ key, workflow, input }` or `null` to ignore it.
- Schedules: `defineSchedule({ name, everyMs, poll })`. `poll` returns starts. Invariant I10.
- API: start, list, get, cancel, `POST /runs/:id/events/:key`. Bearer token. Binds to loopback by default.
- CLI: `serve`, `start`, `runs`, `show`, `cancel`, `send`.
- Graceful stop: `SIGTERM` closes the harness; a stop is not counted as a crash.

The review traces: duplicate webhook deliveries, bad signature, oversized body, a crash between two ticks, a crash between
a poll and its commit, missed ticks, an event before the run waits for it, an event delivered twice, an event after the
deadline.

### M3 Agents, tools, environments

Handed over as one task, in one session, with one review (owner decision, 2026-11-25).

- Agent definitions: `defineAgent({ name, model, thinking, instructions, tools })`.
- `finish` and `give_up` tools instead of parsing text. `finish` is declared with the step's schema in an extension named
  after a hash of that schema, so the model gets the schema where tool schemas are given and the prompt stays the
  workflow's own text. The tool still checks the value the model sent and tells it what is wrong, so the model corrects
  itself in the same run. `give_up` requires a reason, attempted fixes and evidence, and fails the step.
- Host tools: a workflow's own tools (for example CRM operations) are Durable tools that run in the host.
- **Environments.** `ctx.agent(..., { session, environment: { kind: "local", cwd } })` attaches an environment to the
  session. The reference is plain data stored with the session in the commit that creates it. `openHost({ environments })`
  maps a kind to a Durable `ExecutionEnv`. A session without one has no shell or file tools. First kind: `local`. A
  container or a remote machine is later one more kind, with no change to workflows.
- Models and credentials from pi-ai with the owner's existing `auth.json`, read only by the host.

Acceptance: one real model call through `finish`, and one session with a `local` environment.

Owner decisions (2026-11-25): the real call uses `opencode-go` / `deepseek-v4.1-flash` with the key pi itself uses; the
host may read pi's `auth.json` at run time, the coder and the reviewer never read it and make no real call; the `local`
environment has no sandbox, its folder is a starting directory and not a protection.

### M4 Search, inspection and retry

Handed over as one task. See `docs/tasks/m4-search.md`.

- `index.sqlite`: executions, runs, tags, operations, sessions and events, filled from committed changes. Filter by workflow
  type, status, tag, trigger and time, with paging. It is a copy: deleting it and starting the host rebuilds it.
- `show` prints the run tree with status, timings, cost and errors; `log` prints an agent's transcript.
- Failed runs keep their evidence. `retry` starts a new run with a link to the previous one.

Retention is not built yet. Measured on 2026-11-25: 3.8 KB for a run without agents, 95 KB for a run with two agents and
eight model calls (24 KB of tool output). 100 such runs a day are 3.5 GB a year. Durable 1.6.0 cannot delete tasks or
conversations, so the answer will be rotation (new runs in a fresh database, start keys carried over, the old one kept as an
archive). It is built when the size asks for it.

### M5 Session viewer web UI — `docs/tasks/m5-ui.md`

A read-only browser UI adopted from p2: executions, the run tree, sessions and live transcripts, served by the same host
on the same port. It reads the HTTP API and never the Durable storage directly.

### M6 Docker environments and MCP — `docs/tasks/m6-environments-mcp.md`

One container per workspace for an agent's shell and file tools, and MCP servers, local (inside the container) and remote,
with OAuth sign-in. I18 and the changes to D2 and I17 come with it. The lock file is the only source of MCP tools, so a
crash can declare them again before any server connects.

### M6b A session sidebar in the web UI — `docs/tasks/m6b-ui-sidebar.md`

A sidebar beside every screen lists workflow executions with their sessions, newest first. Agent toggles, a Running
switch and a search over workflow names and start keys filter in the index; a session opens its transcript. The three
screens, their routes and their contents stay as they are, and the UI stays read-only.

### M6c Limits for schedules — `docs/tasks/m6c-schedule-limits.md`

`maxActive` and `groups` on a schedule limit the runs it started that have not ended. A start that does not fit is not
stored; the next poll offers it again. What is active is kept in a durable document and changed in the tick's commit.

### M7b One execution per lead — `docs/tasks/m7b-crm-lead.md`

`crm-lead` researches one company in one execution, one child `crm-research` at a time, and ends when nothing more can run.
`groupLimit` on a schedule keeps it to one active run per company. Built and reviewed, not yet run against a CRM.

### M7l Google Maps harvest — `docs/tasks/m7l-maps-harvest.md`

Requested by the owner on 2026-12-10. A `harvester` agent works through California's cities (`apps/crm/harvest/cities-ca.json`)
square by square with the scraper's fast mode and writes at least 34 new leads per run to Twenty, stopping at the goal;
it finds leads and never judges them (research does). Six runs a day. It has reminders and its own small database
`data/harvest.sqlite`; its tools check Twenty for duplicates. Code mode is on for the whole CRM host. The local CRM and Twenty are the test environment (owner, 2026-12-10).

### M7m CRM settings and the supervisor — `docs/tasks/m7m-crm-supervisor.md`

Requested by the owner on 2027-01-01. The CRM's models, limits and hours are settings (MV1), and an agent in a Telegram group looks after its runs,
schedules and settings. It cannot make outreach run: those workflows are `peopleOnly`, and `outreach.on` is for people.

### M7n More CRM settings — `docs/tasks/m7n-crm-more-settings.md`

Requested by the owner on 2027-01-01. Outreach rules, form details, the harvest's hours, keywords, categories and cities, turn and time limits,
the model limits and the schedules' intervals are settings too. Outreach rules and form details are for people.

### M7o The CRM reads its mailbox — `docs/tasks/m7o-crm-mail.md`

Requested by the owner on 2027-01-02. Mail that answers our contact forms is sorted with the decision model Jev. Automatic mail is put away;
an answer of a person pauses the lead, a refusal also marks it as do not contact, and both are reported in a Telegram group of their own.

### MB Checkpoints, branching and snapshots — done (2026-11-30)

Approved by the owner on 2026-11-30; design in `docs/future/branching.md`. All parts are implemented and passed review
(`docs/reviews/mb*-review.md`, `md1-review.md`, `mt1-review.md`):

- **MB1** `ctx.checkpoint`, `branch` from any operation of an ended top-level run (CLI, HTTP, `runs.branch`), reused
  operations point at the old terminal tasks, sessions forked in the start commit, trigger `branch`.
- **MB2** git workspace snapshots: hidden refs, bundles into `<database>.snapshots/git/`, restore before the first live
  operation under `wf:restore:<workspace>`, `onRestore`; every git command pinned to its repository, `GIT_*` removed.
- **MB3** chunk snapshots: content-addressed 4 MiB chunks and manifests under `<database>.snapshots/chunks/`, `exclude`.
- **MB4** retention (`docs/future/branching.md` §11): 30-day window, pin, drop, `ctx.discardSnapshots()`, prune at open
  and daily, `catalog.json`, `snapshots list|prune|pin|unpin|drop`; one in-process store lock.
- **MD1** pi-env reaches workspace containers through a read-only named volume, not a host path mount, so the host can
  itself run in a container.
- **MT1** per-step `tools`/`mcp` filters with `*` patterns (I16 updated).

Rule changes: trigger kinds add `branch`; I2 also covers operations a branch reuses; a branch never changes its source
execution; storage adds the snapshot store `<database>.snapshots/`. Coder model: `opencode-go/deepseek-v4.1-flash`,
thinking `max`, follow-ups in the same session; review rounds until the reviewer passes (owner decisions, 2026-11-30).

### MR Reminders — done (2026-11-30), `docs/tasks/mr1-reminders.md`

Approved by the owner on 2026-11-30; starts after MB1 is accepted, before MB2. An agent with `reminders: true` gets
`remind`, `cancel_reminder` and `list_reminders`. A reminder is stored in the tool's commit; the run sleeps for it under a
reserved `wf:` key and then starts a reminder turn in the same session. No slot is held while waiting. Changes: a run whose
workflow returned completes only when no reminder is pending (D12 applies to failure and cancel only); I16 adds the three
tools for such agents; one live turn per session queues a reminder turn instead of refusing it.

### MC Code mode — done (2026-12-02), `docs/tasks/mc1-codemode.md`

`openHost({ codemode })` installs Durable's `codemode` tool over one QuickJS sandbox per host. While it is on, MCP tools
are deferred: a step enables them and a script calls them, but the model is offered none of them, which is what makes a
host with many MCP servers affordable. Nested calls are durable (journaled and replayed, never repeated), and the session
screen shows them while the script runs. Off by default; nothing changes without the option. New pinned dependency:
`@earendil-works/pi-codemode@1.6.0`.

### The next six steps

Agreed with the owner on 2026-12-31, for the core only. In this order; each gets its task file when the one before it is
accepted. All six are done (2026-12-31).

**1. MP1 Pause and resume** — `docs/tasks/mp1-pause.md`. For runs with all their children, and for schedules; in the engine,
HTTP and CLI. Agent time limits stop while paused and while the host is down. `cancel` stays the final stop.

**2. MS1 Subagents** — `docs/tasks/ms1-subagents.md`. An agent that is given them gets one tool, `subagent({ agent, task, name? })`.
- `defineAgent({ subagents: { agents: ["scout", "reviewer"], atOnce: 4, total: 20 } })`. The agents are ordinary ones of the
  app, with a new short `description` for the parent. Both limits are required. Calls above `atOnce` wait; after `total`
  the agent is told it has none left. Both count per step of the parent.
- The parent always waits for the answer. Work in the background is a run (`start_run`, MG1). Several calls in one
  answer run at the same time.
- A subagent is a stored agent step with its own session, owned by the parent's tool call, which is parked meanwhile. It
  starts with its task only, shares the parent's workspace, and appears in the run tree, its cost, pause and cancel.
- It lives as long as the parent's current step. The same `name` continues it within that step. Its transcript stays.
- No slot (D15; I7 then counts all agent turns except subagents) and no subagents of its own.
- One that fails gives the parent an error; the others go on. A cancel or the parent's time limit ends the subagents first.
- The parent's time limit stops while it waits for subagents; each subagent has its own (owner, 2026-12-31).

**3. MG1 Management tools** — `docs/tasks/mg1-manage.md`. Tools the core exports for any agent: list runs, read a run, read a session, start, send an
event, pause, resume, cancel, retry, branch. An app picks which ones an agent gets (D14). A tool refuses to pause or cancel
the run it is part of. One example workflow the owner can talk to.

**4. MN1 Continuing sessions** — `docs/tasks/mn1-continue.md`. A later run can continue the session of an earlier one, built on the session copy of
`branch`. Measured: a chain of 400 costs no extra space and 10 ms more per run.

**5. ME1 Telegram** — `docs/tasks/me1-telegram.md`. A bot as a webhook on the server: `telegram({ path, token, secret, allow, home, onMention })`.
- A mention starts a new session. A mention inside a reply takes that message along as context.
- A reply to a message of the bot goes to the session that message came from. If its agent is working, the reply joins
  after the current tools.
- Any other message does nothing, in groups and in private chats.
- Access is per person, for buttons too; for now only the owner. Each run records who asked.
- `send_message` for agents and `ctx.send` for workflows. A record says which run and session each sent message belongs to.
- Only the webhook path is public. The bot token and the secret follow I17.

**6. MQ1 Ask** — `docs/tasks/mq1-ask.md`. An `ask` tool for agents and `ctx.ask` for workflows: a question to a person, answered by a reply or a
button. While it waits it holds no slot and its time limit stops, with the parts MP1 makes.

**7. MC1 Conversations** — `docs/tasks/mc1-conversation.md`. `ctx.nextMessage`: one run holds a whole conversation with a person, and a copied
session keeps the provider's session ID for its cache.

**8. ME2 Seen** — `docs/tasks/me2-seen.md`. The Telegram bot reacts with 👀 to a message it has taken.

**9. ME3 Idle** — `docs/tasks/me3-idle.md`. A run that waits only for the next message of a person is shown as `idle`.

**10. ME4 Files** — `docs/tasks/me4-files.md`. An answer can carry files from the agent's workspace; an idle run's containers stop; the supervisor
has a workspace with a browser.

**11. ME5 Mini apps** — `docs/tasks/me5-mini-apps.md`. An agent can answer with a page of its own, which reads live data and sends data back.

**12. ME6 Cleanup** — `docs/tasks/me6-cleanup.md`. Old workspaces and pages are removed once a day.

### M7 Port `crm-research`

It acts on a real system (CRM rows). It starts only after the owner says so, and runs against test data first.

### Not planned

Writing from the web UI (send, cancel, retry, approve), websockets, Chord RPC beyond what the transcript renderer needs,
and anything in the UI that reads the SQLite files. Workflows created at run time (D16). Discord, Slack and rights per
person (after ME1, if wanted). MCP resources, prompts, sampling, elicitation, legacy SSE, servers
found at run time, a UI for MCP settings, Gondolin, remote Docker and other runtimes are out of M6.

The coding workflow (`newx-coding`) is not part of this project (owner decision, 2026-11-25).

Portable hosts (Cloudflare and others) and pluggable sandboxes are a future direction, not scheduled: see
`docs/future/portable-hosts.md`. Nothing there is built until the owner approves it and a task file exists.

Checkpoints, branching and workspace snapshots: see milestone MB above. Snapshot retention (B4 in
`docs/future/branching.md`) stays future.

## 8. Risks

| Risk | Handling |
|---|---|
| Durable API changes | Exact pin; all Durable imports stay under `src/engine`, `src/host`, `src/env` |
| Database growth | M4 |
| Power loss drops the newest commits (`synchronous = NORMAL`) | Documented. Webhook senders that retry are covered by start keys |
| Large checkpoints | I13 |
| Agent loop in the host process: a crash there affects all runs | All runs resume |
| No tests: a crash-safety mistake may only show in use | Invariants traced in review; examples run; kept small and simple |

## 9. How the work is done

Since 2026-12-31 (owner decision) Claude also writes the code and `pi` is not used any more: from MP1 on, "coder" below and
in the task files means Claude. Each step is planned in its own task file right before its code. Real model calls, for
checks only, use `opencode-go/deepseek-v4.1-flash` and nothing else.

- **Orchestrator** (Claude): writes task files, starts coder and reviewer, checks evidence, decides. Writes no code.
- **Coder**: `pi`, model `opencode-go/deepseek-v4.1-flash`, thinking `high` (M1 only: `max`). Every step, and every part of a
  step, starts in a fresh session. Only review fixes continue the session that wrote the code.
- **Reviewer**: a Claude Sonnet 5.5 subagent, kept cheap: a fresh one per review; it gets the relevant rules in the prompt
  and the diff since the last accepted state, reads only the files that diff touches, runs nothing, and answers with a
  short list of findings. A fix review checks only the fixes. Nobody writes tests.
- Loop: coder → reviewer → coder fixes → reviewer again, at most 3 review rounds, then the owner decides.
- The orchestrator runs the checks itself before a milestone counts as accepted.
- No commits, remotes or pushes unless the owner asks.
