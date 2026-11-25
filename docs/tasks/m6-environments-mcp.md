# M6: Docker environments and MCP servers

Read `AGENTS.md`, `docs/plan.md`, the "Durable 1.6.0 facts" of `docs/tasks/m1-core.md` and `docs/tasks/m3-agents.md`, this
file, then `src/engine/{environments,agents,agent-step,session-doc,steps,runs}.ts` and `src/host/*`. One task, one session.
Report: `docs/reviews/m6-coder.md` (at most 150 lines).

No tests of any kind. No real model call. New dependencies, exactly 1.6.0: `@earendil-works/pi-env`,
`@earendil-works/pi-mcp`. Docker is used only through the `docker` command line, with argument arrays, never a shell string.
Started on the owner's word (2026-11-25), after M5b's code.

## Why

An agent should edit files and run commands without reaching the host, its secrets or other runs, and use MCP servers.
The agent loop, the models, the credentials and SQLite stay on the host. Only files, commands and sandbox MCP servers are
inside the container.

```
agent loop ─► read/write/edit/bash ─► RemoteExecutionEnv ─┐
           └► mcp__* tools ─► MCP manager ─ stdio ────────┴► pi-env connection ─► docker exec -i <container> pi-env
                                          └ http ─► remote server, from the host
```

Tried on 2026-11-25 with 1.6.0, Docker 28.5.1 and a container without network or privileges: first command 51 ms, next 1 ms;
a timed out command and a dropped connection left no process; files stayed; no host variable was visible. `McpClient` over
`PipeTransport` and `openProcess()` connected, listed and called a tool in 55 ms, and left no process after closing.

## Decisions

| # | Decision |
|---|---|
| E1 | Docker only, on the host's own Docker. Gondolin and cloud sandboxes are out; a later kind needs no engine change. |
| E2 | A container belongs to one **workspace** of one execution. Agent sessions and steps of that execution that name the same workspace share it, also in child runs. Nothing is shared between executions. |
| E3 | The host decides images, network, limits and user. A workflow picks an image from the host's list and a workspace name, nothing else. No host folder and no Docker socket is ever mounted. |
| E4 | Network default `internet`; `none` per host definition. No domain allowlist (owner decision, 2026-11-25). |
| E5 | Containers get no secret. Publishing, pushing and CRM writes are `ctx.step` code on the host. |
| E6 | Containers are removed when the execution ends; the workspace volume is kept `keepDays` (default 7). |
| E7 | MCP tools are fixed in a **lock file** the owner pulls and can read, not discovered while agents run. Reason: Durable must know a tool after a crash before any server is connected, and a server must not be able to change what an agent is told. |
| E8 | A sandbox MCP server belongs to one session by default; `scope: "workspace"` shares it. A remote server's connection is shared by the host. |
| E9 | MCP credentials stay on the host: host functions read at connect time, or OAuth sign-in for `mcpHttp` (owner decision, 2026-11-25). OAuth tokens are in one file of the owner's, never in SQLite, the index or the lock file. |

I18 (new): an agent with a `docker` environment reaches only its own workspace, the network its host definition allows, and
the tools its definition lists. I16 and I17 also hold for MCP tools; I17 gets one exception, the OAuth file of E9. `docs/plan.md` gets I18, D2 without "No containers yet",
this milestone, and the MCP paragraph of "Not planned" replaced. The crm-research port becomes M7, not started.

## Part A: Docker environments

1. **The engine's side.** `EnvironmentDefinition` gets a scope and a lifecycle; `local` keeps working unchanged.
   - Scope: database id, execution id, session conversation. `create(reference, scope)`.
   - `released(executionId)`, called after an execution ends; `open(view)`, called once at host open; `close()`.
   - Optional `connection(reference, scope)`: a pi-env `Connection`, for MCP. A kind without it cannot run sandbox servers.
   - Nothing in `src/engine` names Docker.

