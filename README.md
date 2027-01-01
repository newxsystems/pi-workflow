# pi-workflows

Durable AI workflows as plain TypeScript, on `@earendil-works/pi-durable`: one Node process, one SQLite file.

Status: M1 (core engine), M1b (execution records), M2 (triggers, HTTP, command line), M3 (agents, tools, environments), M4
(search, inspection, retry), M5 (read-only web UI), M5b (`finish` schemas), M6 (Docker environments and MCP), M6b (session
sidebar) and M6c (schedule limits) accepted. See
[docs/plan.md](docs/plan.md).

## The web UI

Attach it to an app file with one line:

```ts
import { webUi } from "./ui/index.ts";

export default defineApp({
  // …database, workflows, models, http
  ui: webUi(),
});
```

The bundle is built in memory with esbuild when the app loads; nothing is built into git and an app without `ui` loads no
React and no esbuild. `serve` prints one login link. The link's code works once and sets a cookie that stays valid until
the API token changes. The UI shows executions, the run tree and sessions; it never writes.

A session sidebar sits beside every screen. It lists workflow executions, newest first, and opens each to its sessions;
agent toggles, a Running switch and a search over workflow names and start keys narrow the list on the server, where the
index filters and pages it. A session opens its transcript, the sidebar remembers its open items, toggles and search
text, and on a narrow screen it is a drawer from the bar. It reads `GET /session-groups` and `GET /agents` and still
writes nothing.

Run the example (a scripted model, no network, a schedule that starts the demo runs):

```
PI_WORKFLOWS_TOKEN=example-token node src/cli.ts serve examples/09-ui.ts
```

Open the printed `UI login:` link. Ctrl-C stops the server. The database is `data/example-09.sqlite`.

## Docker environments

An agent's shell and file tools can run in a container instead of the host. The agent loop, the models, the credentials
and SQLite stay on the host; only files, commands and sandbox MCP servers are inside the container.

```ts
import { dockerEnvironment } from "./src/index.ts";

export default defineApp({
  // …database, workflows, models, http
  environments: {
    docker: dockerEnvironment({
      images: ["node:24", "my-coder:1"],
      network: "internet",          // or "none"
      memoryMb: 2048, cpus: 2, pids: 512, user: "1000:1000",
      maxContainers: 10, keepDays: 7,
    }),
  },
});
```

A step attaches one workspace by name; steps and child runs of the same execution that name the same workspace share
the container, and no two executions ever share one:

```ts
const answer = await ctx.agent("code", {
  agent: "coder",
  prompt: "Write the fix",
  schema: Done,
  session: "coder",
  environment: { kind: "docker", image: "my-coder:1", workspace: "main" },
});
```

A step may narrow its agent's tools for itself, by wildcard patterns; `[]` removes every tool of that kind and an entry
that matches nothing is ignored (the record and `show` list it as `unmatched`). `finish` and `give_up` always stay, and
only tools the agent's definition already gives it can match:

```ts
await ctx.agent("code", {
  agent: "coder", prompt, schema: Done, session: "coder",
  tools: ["read", "write", "bash"],           // host, environment and reminder tools
  mcp: ["github.*", "crm.search_leads"],      // `<server>.<tool pattern>`
});
```

A tool set that changes from step to step changes the start of the model request, so the provider's prompt cache is
reused less between those steps. That is a cost trade-off, not a bug.

A workflow picks only an image from the host's list and a workspace name matching `[a-z0-9-]{1,32}`. Images are never
pulled while a run works: a missing image fails the step and names the `docker pull` to run. Docker itself not running
is a failed step, not a failed host.

