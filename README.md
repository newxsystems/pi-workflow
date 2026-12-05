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