2. **`dockerEnvironment(options)`** (`host/docker/`, one concept per file).

   ```ts
   environments: {
     docker: dockerEnvironment({
       images: ["node:24", "my-coder:1"],
       network: "internet",             // the default; or "none"
       memoryMb: 2048, cpus: 2, pids: 512, user: "1000:1000",
       maxContainers: 10, keepDays: 7,
     }),
   }
   environment: { kind: "docker", image: "my-coder:1", workspace: "main" }
   ```

   - An image not on the list, a workspace that is not `[a-z0-9-]{1,32}`, and the same workspace with another image are
     failed steps with a clear message. Images are never pulled while a run works: a missing one fails and names the
     `docker pull` to run. Docker not running is a failed step, not a failed host.
   - Run options: `--pull never`, `--init`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`, tmpfs for
     `/tmp` and `HOME` with sizes, memory with no extra swap, cpus, pids, the user, labels, no published ports. Network
     `none`, or a bridge network of its own for this container, so that containers cannot reach each other. Image entrypoints do
     not run. Only the workspace volume (`/workspace`, writable for the user) and the pi-env program of the image's
     architecture (read-only) are mounted.
   - Names come from database id, execution id and workspace, so the same container is found after a crash. Creating is
     idempotent: two sessions at once, or a crash between create and start, end with one running container. A found
     container is used only when its labels and its configuration (a hash label) match; a changed host definition replaces
     the container and keeps the volume.
   - One pi-env `Connection` per container and host, whose `command` function makes sure the container runs. So it starts
     at first use, and a stopped or removed container comes back at the next operation with its files.
   - `maxContainers` counts running containers of this database; more is a failed step that says so.
   - Work of an aborted or timed out step is stopped inside the container, not only its `docker exec`.

3. **End and cleanup.**
   - After an execution ends in any way, also by cancel, its containers and networks are removed; never before its last
     step and session stopped using them. Removing is background work: an error is reported and tried again at the next open.
   - At open: containers labelled with this database id whose execution ended or is unknown are removed; volumes older than
     `keepDays` after the end are removed. Nothing without our labels and this database id is ever touched.
   - A stop leaves containers of live executions running, so a restart finds them.
   - `pi-workflows workspaces [--json]` and `GET /workspaces`: execution, workspace, image, state, age, whether kept.
     `pi-workflows workspaces rm <execution>` and `DELETE /workspaces/:execution`, refused while the execution lives.

4. **Files in and out.** `StepInfo` gets `workspace(reference)`: a handle on the same container for host code.

   ```ts
   await ctx.step("checkout", async ({ workspace }) => {
     const w = await workspace({ kind: "docker", image: "my-coder:1", workspace: "main" });
     await w.copyIn("/Users/me/repo", "repo");
     const result = await w.exec(["git", "-C", "repo", "status"]);
   });
   ```

   - `exec(argv)` (bounded output, exit code), `readFile`, `writeFile`, `copyIn(hostPath, path)`, `copyOut(path, hostPath)`.
   - `copyOut` is written against a hostile workspace: regular files and directories only, no link followed on either
     side, no path outside `hostPath`, an existing target refused, at most 10,000 files and 256 MiB. `copyIn` does not
     follow links out of `hostPath`. Both use pi-env, not `docker cp`. Steps stay at least once: both are safe to repeat;
     a `copyOut` that was cut off leaves nothing under its final name.

## Part B: MCP

5. **Definitions** (`host/mcp/`).

   ```ts
   mcp: {
     lock: join(import.meta.dirname, "mcp.lock.json"),
     servers: {
       playwright: mcpStdio({ command: ["playwright-mcp"], environment: "docker", image: "my-coder:1" }),
       tickets:    mcpStdio({ command: ["node", "/srv/tickets.js"], environment: "host",
                              env: { TICKETS_KEY: () => process.env.TICKETS_KEY } }),
       crm:        mcpHttp({ url: "https://crm.example/mcp", headers: { authorization: () => `Bearer ${token()}` } }),
     },
   }
   defineAgent({ ..., mcp: { crm: ["search_leads"], playwright: "*" } })
   ```

   - `openHost` and `defineApp` take `mcp`. Server names `[a-z0-9_]{1,24}`. Unknown servers or tools in an agent, and tool
     name collisions, refuse to start.
   - `environment: "host"` must be written out: such a server is trusted host code. Its environment is the list `local`
     uses plus `env`. A `docker` server takes no function values in `env`, so a secret cannot be passed by accident.
   - `mcpHttp`: `https` only, except loopback. Redirects to another origin do not carry headers.

6. **The lock file.** `pi-workflows mcp pull <app file>` connects each server (sandbox servers in a throwaway container,
   removed afterwards), and writes name, description, input schema and annotations of each tool, sorted, atomically. It
   needs no running server and opens no database; it prints added, removed and changed tools. `openHost` reads only this
   file and connects nothing. A missing file, or a server missing in it, refuses to start and names the command.

7. **Tools.** One Durable extension `wf.mcp` with one tool per locked tool, named by `createMcpToolName`.
   - The conversation decides the instance: `api.conversationId` gives session and execution through `sessionOf`.
   - Every step configures the exact list, as I16 says: an agent's MCP tools are added to its own. A sandbox server on a
     session without a `docker` environment, or with another image than the server's, fails the step with a message.
   - Not replay-safe, whatever annotations a server claims: after a crash the model is told that the call was interrupted.
   - Arguments are checked against the locked schema. Before the first call on a connection, the server's list is compared
     with the lock; a missing or changed tool is an error result that names `mcp pull`.
   - Results through `pi-mcp`'s conversion, limited to its 20 KB; images pass as images; server errors are error results.
     Call timeout 60 s without progress (option), 10 minutes in all; the step's abort cancels the call.
   - Server text, names and errors are untrusted: bounded, and header or `env` values never appear in a result, report,
     event or the index.

8. **The manager.** Owns clients and processes; no durable state.
   - Starts an instance at the first call; concurrent calls share one start; a failed start is the call's error result and
     the next call tries again, not faster than once per second.
   - A sandbox instance ends with its session's or workspace's container, after 10 minutes without a call, and at host
     close. A remote or host instance ends after 10 minutes without a call and at host close. An idle end never cuts a
     call in progress.
   - A dead server or connection fails the calls in progress and is started again by the next call. Its memory is lost;
     the README says so.
   - Server requests: `ping` and `roots/list` (the workspace folder, sandbox servers only). Nothing else is offered.
   - Reports and `GET /info` show server, place, state and last error, without secrets.

9. **OAuth** (`host/mcp/oauth*.ts`), with `@earendil-works/pi-mcp/oauth`; nothing of the protocol is written here.

   ```ts
   mcp: {
     lock, authFile: join(homedir(), ".pi-workflows", "mcp-auth.json"),
     servers: { linear: mcpHttp({ url: "https://mcp.linear.app/mcp", oauth: {} }) },   // clientId, clientSecret: () => ..., scope
   }
   ```

   - `mcpHttp` takes `oauth` or an `authorization` header, not both. `authFile` is needed as soon as a server has `oauth`; it
     must be outside the workspaces and is never pi's `auth.json`. Created with mode 0600 in a 0700 folder; a file others
     can read refuses to start. Written atomically, entries by server name and URL: a changed URL is a new sign-in.
   - `pi-workflows mcp login <app file> <server>`: `listenForLoopbackSignIn`, prints the link, takes the callback or a pasted
     redirect URL, 5 minutes at most. `mcp logout` removes the entry. `mcp status` lists servers as signed in, expired or not
     signed in, without any token. All three open no database and work while `serve` runs; a login is picked up by the next
     call without a restart.
   - The store is `McpOAuthServerStore`: read at use, and `withRefreshLock` works across processes (`login` or `pull` beside
     `serve`), with a bounded wait and a lock that a killed process does not leave behind for good. Refreshing is pi-mcp's
     `createMcpAuthProvider`; two calls at once refresh once, and a rotated refresh token is stored before it is used.
   - Not signed in, refused or needing more scope: the call is an error result that names `mcp login <server>`, the host
     reports it once per state change, and `/info` shows it. No agent step starts a sign-in, opens a browser or waits for a
     person. Runs, `openHost` and the other servers are not affected. `mcp pull` says the same and leaves that server's
     locked tools as they are.
   - Tokens, codes, client secrets and links with codes never reach a result, report, event, document, index or log. The
     printed link goes to the terminal of `login` only.
   - Out: sign-in over HTTP or from the UI, several accounts per server, OAuth for stdio servers.

## Part C: records, examples, docs

10. The session document's `environment` and `tools` already record what a session had. `runs.sessions()`, the API, `show`
   and the UI show the workspace; no new UI screen. The local environment's behaviour does not change.
11. `examples/11-docker.ts` (scripted model, needs a local image, default `node:24`; without Docker or the image it says so
    and ends with exit code 0): two agents in one workspace, a second workspace that does not see the first's files, no host variable, a small MCP server copied in with `copyIn` and started in the container, a host MCP server,
    `copyOut` of a result, and cleanup. `examples/mcp-servers/*.mjs` are the small servers, without dependencies.
12. `README.md`: setting up Docker, the options, the lock file, what is lost at a crash, and the limits below.

## Out

Gondolin, Superserve, remote Docker, other runtimes, building images, domain allowlists, published ports and previews, disk
quotas, GPU, snapshots, MCP resources, prompts, sampling, elicitation, legacy SSE, servers found at run time,
`tool_search`, code mode, MCP settings in the UI, tests.

## Known limits, written in the README

- A container shares the Linux kernel: it protects from an agent's mistakes, not from a kernel exploit.
- `internet` is the default and reaches everything the Docker network reaches, usually the local network and services on the host too.
- Docker volumes have no size limit here.
- A read-only system means no `apt install`; tools belong in the image. With network `none`, `npx -y` cannot download.
- A host or remote MCP server is a way out of the sandbox: an agent without network can still send data through it.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09 and 11 run; without Docker everything but 11 and its kind is unchanged.
2. I1 to I17 still hold and I18 holds. The report names the code that keeps I18, and what happens when the process dies
   between any two actions of: create container, first use, execution end, cleanup, `copyOut`, MCP start, MCP call, token refresh.
3. The report shows, with commands, for a container: user, capabilities, mounts, network, limits, environment; and that no
   container, network or process of ours is left after example 11.
4. No `any`, no TODO, no tests, one concept per file, no other dependency.
5. The orchestrator checks with real Docker: kills at random moments, cancel during a command, two hosts with two databases,
   a hostile workspace for `copyOut`, a server that changes its tools, hangs, floods output or dies, and a loopback OAuth server: login, expiry, refresh by two
   processes at once, a refused refresh, logout.