Containers get no host folder, no Docker socket and no host variable. They run with `--pull never`, `--init`,
`--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`, tmpfs `/tmp` and `HOME`, the host's memory, CPU and
pid limits, the configured user, no published ports, and either no network or a bridge network of their own. Only the
workspace volume at `/workspace` and a read-only pi-env volume at `/opt/pi-env` are mounted. That volume is one per
program content (`pi-workflows-pi-env-<hash>`), filled through the daemon itself, so a host that reaches the daemon over
a socket or `DOCKER_HOST` shares no folder with it. An image needs a POSIX shell (`/bin/sh`) and the programs your
commands use; a read-only system has no `apt install`.

Host code can use the same container from a step:

```ts
await ctx.step("checkout", async ({ workspace }) => {
  const w = await workspace({ kind: "docker", image: "my-coder:1", workspace: "main" });
  await w.copyIn("/Users/me/repo", "repo");
  return w.exec(["git", "-C", "repo", "status"]);
});
```

`exec` takes an argv array and returns `{ exitCode, output, truncated }` with bounded output. `copyOut` writes regular
files and directories only, follows no link, refuses an existing target, and limits one copy to 10,000 entries (files and
folders together) and 256 MiB; it writes under a temporary name until it is complete.

Containers and networks are removed when the execution ends, in the background. The workspace volume is kept for
`keepDays` (default 7). At the next open, containers of ended or unknown executions are removed, and volumes older than
`keepDays` after the execution's end are removed. A stop leaves the containers of live executions running. Only Docker
objects carrying this framework's labels and this database's id are ever touched.

```
pi-workflows workspaces [--json]
pi-workflows workspaces rm <execution>
```

`GET /workspaces` and `DELETE /workspaces/:execution` answer the same; removal is refused while the execution lives.

## MCP servers

MCP tools come from a lock file, not from servers discovered while agents run: Durable must know every tool after a
crash before any server is connected, and a server must not be able to change what an agent is told.

```ts
export default defineApp({
  // …database, workflows, models, http
  environments: { docker },
  mcp: {
    lock: join(import.meta.dirname, "mcp.lock.json"),
    authFile: join(homedir(), ".pi-workflows", "mcp-auth.json"),
    servers: {
      playwright: mcpStdio({ command: ["playwright-mcp"], environment: "docker", image: "my-coder:1" }),
      tickets: mcpStdio({
        command: ["node", "/srv/tickets.js"],
        environment: "host",
        env: { TICKETS_KEY: () => process.env.TICKETS_KEY },
      }),
      crm: mcpHttp({ url: "https://crm.example/mcp", headers: { authorization: () => `Bearer ${token()}` } }),
      linear: mcpHttp({ url: "https://mcp.linear.app/mcp", oauth: {} }),
    },
  },
  agents: [
    defineAgent({ name: "coder", mcp: { playwright: "*", crm: ["search_leads"] } }),
  ],
});
```

- Server names match `[a-z0-9_]{1,24}`. An unknown server or tool in an agent, or a tool name collision, refuses to start.
- `environment: "host"` must be written out: such a server is trusted host code and gets the local command environment
  plus `env`. A `docker` server takes no function values in `env`, so a secret cannot be passed into the container by
  accident. `scope: "workspace"` shares a sandbox server by execution and workspace; the default is one per session.
- Give a secret as a function (`() => …`) in `env`, `headers` or `oauth.clientSecret`: it is read at connect time and
  redacted from every result. A literal env value whose name contains KEY, TOKEN, SECRET, PASS, AUTH or CREDENTIAL is
  redacted too; a function is the rule.
- `mcpHttp` is https only, except loopback. A redirect to another origin carries none of the request's headers.
- A server with `oauth` needs `authFile`, created `0600` in a `0700` folder, never pi's own `auth.json`. Tokens are only
  there. `mcpHttp` takes `oauth` or an `authorization` header, not both.

Pull the tools once, after changing a server or its version:

```
pi-workflows mcp pull <app file>
```

It connects each server (a sandbox server in a throwaway container that is removed), writes name, description, input
schema and annotations of each tool, sorted, atomically, and prints added, removed and changed tools. It opens no
database. `openHost` reads only that file; a missing file or a server missing in it refuses to start and names this
command.

