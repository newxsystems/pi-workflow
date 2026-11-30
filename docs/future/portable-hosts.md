# Portable hosts and sandboxes: future plan

> **STATUS: FUTURE. Not scheduled, not approved for implementation.**
> This is a direction for later work, written on 2026-11-30. No coder works from this file. When the owner decides
> to start, the decisions in §7 are written into `docs/plan.md` and each phase gets its own file in `docs/tasks/`.
> Until then, `docs/plan.md` wins wherever the two differ.

## 1. Goal

One framework for many kinds of agent work (customer support, coding, multi-agent research, and more), deployable on
more than one host (self-hosted Node, Cloudflare, later Vercel or others), with the sandbox an agent works in chosen by
the host and not by the workflow.

What differs between use cases is the environment, the tools and the triggers, not the engine:

| Use case | Workflow shape | Environment | Tools | Triggers |
|---|---|---|---|---|
| Customer support | triage → answer → `waitFor(human)` | none | host tools (ticketing, CRM) | helpdesk webhook |
| Coding | plan → code ⇄ review rounds | sandbox with git and a shell | shell, files, MCP | issue webhook, manual |
| Multi-agent research | parallel children → join | browser sandbox | MCP, host tools | schedule |

## 2. Principles

- **Target hosts, not other workflow engines.** Cloudflare Workflows, Vercel Workflow, Temporal and Inngest are durable
  engines themselves. Running on top of one stacks two replay engines and loses what Durable gives: agents resuming
  mid-session, finished agent calls never paid twice, the global agent limit (I7). Durable stays the engine everywhere;
  a host supplies storage, wake-ups, ingress and secrets.
- **Two hosts first: Node and Cloudflare.** The interfaces are drawn from what these two need. A third host is added
  only for a real deployment.
- **One sandbox protocol.** Every sandbox runs the pi-env daemon and gives back a byte stream; `RemoteExecutionEnv`
  with a pluggable `Connection` does the rest. Tool behaviour is identical everywhere.
- **Apps state needs, hosts pick providers.** Workflow and app code never names Docker, Cloudflare or any provider.

## 3. Target layout

```
apps/*            workflows + agents + tools + environment needs   (portable, no host code)
src/engine        Durable-based core                                (portable already)
src/host/core     registry, run ops, schedules, HTTP handler        (portable: Request → Response, async SQL)
src/hosts/node    file SQLite, timers, node:http, file secrets
src/hosts/cf      Durable Object storage, alarms, Worker fetch, CF secrets
src/sandboxes/*   docker, cf-container, later e2b / others          (each: start + Connection for pi-env)
```

## 4. Host contract

A host adapter provides four things and must keep the invariants of `docs/plan.md` §5, in particular I2, I5, I9–I11
and I14.

| Need | Node | Cloudflare | Later (for example Vercel) |
|---|---|---|---|
| Storage: one writer, atomic commits | `openNodeSqliteStorage(file)` + process lock | `openDurableObjectSqliteStorage(ctx.storage)`; one object is one writer | Durable's portable SQLite core over an async driver (for example libSQL) **plus a lease** so two invocations never drive one storage |
| Wake-ups | Durable's own timers | `onWake` + Durable Object alarm, `resume()` in `alarm()` | cron + queue calling `resume()` |
| Ingress | `node:http` around the core handler | Worker `fetch` → the object | route handler |
| Secrets | `auth.json`, MCP auth file | Wrangler secrets; refreshing OAuth tokens encrypted in object storage | platform env vars + a writable token store |

Further host-specific work:

- **Index (`index.sqlite`)**: moves from synchronous `node:sqlite` to the async SQL interface. On Cloudflare it is
  prefixed tables in the same object through `DurableObjectSqliteDatabase`, so it shares Durable's write queue.
- **UI**: built at deploy time and served as static assets, instead of esbuild in memory at start.
- **CLI**: stays an HTTP client, pointed at any host's URL.
- **MCP lock file**: a document in storage instead of a file.
- **The `local` environment** exists on the Node host only.

## 5. Sandbox contract

```ts
// Sketch only: names and shapes are settled in the phase's task file.
type SandboxProvider = {
  kind: string;                                        // "docker", "cf-container", ...
  start(need: EnvironmentNeed, id: string): Promise<Connection>; // runs the pi-env daemon, returns its stream
  stop(id: string): Promise<void>;
};
type EnvironmentNeed = { image: string; workspace: string; network: "none" | "egress" | { allow: string[] } };
```

- An app declares an `EnvironmentNeed`; the host's configuration maps it to a provider.
- Stdio MCP servers inside a sandbox go through `PipeTransport` over the same connection, as in M6.
- I16, I17 and I18 hold per provider. Each provider says how it enforces the network rule; one that cannot enforce a
  given rule refuses that need instead of ignoring it.

## 6. Phases

Each phase is a separate task file, coder and review, as in `docs/plan.md` §9.

1. **P1 Split the host.** `src/host` becomes `src/host/core` (portable: no `node:` imports, async SQL, a
   `Request → Response` handler) plus `src/hosts/node`. No change in behaviour; every example still runs.
2. **P2 Sandbox interface.** Introduce `SandboxProvider` and `EnvironmentNeed`; move the Docker kind onto it; the CRM
   app declares needs instead of a Docker reference.
3. **P3 Cloudflare host.** One SQLite-backed Durable Object for the whole host, alarms through `onWake`, Worker ingress,
   secrets, index in prefixed tables, static UI. Agents with host tools only.
4. **P4 Cloudflare Containers sandbox.** pi-env daemon in a container, a `Connection` to it, network rules through
   the container's egress controls. The CRM research workflows run on Cloudflare after this.
5. **P5 (only when needed)** another sandbox provider, then another host such as Vercel with a storage lease.

## 7. Owner decisions this would change

| Plan item | Today | Would become |
|---|---|---|
| D4 | One machine, one writer process, process lock | One writer per storage, enforced by the host (process lock, Durable Object, or lease) |
| D6 | `node:http` is enough | The core handler is `Request → Response`; `node:http` is the Node host's wrapper |
| D7 | No build step | No build step on Node; Cloudflare deploys through Wrangler's bundler |
| §1 not goals | Several machines | Several hosts (still one writer per storage) |
| §7 not planned | Remote Docker and other runtimes out of M6 | Sandbox providers behind one interface |
| I14 | A second process refuses to start | A second writer is refused by whatever the host uses to enforce one writer |
| I17 | Credentials from files on the host | Credentials from the host's secret store |

## 8. Open questions

- **One Durable Object or one per execution.** One object keeps I7, I9 and the M6c schedule limits unchanged but has a
  storage cap and one isolate; check the current Cloudflare limits against the M4 growth figures. One per execution
  needs a coordinator for slots, start keys and schedule limits.
- **Memory.** Large transcripts and images against Workers' memory limit.
- **Retention.** Rotation (from M4) becomes "a new storage", which may come sooner on Cloudflare.
- **Lease design** for hosts without a natural single writer, and how I14 is checked there.
- **Browser work.** Keep Chromium in the sandbox, or offer a host browser tool (for example Cloudflare Browser
  Rendering) as a separate capability.