Every step configures exactly its agent's tools plus its MCP tools, narrowed by the step's `tools` and `mcp` filters; a
server whose every tool a filter removes is not required for the step. Before the first call on a connection, the server's
list is compared with the lock: a missing or changed tool is an error result that names `mcp pull`. Arguments are checked
against the locked schema. Results use pi-mcp's conversion and its 20 KiB text limit; images pass as images and server
errors are error results. A call has 60 seconds without progress and 10 minutes in all; the step's abort cancels it. MCP
tools are not replay-safe: after a crash the model is told the call was interrupted. While code mode is on, these tools
are deferred: a script reaches them, and the model is not offered them (see Code mode).

A sandbox server needs the session's `docker` environment and exactly the server's image. A host or remote MCP server is
a way out of the sandbox: an agent without network can still send data through it.

### Sign-in

```
pi-workflows mcp login <app file> <server>
pi-workflows mcp status <app file>
pi-workflows mcp logout <app file> <server>
```

`login` listens on loopback, prints the link, and takes the browser callback or a pasted redirect URL, for 5 minutes at
most. It opens no database and works while `serve` runs; a login is picked up by the next call without a restart.
`status` prints signed in, expired or not signed in, without a token. Refreshing is pi-mcp's; two calls at once refresh
once, a rotated refresh token is stored before it is used, and other processes are kept out by a lock in the auth file's
folder that a killed process does not leave behind for good.

Not signed in, refused or needing more scope is an error result that names `mcp login`; the host reports it once per
state change and `/info` shows it. No agent step starts a sign-in, opens a browser or waits for a person. Tokens, codes,
client secrets and links with codes never reach a result, report, event, document, index or log.

### What a crash loses

Durable restarts every run and every agent turn; finished tool calls are not repeated. What is lost is only the memory
of an MCP server process and the state inside a container between commands (a shell's variables, a running background
program). Files stay in the workspace volume, and a stopped or removed container comes back at the next operation with
those files. A call interrupted by a crash is reported to the model as interrupted, never replayed.

## Code mode

An agent can be given one more tool, `codemode`, that runs model-written JavaScript in a QuickJS sandbox whose only
capability is calling the tools the step already enables. Only the script's output reaches the model.

```ts
export default defineApp({
  // …database, workflows, models, http, mcp
  codemode: {},                 // {} or { memoryLimitBytes, inlineBudget }
  agents: [defineAgent({ name: "coder", mcp: { playwright: "*" } })],
});
```

- **It is off without the option.** The option's presence turns it on for the whole host; there is no per-agent or
  per-step switch.
- **MCP tools become deferred while it is on.** A step still enables the tools its `mcp` filter keeps, so a script calls
  them as `tools.mcp__playwright__browser_navigate({ url })`, and finds them with `searchTools()`, `describeTool()` and
  `ALL_TOOLS`. The model is not offered them, so they cost no prompt: 100 servers no longer means thousands of schemas
  in every request. `sessions` therefore lists only the tools the model is offered.
- **Nested calls are durable.** Each call a script makes is its own Durable task with its own record; a crash replays the
  script from stored results and reattaches the calls instead of repeating them. A call that was interrupted is
  interrupted, never replayed twice.
- **The session screen shows them live.** While a script runs, the activity row names the call it is on, and the step's
  detail lists the calls it made with their state and time. Durable drops those live slots when the script settles, so
  they are a live view, not history; the script's own output and the transcript remain.
- Scripts also reach non-chat models with `models.classify()` and `models.generateImages()`, using the host's
  credentials and counting toward the session cost. They run as Durable's internal `pi.codemode.models.*` tools, which a
  step enables together with `codemode` and which `sessions` does not list, because the model is never offered them.
- `memoryLimitBytes` caps one script's heap (default 256 MiB); `inlineBudget` caps the tool declarations in the
  `codemode` section (Durable's default 3000 estimated tokens).

Run `examples/21-codemode.ts` to see it: the same Playwright server as example 20, deferred, with the session screen
showing each nested call. `examples/22-codemode-fanout.ts` uses a local MCP server of made-up shops with slow lookups, so
one script's parallel calls stay on screen long enough to watch: running calls on top, the rest behind "+N more".

## Reminders

An agent defined with `reminders: true` gets `remind`, `cancel_reminder` and `list_reminders`. It can set a reminder,
keep working and end its turn; no slot is held while it waits. When the time comes, the agent is woken in the same
session with its tools (a busy session queues the turn). When every agent slot is taken, a due reminder turn waits
ahead of ordinary steps, behind only reminder turns that were due before it. A run whose workflow returned waits for its pending reminders;
a failed or cancelled run cancels them. Limits: 20 pending and 200 in all per run, at most 30 days ahead.

```ts
export const followUp = defineAgent({ name: "follow-up", reminders: true, tools: [sendEmail] });
```

## Subagents

An agent can hand parts of its work to other agents of the app, if its definition says so:

```ts
defineAgent({ name: "scout", description: "Finds where something is in the code", tools: [search] });
defineAgent({ name: "coder", tools: [edit], subagents: { agents: ["scout"], atOnce: 3, total: 10 } });
```

`coder` then has the tool `subagent({ agent, task, name? })`. A subagent starts with the task text only, in its own session,
with its own agent's model, instructions and tools, and in the parent's workspace. The parent gets back one text. Several calls
in one answer run at the same time: `atOnce` of them work, the rest queue. `total` is what one step may call in all. The answer
tells the subagent's name; calling that name again in the same step continues its conversation.

A subagent takes no agent slot, so `atOnce` is what limits its load. It has its own time limit, as long as the parent's
`timeoutMs`, and the parent's own limit stands still while it waits. A failed subagent is an error result for the parent and
does not stop the others. Restarts, pause and cancel work as for every agent step. A subagent gets no subagents and no
reminders. `show` lists it under its parent, and its session, tokens and cost count like any other. Example 24 shows all of it.

## Continuing sessions

A run can go on with the conversation of another one, also after that run ended:

```ts
await ctx.agent("answer", { agent: "clerk", session: "talk", continues: input.session, prompt: input.text, schema: Text });
```

`continues` is the number of a session, as `pi-workflows show <run-id>` lists it. The step's session starts as a copy: the agent
remembers everything said there, and the old session stays as it was, so several runs can go on from the same point. The option
counts for the step that creates the session. The step names the same agent. It keeps the old session's environment, except a
Docker workspace, which belongs to its own run: then the step must name an environment. A session that is working right now, or
does not exist, fails the step with the reason. A copy costs no space, and a chain of 400 of them took 10 ms more per run.
See example 26.

## Telegram

A bot that starts runs and hears replies. Its webhook is served by the host, and it posts what agents and workflows send:

```ts
const chat = defineWorkflow({
  name: "chat", version: 1, input: TelegramMessage,
  async run(ctx, message) {
    const answer = await ctx.agent("answer", {
      agent: message.agent ?? "operator", session: "chat", prompt: message.text, schema: obj({ text: str() }),
      ...(message.session === undefined ? {} : { continues: message.session }),
    });
    await ctx.send("reply", { via: bot, text: answer.text, session: "chat" });
    return answer;
  },
});
const bot: Telegram = telegram({
  path: "/hooks/telegram",
  token: () => process.env.TELEGRAM_TOKEN,
  secret: () => process.env.TELEGRAM_SECRET,
  allow: [123456789],   // the Telegram user IDs that may use it
  home: 123456789,      // where runs write that nobody asked for in Telegram; onlyHome: true ignores every other chat
  onMention: chat,
});
export default defineApp({ webhooks: [bot.webhook], agents: [defineAgent({ name: "operator", tools: [bot.sendMessage] })], … });
```

| What a person on the list does | What happens |
|---|---|
| Mentions the bot | A run of `onMention` starts, in a new session. Inside a reply, that message goes along as a quote |
| Replies to a message of a session at rest | A run of `onMention` starts and continues that session; a run that waits with `ctx.nextMessage` takes the reply itself |
| Replies while the agent works | The agent reads the reply after the tools it runs now, and before it may finish |
| Replies before the agent's next prompt went out | The reply goes along with that prompt |
| Presses a button of a question, or replies to it | The answer goes to the agent or workflow that waits (see "Asking a person") |
| Replies to a notice: a `ctx.send` without `session` | A run starts in a new session, with the notice as a quote |
| Writes anything else | Nothing, and nothing is stored. The same for everybody who is not on the list |

The bot reacts with 👀 to every mention and reply it has taken, as soon as it is stored, if the group allows reactions.

Several replies stay one conversation, also when they answer an older message. A reply whose run ends before the agent read it, for
example by a cancel, goes along with the next prompt or reply of that conversation. The workflow must pass on `session` as `continues`
and `agent` as shown, because a session keeps its agent. Agents write with the tool `send_message`, workflows with `ctx.send`; both answer
the message that asked for the run, or write to `home`. Runs carry the tags `asked-by` and `telegram`. The text is sent as it is,
without formatting. When a send step or its host stops at the moment of sending, a message can arrive twice.

One run can hold the whole conversation: `listens: true` on the agent step, and `ctx.nextMessage` after the answer. The reply comes back into
the same run and session, and waiting takes no slot and survives a restart. Replies that come before the wait are kept for it, and several
together become one message. Without `listens`, a reply in the moment between the answer and the wait starts a run of its own.

```ts
let prompt = message.text;
for (let n = 1; ; n++) {
  const answer = await ctx.agent(`answer-${n}`, { agent: "operator", session: "chat", prompt, schema, listens: true });
  await ctx.send(`reply-${n}`, { via: bot, text: answer.text, session: "chat" });
  const next = await ctx.nextMessage(`message-${n + 1}`, { session: "chat", timeoutMs: DAY });
  if (next.kind === "expired") return n;
  ctx.tag(next.value.tags);   // the next answer replies to this message
  prompt = next.value.text;
}
```

While it waits only for a next message, the run is shown as `idle`. A reply after the run has ended starts a new run, as in the table. Its copy keeps the session ID that the provider knows, so the provider can use
what it has cached. A run has at most 2,000 operations, so end such a loop after some number of messages. See example 30.

An answer can carry files from the agent's workspace, such as a Docker one. `files` names the field of the answer that lists them; `finish` refuses an
answer with a file that is missing, empty, larger than 50 MB or outside the workspace, and tells the agent why:

```ts
const REPORTS = { kind: "docker", image: "my-coder:1", workspace: "main" };
const answer = await ctx.agent("answer", {
  agent: "operator", session: "chat", prompt, environment: REPORTS, files: "files",
  schema: obj({ text: str({ minLength: 1 }), files: arr(str()) }),
});
await ctx.send("reply", { via: bot, text: answer.text, session: "chat", files: { from: REPORTS, paths: answer.files } });
```

Images and mp4 videos go as an album, everything else as documents. When a run has waited only for the next message for five minutes, its
containers stop; the next command starts them again, with the files in `/workspace`. `onUse: true` in the environment leaves Docker alone until a
tool needs it, so the agent can answer without it. See example 31.

An answer can also carry a **mini app**: a page that the agent wrote for this conversation, opened inside Telegram by a button under the message.

```ts
const answer = await ctx.agent("answer", {
  agent: "operator", session: "chat", prompt, environment: REPORTS, miniApp: "app",
  schema: obj({ text: str({ minLength: 1 }), app: opt(MiniApp) }),
});
await ctx.send("reply", { via: bot, text: answer.text, session: "chat", ...(answer.app && { miniApp: { from: REPORTS, ...answer.app } }) });
```

The page is one HTML file without internet, in a frame without cookies or access to this server. It has `window.app`: `send(data)` gives data back as the
person's next message, and `read(tool, input)` runs a tool that the agent's definition lists in `miniAppTools`; list only tools that read. Serve
`bot.appWebhooks` next to `bot.webhook`, and give BotFather `https://<your domain><webhook path>/app` as the address of the bot's main Mini App. Only people
in `allow` can open a page, for 30 days. See example 32.

An agent sees nothing of Telegram itself, so `message.text`, and every reply that joins it at work, is the message with its details:

```
<telegram_message conversation="continued" from="Ada" username="ada" chat="Team" chat_type="supergroup" sent="2027-01-01T09:30:00Z" message_id="12">
<replies_to from="you" sent="2027-01-01T09:28:10Z" message_id="11">
Two runs failed.
</replies_to>
<text>
why?
</text>
</telegram_message>
```

`conversation` is `new` for a mention and for a reply to a notice. `from="you"` is the bot. What Telegram does not give is left out, and `<` is
written `&lt;` in all that people wrote. Explain this form in the agent's instructions, and say that only its answer is posted:
`apps/crm/prompts/supervisor.md` does both.

Setting it up:

1. Create the bot with @BotFather. For mentions in groups, turn its privacy mode off (`/setprivacy`) or make it an admin.
2. Publish only the webhook's path. The API and the UI stay private. With Caddy: `handle /hooks/telegram { reverse_proxy 127.0.0.1:8787 }`
   and `handle { respond 404 }`.
3. Register the webhook once, with a secret of your own (letters, digits, `_` and `-`):

```sh
curl "https://api.telegram.org/bot$TELEGRAM_TOKEN/setWebhook" -d url=https://example.com/hooks/telegram \
  -d secret_token="$TELEGRAM_SECRET" -d 'allowed_updates=["message","callback_query"]'
```

While the host is down Telegram keeps messages for up to 24 hours. Another connection needs a webhook that returns the action
`reply`, and an object with `post` for `ctx.send` and `sendMessageTool`. See example 27.

## Asking a person

An agent with the tool `bot.ask` can ask the person its work is for, and workflow code asks with `ctx.ask`:

```ts
const answer = await ctx.ask("publish", { via: bot, question: "Publish version 3?", choices: ["yes", "no"], timeoutMs: DAY });
if (answer.kind === "value" && answer.value.choice === "yes") await ctx.step("publish", publish);
```

The choices become buttons. A person can also reply in their own words: `text` holds them, and `choice` is null unless they are one of
the choices. `by` says who answered, and only people on `allow` can. The first answer counts. Waiting costs nothing: the agent gives its
slot back, its time limit stands still, and restarts and pauses do not matter. A subagent can ask too, and then its parent gives its
slot back as well. Without `timeoutMs` a workflow waits until somebody answers; an agent always does. A reply to another message of a
waiting agent ends its question, and the agent reads that instead. See example 28.

## Management tools

An agent can look at the runs of its host and change them, if you give it the tools:

```ts
import { defineAgent, manageTools } from "pi-workflows";

defineAgent({ name: "manager", tools: [manageTools.listRuns, manageTools.readRun, manageTools.pauseRun, manageTools.resumeRun] });
```

There are `listWorkflows`, `listRuns`, `readRun`, `readSession`, `startRun`, `sendEvent`, `pauseRun`, `resumeRun`, `cancelRun`,
`retryRun`, `branchRun`, `listSchedules`, `pauseSchedule`, `resumeSchedule`, and for [settings](#settings) `listSettings`, `changeSetting`, `undoSetting`, `measureSetting`,
`measureWork`; `Object.values(manageTools)` is all of them. **The list is the permission:** a tool works on every run
of the database and asks nobody. Only the run the agent works in is safe from it: it cannot pause, resume, cancel or answer that
one, so it can neither lift your pause nor give the approval it waits for. Changes record `agent <name>, run <id>`.
A workflow with `peopleOnly: true` is one that agents may read, pause and cancel, but not start, answer, resume, retry or branch.
On a schedule it lets agents pause it, but not resume it.

A `description` in `defineWorkflow` tells such an agent what the workflow is for. Example 25 is a workflow you talk to:
`pi-workflows send <run-id> message-1 '{"text":"what failed today?"}'`, and the answers are notes in `pi-workflows events <run-id>`.

## Settings

Limits, models and thinking levels can live in the database, to be changed while the host runs. The app declares them:

```ts
import { defineAgent, defineSetting, ThinkingLevel } from "pi-workflows";

const model = defineSetting({ name: "writer.model", description: "The writer's model", schema: str(), default: "anthropic/claude-opus-5-6" });
const thinking = defineSetting({ name: "writer.thinking", description: "How hard it thinks", schema: ThinkingLevel, default: "low" });
const perHour = defineSetting({
  name: "forms.per-hour", description: "The most forms sent in an hour", schema: int({ minimum: 0 }), default: 4,
  agents: { schema: int({ minimum: 1, maximum: 8 }), waitMs: 6 * 3_600_000 },
});
defineAgent({ name: "writer", model, thinking });
defineApp({ settings: [model, thinking, perHour], /* … */ });
```

A setting stands in for an agent's `model`, `thinking` and `maxTurns`, for `defaultModel` and `limits.agents`, and for a schedule's `everyMs`,
`maxActive` and `groupLimit`. Your own code reads `perHour.get()`: in a poll, a tool or a `ctx.step`, not directly in a workflow, which
runs again from the top. A change counts from an agent's next step and a schedule's next tick. Never put a secret in a setting.

```
pi-workflows settings
pi-workflows settings set writer.model anthropic/claude-sonnet-5-6 --by ada
pi-workflows settings changes|measure|undo|reset|lock|unlock writer.model
```

**Agents** change settings with `manageTools.changeSetting`, and only those with an `agents` rule: within its schema, `waitMs` after the last
change, with a reason that is kept. They can take back an agent's last change at once, but never a person's. `lock` stops them. An agent that can
reach the HTTP API with the token is held by none of this. `measure` shows the work before and after a change: runs, failures, time, tokens
and cost, also per agent and model. Those are figures from whatever work came along; a few runs prove little. Example 29 shows it all.

## Pause and resume

A pause stops a run where it is, with its child runs and agent sessions, and a resume continues it from the same point:

```
pi-workflows pause <run-id> [--by NAME]
pi-workflows resume <run-id> [--by NAME]
pi-workflows schedules
pi-workflows schedules pause|resume <name> [--by NAME]
```

`POST /runs/:id/pause`, `POST /runs/:id/resume`, `GET /schedules` and `POST /schedules/:name/pause|resume` do the same, and
so do `host.runs` and `host.schedules`. `pi-workflows search --paused` lists what is paused.

What is running at the pause finishes and is stored: a model answer, a tool call, an inline step. After a running tool the
model may write one more answer. Everything after that waits, without an agent slot, also across restarts. No tool call or
prompt is repeated. Sleeps, event deadlines and reminders keep their clock, and what they lead to happens after the resume.
An event delivered meanwhile is kept. `cancel` ends a paused run for good. A paused schedule does not poll; the ticks it
missed become one tick at the resume.

An agent step's `timeoutMs` counts only while the step holds an agent slot and the host is up. For this the host writes
the time to `<database>.alive` every 5 seconds.

Two limits: a code mode script that waits for a held call stays in memory, so its own `timeout_ms` keeps running. A model
request that is being retried after a provider error is not held.

## Checkpoints, branching and workspace snapshots

A run that ended can be continued from a point as a new run, without changing the old one. Operations that completed
before that point are reused, not run or paid for again; agent sessions are forked as they were at that point.

```ts
await ctx.checkpoint("after-plan");                              // a named point
await ctx.checkpoint("after-code", { environment: REPO });       // the point plus a snapshot of that workspace
```

```
pi-workflows branch <run-id> --from <operation key | checkpoint> [--by NAME]
```

Also `POST /runs/:id/branch` and `host.runs.branch(id, { from, by })`. Only an ended top-level run can be branched. A
reused step does not run again, so its side effects (an email, a push) are not repeated, and they are not undone either.

**Workspace snapshots.** A run that used a workspace can only be branched after a directory checkpoint of that workspace
taken after its last reused use. The branch's fresh workspace is then restored before its first live operation, and the
app's `onRestore` runs. The app decides how each workspace is snapshotted:

```ts
openHost({
  // ...
  snapshots: {
    repo:     { method: "git", path: "/workspace", maxBytes: 200 * 1024 * 1024, onRestore: ["pnpm", "install"] },
    research: { method: "chunks", path: "/workspace", maxBytes: 200 * 1024 * 1024, exclude: ["node_modules"] },
  },
  snapshotRetention: { days: 30 },                                // the default
});
```

- `git` is for a repository root. Nothing is committed to your branch: a checkpoint is a hidden commit kept by
  `refs/pi/checkpoints/<execution>/<key>`. A restore brings back the files, the staged changes, `HEAD`, the branch and
  `origin` (without credentials). Ignored files (`node_modules`, `.env`) are left out unless listed in `forceInclude`.
  Checkpoint names must be valid git ref components.
- `chunks` is for any folder. Files are stored as content-addressed 4 MiB chunks, so unchanged files cost nothing on
  later checkpoints. `exclude` leaves out paths (`dir` or `dir/**`). Links, folders and the executable bit are kept.
- Only an environment kind with a fresh workspace per execution (Docker) can be snapshotted.

**Where the data is and how long it stays.** Everything is under `<database>.snapshots/`: `git/<workspace>.git`,
`chunks/`, and `catalog.json`, a readable copy of what is kept. An ended execution's data is kept for the window
(30 days), longer when pinned, and while a branch of it is still restoring. Running executions keep everything. A prune
runs when the host opens and once a day.

```
pi-workflows snapshots list
pi-workflows snapshots prune [--dry-run]
pi-workflows snapshots pin|unpin|drop <run-id>
```

`await ctx.discardSnapshots()` (for example after the merge step) removes the run's data as soon as it **completes**.
A failed or cancelled run keeps the window, because that is the run most likely to be branched. `show` prints "snapshot
data removed on <date> (<why>)", and a branch that needs removed data is refused with the same date and reason.

Run the examples (scripted model, no network; 15 also runs a Docker part when Docker and `node:24` are present):

```
node examples/13-branching.ts
node examples/14-reminders.ts
node examples/15-git-snapshots.ts
node examples/16-chunk-snapshots.ts
node examples/17-snapshot-retention.ts
node examples/18-tool-filters.ts
```

## Limits

- A container shares the Linux kernel: it protects from an agent's mistakes, not from a kernel exploit.
- `internet` is the default and reaches everything the Docker network reaches, usually the local network and services on
  the host too.
- Docker volumes have no size limit here.
- A read-only system means no `apt install`; tools belong in the image. With network `none`, `npx -y` cannot download.
- A host or remote MCP server is a way out of the sandbox.
- `mcp pull` does not see files copied into a workspace at run time, so such a server cannot be pulled before the run.
- `copyOut` lists with pi-env, which never lists `.git`; use a step for a repository copy.

Run the Docker and MCP example with a scripted model (it needs Docker and `node:24`; without them it says so and exits 0):

```
node examples/11-docker.ts
```
