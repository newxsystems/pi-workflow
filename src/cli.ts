#!/usr/bin/env node
// The command line: `serve` opens an app file; every other command talks to that server over HTTP.
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type Message } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import type {
  DeliverResult,
  Execution,
  ExecutionRun,
  EventPage,
  ListResult,
  SessionsResult,
  StartResult,
} from "./engine/runs.ts";
import type {
  ExecutionPage,
  IndexInfo,
  SessionPage,
  AgentSummaryRow,
  StatusCounts,
  SummaryAnswer,
  SummaryRow,
} from "./index/search.ts";
import type { PauseInfo } from "./engine/pause.ts";
import type { ScheduleRow } from "./triggers/schedule-pause.ts";
import type { WorkspaceInfo } from "./engine/environments.ts";
import type { ToolFilterRecord } from "./engine/tool-filter.ts";
import { snapshotRemovalText } from "./engine/snapshots.ts";
import type { Measured, SettingChange, SettingMeasure, SettingRow } from "./engine/setting-changes.ts";
import type { SnapshotList, SnapshotPruneReport } from "./host/snapshot-retention.ts";
import { pullMcp } from "./host/mcp/pull.ts";
import { shownStatus } from "./engine/runs.ts";
import { loginMcp, logoutMcp, statusMcp } from "./host/mcp/login.ts";
import type { WorkflowEvent } from "./engine/events.ts";
import { errorText } from "./engine/bounds.ts";
import { isApp, type App } from "./host/app.ts";
import { openHost, type HostReport } from "./host/host.ts";
import { normalizePublicUrl, serveHttp, type HttpServer } from "./host/http.ts";
import type { WebhookDefinition } from "./triggers/webhook.ts";

const DEFAULT_URL = "http://127.0.0.1:8787";
const STOP_GRACE_MS = 10_000;
const REGISTER_BACKOFF_MS = [0, 3_000, 10_000, 30_000] as const;

const USAGE = `Usage:
  pi-workflows serve <app file>
  pi-workflows start <workflow> <key> [input-json] [--url URL] [--json]
  pi-workflows runs [--workflow NAME] [--status STATUS] [--limit N] [--cursor CURSOR] [--url URL] [--json]
  pi-workflows show <run-id> [--url URL] [--json]
  pi-workflows events <run-id> [--limit N] [--cursor CURSOR] [--url URL] [--json]
  pi-workflows cancel <run-id> [--url URL] [--json]
  pi-workflows pause <run-id> [--by NAME] [--url URL] [--json]
  pi-workflows resume <run-id> [--by NAME] [--url URL] [--json]
  pi-workflows schedules [--url URL] [--json]
  pi-workflows schedules pause|resume <name> [--by NAME] [--url URL] [--json]
  pi-workflows settings [--url URL] [--json]
  pi-workflows settings set <name> <value> [--by NAME] [--reason TEXT] [--url URL] [--json]
  pi-workflows settings reset|undo|lock|unlock <name> [--by NAME] [--reason TEXT] [--url URL] [--json]
  pi-workflows settings changes|measure <name> [--url URL] [--json]
  pi-workflows send <run-id> <key> <value-json> [--by NAME] [--url URL] [--json]
  pi-workflows search [--workflow NAME] [--version N] [--status STATUS] [--paused] [--tag KEY=VALUE]...
                     [--trigger KIND[:NAME]] [--start-key KEY] [--since TIME] [--until TIME]
                     [--limit N] [--cursor CURSOR] [--url URL] [--json]
  pi-workflows sessions <run-id> [--workflow NAME] [--agent NAME] [--model PROVIDER/MODEL]
                        [--since TIME] [--until TIME] [--limit N] [--cursor CURSOR] [--url URL] [--json]
  pi-workflows log <session-id> [--limit N] [--full] [--url URL] [--json]
  pi-workflows summary [--since TIME] [--until TIME] [--url URL] [--json]
  pi-workflows retry <run-id> [--by NAME] [--url URL] [--json]
  pi-workflows retry --failed [--workflow NAME] [--version N] [--tag KEY=VALUE]...
                     [--since TIME] [--until TIME] [--limit N] [--by NAME] [--dry-run] [--url URL] [--json]
  pi-workflows branch <run-id> --from <key> [--by NAME] [--url URL] [--json]
  pi-workflows snapshots list [--url URL] [--json]
  pi-workflows snapshots prune [--dry-run] [--url URL] [--json]
  pi-workflows snapshots pin|unpin|drop <run-id> [--url URL] [--json]
  pi-workflows info [--url URL] [--json]
  pi-workflows workspaces [--url URL] [--json]
  pi-workflows workspaces rm <execution> [--url URL] [--json]
  pi-workflows mcp pull <app file>
  pi-workflows mcp login <app file> <server>
  pi-workflows mcp logout <app file> <server>
  pi-workflows mcp status <app file>

The client commands read PI_WORKFLOWS_TOKEN; serve reads the token from the app file or that variable,
and PUBLIC_URL (when set) for the UI login link and automatic webhook registration.
Times are epoch milliseconds or ISO 8601.
Use -- before a JSON argument that starts with "-", for example: start note N-1 -- -5`;

type CommandValues = {
  readonly json: boolean;
  readonly full: boolean;
  readonly dryRun: boolean;
  readonly failed: boolean;
  readonly paused: boolean;
  readonly url?: string;
  readonly workflow?: string;
  readonly version?: string;
  readonly status?: string;
  readonly limit?: string;
  readonly cursor?: string;
  readonly by?: string;
  readonly reason?: string;
  readonly from?: string;
  readonly tags: readonly string[];
  readonly trigger?: string;
  readonly startKey?: string;
  readonly since?: string;
  readonly until?: string;
  readonly agent?: string;
  readonly model?: string;
};

type CommandLine = { readonly values: CommandValues; readonly positionals: string[] };

type ClientConfig = { readonly base: string; readonly token: string; readonly json: boolean };

type CancelAnswer = { readonly id: number; readonly status: string };

type PauseAnswer = { readonly result: string; readonly changed: boolean };

/** Runs one command line and answers the process exit code. */
async function run(argv: string[]): Promise<number> {
  if (argv.length === 0) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  let line: CommandLine;
  try {
    line = parseCommandLine(argv);
  } catch (error) {
    return fail(errorText(error));
  }
  const command = line.positionals[0];
  const args = line.positionals.slice(1);
  try {
    switch (command) {
      case "serve":
        await runServe(args);
        return 0;
      case "start":
        await commandStart(args, line.values);
        return 0;
      case "runs":
        await commandRuns(args, line.values);
        return 0;
      case "show":
        await commandShow(args, line.values);
        return 0;
      case "events":
        await commandEvents(args, line.values);
        return 0;
      case "cancel":
        await commandCancel(args, line.values);
        return 0;
      case "pause":
      case "resume":
        await commandPause(command, args, line.values);
        return 0;
      case "schedules":
        await commandSchedules(args, line.values);
        return 0;
      case "settings":
        await commandSettings(args, line.values);
        return 0;
      case "send":
        await commandSend(args, line.values);
        return 0;
      case "search":
        await commandSearch(args, line.values);
        return 0;
      case "sessions":
        await commandSessions(args, line.values);
        return 0;
      case "log":
        await commandLog(args, line.values);
        return 0;
      case "summary":
        await commandSummary(args, line.values);
        return 0;
      case "retry":
        await commandRetry(args, line.values);
        return 0;
      case "branch":
        await commandBranch(args, line.values);
        return 0;
      case "snapshots":
        await commandSnapshots(args, line.values);
        return 0;
      case "info":
        await commandInfo(args, line.values);
        return 0;
      case "workspaces":
        await commandWorkspaces(args, line.values);
        return 0;
      case "mcp":
        await commandMcp(args);
        return 0;
      default:
        throw new Error(`Unknown command "${String(command)}"`);
    }
  } catch (error) {
    return fail(errorText(error));
  }
}

function parseCommandLine(argv: string[]): CommandLine {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      full: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      failed: { type: "boolean", default: false },
      paused: { type: "boolean", default: false },
      url: { type: "string" },
      workflow: { type: "string" },
      version: { type: "string" },
      status: { type: "string" },
      limit: { type: "string" },
      cursor: { type: "string" },
      by: { type: "string" },
      reason: { type: "string" },
      from: { type: "string" },
      tag: { type: "string", multiple: true },
      trigger: { type: "string" },
      "start-key": { type: "string" },
      since: { type: "string" },
      until: { type: "string" },
      agent: { type: "string" },
      model: { type: "string" },
    },
  });
  return {
    values: {
      json: parsed.values.json,
      full: parsed.values.full,
      dryRun: parsed.values["dry-run"],
      failed: parsed.values.failed,
      paused: parsed.values.paused,
      tags: parsed.values.tag ?? [],
      ...(parsed.values.url === undefined ? {} : { url: parsed.values.url }),
      ...(parsed.values.workflow === undefined ? {} : { workflow: parsed.values.workflow }),
      ...(parsed.values.version === undefined ? {} : { version: parsed.values.version }),
      ...(parsed.values.status === undefined ? {} : { status: parsed.values.status }),
      ...(parsed.values.limit === undefined ? {} : { limit: parsed.values.limit }),
      ...(parsed.values.cursor === undefined ? {} : { cursor: parsed.values.cursor }),
      ...(parsed.values.by === undefined ? {} : { by: parsed.values.by }),
      ...(parsed.values.from === undefined ? {} : { from: parsed.values.from }),
      ...(parsed.values.trigger === undefined ? {} : { trigger: parsed.values.trigger }),
      ...(parsed.values["start-key"] === undefined ? {} : { startKey: parsed.values["start-key"] }),
      ...(parsed.values.since === undefined ? {} : { since: parsed.values.since }),
      ...(parsed.values.until === undefined ? {} : { until: parsed.values.until }),
      ...(parsed.values.agent === undefined ? {} : { agent: parsed.values.agent }),
      ...(parsed.values.model === undefined ? {} : { model: parsed.values.model }),
    },
    positionals: parsed.positionals,
  };
}

/** `serve` runs to completion, then exits itself so an app's leftover timer or socket cannot keep it alive. */
async function runServe(args: string[]): Promise<never> {
  let code = 0;
  try {
    await serveApp(args);
  } catch (error) {
    fail(errorText(error));
    code = 1;
  }
  return await exitAfterFlush(code);
}

/** Waits for queued stdout and stderr writes, then exits with `code`. */
function exitAfterFlush(code: number): Promise<never> {
  process.exitCode = code;
  return new Promise<never>(() => {
    process.stdout.write("", () => {
      process.stderr.write("", () => process.exit(code));
    });
  });
}

function fail(message: string): number {
  process.stderr.write(`${oneLine(message)}\n`);
  return 1;
}

/** `serve`: open the app's host and HTTP server, and stop cleanly on the first SIGINT or SIGTERM. */
async function serveApp(args: string[]): Promise<void> {
  if (args.length !== 1) throw new Error("serve needs exactly one app file");
  let signalCount = 0;
  let stop = (): void => {};
  const stopped = new Promise<void>((resolveStop) => {
    stop = resolveStop;
  });
  const registerController = new AbortController();
  const onSignal = (): void => {
    signalCount++;
    if (signalCount > 1) process.exit(1);
    registerController.abort();
    stop();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const app = await loadApp(args[0] ?? "");
    const token = resolveToken(app.http.token);
    const publicUrl = resolvePublicUrl(app.http.publicUrl);
    const host = await openHost({
      database: app.database,
      workflows: [...app.workflows],
      agents: [...app.agents],
      environments: { ...app.environments },
      ...(app.mcp === undefined ? {} : { mcp: app.mcp }),
      ...(app.codemode === undefined ? {} : { codemode: app.codemode }),
      schedules: [...app.schedules],
      settings: [...app.settings],
      models: app.models,
      defaultModel: app.defaultModel,
      limits: app.limits,
      onReport: (report) => process.stderr.write(`${reportLine(report, token)}\n`),
    });
    let api: HttpServer | undefined;
    try {
      // A signal that arrived during opening stops here, after the host opened and before the server listens.
      if (signalCount === 0) {
        api = await serveHttp(host, {
          port: app.http.port,
          ...(app.http.hostname === undefined ? {} : { hostname: app.http.hostname }),
          ...(publicUrl === undefined ? {} : { publicUrl }),
          token,
          webhooks: [...app.webhooks],
          routes: [...app.routes],
          ...(app.ui === undefined ? {} : { ui: app.ui }),
        });
        process.stdout.write(`Listening on ${api.url}\n`);
        if (api.loginUrl !== undefined) process.stdout.write(`UI login: ${api.loginUrl}\n`);
        if (publicUrl !== undefined) registerWebhooks(app.webhooks, publicUrl, registerController.signal);
      }
      // A signal that arrived while the server was opening stops here; a later one resolves `stopped`.
      if (signalCount === 0) await stopped;
    } finally {
      registerController.abort();
      try {
        if (api !== undefined) await api.close({ graceMs: STOP_GRACE_MS });
      } finally {
        await host.close();
      }
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

/** Loads the one allowed dynamic import and takes the default export `defineApp` returned. */
async function loadApp(file: string): Promise<App> {
  const path = resolve(file);
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Error(`Could not load app file ${path}: ${errorText(error)}`);
  }
  if (typeof loaded !== "object" || loaded === null) {
    throw new Error(`The app file ${path} must export default defineApp({...})`);
  }
  const exported = (loaded as { default?: unknown }).default; // a module namespace read as data
  if (!isApp(exported)) {
    throw new Error(`The app file ${path} must export default defineApp({...})`);
  }
  return exported;
}

/** The token from the app, else PI_WORKFLOWS_TOKEN; an absent token is an error that names neither. */
function resolveToken(defined: string | undefined): string {
  if (defined !== undefined && defined !== "") return defined;
  const environment = process.env.PI_WORKFLOWS_TOKEN;
  if (environment !== undefined && environment !== "") return environment;
  throw new Error("serve needs an API token: set http.token in the app file or PI_WORKFLOWS_TOKEN");
}

/** The external base URL from the app, else PUBLIC_URL; empty means unset. */
function resolvePublicUrl(defined: string | undefined): string | undefined {
  const chosen = defined !== undefined && defined.trim() !== "" ? defined : process.env["PUBLIC_URL"];
  const raw = (chosen ?? "").trim();
  return raw === "" ? undefined : normalizePublicUrl(raw);
}

/** Calls each webhook's startup registration hook in the background, retrying brief startup failures until shutdown. */
function registerWebhooks(webhooks: readonly WebhookDefinition[], publicUrl: string, signal: AbortSignal): void {
  for (const webhook of webhooks) {
    if (webhook.register === undefined) continue;
    const register = webhook.register;
    const target = `${publicUrl}${webhook.path}`;
    void (async () => {
      for (const [attempt, waitMs] of REGISTER_BACKOFF_MS.entries()) {
        if (signal.aborted) return;
        if (waitMs > 0) {
          try {
            await delay(waitMs, undefined, { signal });
          } catch {
            return;
          }
        }
        try {
          await register(target, signal);
          process.stdout.write(`Webhook registered: ${target}\n`);
          return;
        } catch (error) {
          if (signal.aborted) return;
          if (attempt === REGISTER_BACKOFF_MS.length - 1) {
            process.stderr.write(`Webhook registration failed (${target}): ${oneLine(errorText(error))}\n`);
          }
        }
      }
    })();
  }
}

async function commandStart(args: string[], values: CommandValues): Promise<void> {
  if (args.length < 2 || args.length > 3) throw new Error("start needs a workflow, a key and optional input JSON");
  const workflow = args[0] ?? "";
  const key = args[1] ?? "";
  const inputText = args[2];
  const input = inputText === undefined ? {} : parseJsonArgument(inputText, "input");
  const client = clientConfig(values);
  const text = await request(client, "POST", "runs", { workflow, key, input });
  writeAnswer(client, text, (body) => startText(asStart(body)));
}

async function commandRuns(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 0) throw new Error("runs takes only its options");
  const client = clientConfig(values);
  const query = queryText([
    ["workflow", values.workflow],
    ["status", values.status],
    ["limit", values.limit],
    ["cursor", values.cursor],
  ]);
  const text = await request(client, "GET", `runs${query}`);
  writeAnswer(client, text, (body) => runsText(asList(body)));
}

/** `snapshots list`, `snapshots prune [--dry-run]` and `snapshots pin|unpin|drop <run-id>`. */
async function commandSnapshots(args: string[], values: CommandValues): Promise<void> {
  const action = args[0];
  const client = clientConfig(values);
  if (action === "list" && args.length === 1) {
    const text = await request(client, "GET", "snapshots");
    writeAnswer(client, text, (body) => snapshotsText(asSnapshotList(body)));
    return;
  }
  if (action === "prune" && args.length === 1) {
    const text = await request(client, "POST", "snapshots/prune", { dryRun: values.dryRun });
    writeAnswer(client, text, (body) => pruneText(asPruneReport(body)));
    return;
  }
  if ((action === "pin" || action === "unpin" || action === "drop") && args.length === 2) {
    const id = encodeURIComponent(args[1] ?? "");
    const text = await request(client, "POST", `runs/${id}/snapshots/${action}`, {});
    writeAnswer(client, text, (body) => snapshotAnswerText(action, id, body));
    return;
  }
  throw new Error("snapshots needs list, prune [--dry-run], pin <run-id>, unpin <run-id> or drop <run-id>");
}

async function commandShow(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error("show needs one run ID");
  const client = clientConfig(values);
  const id = encodeURIComponent(args[0] ?? "");
  const text = await request(client, "GET", `runs/${id}`);
  const sessionText = await request(client, "GET", `runs/${id}/sessions`);
  const execution = asExecution(parseServerJson(text));
  const sessions = asSessions(parseServerJson(sessionText));
  if (client.json) {
    writeJson(JSON.stringify({ execution, sessions }));
    return;
  }
  process.stdout.write(`${showText(execution, sessions)}\n`);
}

async function commandSearch(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 0) throw new Error("search takes only its options");
  const client = clientConfig(values);
  const query = searchQuery(
    [
      ["workflow", values.workflow],
      ["version", values.version],
      ["status", values.status],
      ["paused", values.paused ? "true" : undefined],
      ["trigger", values.trigger],
      ["startKey", values.startKey],
      ["since", values.since],
      ["until", values.until],
      ["limit", values.limit],
      ["cursor", values.cursor],
    ],
    values.tags,
  );
  const text = await request(client, "GET", `executions${query}`);
  writeAnswer(client, text, (body) => executionsText(asExecutionPage(body)));
}

async function commandSessions(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error("sessions needs one run ID");
  const client = clientConfig(values);
  const query = queryText([
    ["execution", args[0]],
    ["workflow", values.workflow],
    ["agent", values.agent],
    ["model", values.model],
    ["since", values.since],
    ["until", values.until],
    ["limit", values.limit],
    ["cursor", values.cursor],
  ]);
  const text = await request(client, "GET", `sessions${query}`);
  writeAnswer(client, text, (body) => sessionsText(asSessionPage(body)));
}

async function commandLog(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error("log needs one session ID");
  const client = clientConfig(values);
  const entries: EntryRecord[] = [];
  let cursor: string | undefined = values.cursor;
  do {
    const query = queryText([
      ["limit", values.limit],
      ["cursor", cursor],
    ]);
    const text = await request(client, "GET", `sessions/${encodeURIComponent(args[0] ?? "")}/transcript${query}`);
    const page = asTranscript(parseServerJson(text));
    entries.push(...page.entries);
    cursor = page.cursor;
  } while (cursor !== undefined);
  if (client.json) {
    writeJson(JSON.stringify({ entries }));
    return;
  }
  process.stdout.write(`${logText(entries, values.full)}\n`);
}

async function commandSummary(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 0) throw new Error("summary takes only its options");
  const client = clientConfig(values);
  const query = queryText([
    ["since", values.since],
    ["until", values.until],
  ]);
  const text = await request(client, "GET", `summary${query}`);
  writeAnswer(client, text, (body) => summaryText(asSummary(body)));
}

async function commandRetry(args: string[], values: CommandValues): Promise<void> {
  if (values.failed) {
    if (args.length !== 0) throw new Error("retry --failed takes no run ID");
    await commandRetryFailed(values);
    return;
  }
  if (args.length !== 1) throw new Error("retry needs one run ID (or --failed)");
  const client = clientConfig(values);
  const body = values.by === undefined ? {} : { by: values.by };
  const text = await request(
    client,
    "POST",
    `runs/${encodeURIComponent(args[0] ?? "")}/retry`,
    body,
  );
  writeAnswer(client, text, (answer) => retryText(asRetry(answer)));
}

/** Retries every un-retried failed execution matching the filter flags; `--dry-run` only lists them. */
async function commandRetryFailed(values: CommandValues): Promise<void> {
  const client = clientConfig(values);
  const max = parseOptionalLimit(values.limit);
  const candidates: ExecutionPage["executions"] = [];
  let cursor: string | undefined;
  do {
    const query = searchQuery(
      [
        ["workflow", values.workflow],
        ["version", values.version],
        ["status", "failed"],
        ["since", values.since],
        ["until", values.until],
        ["limit", "100"],
        ["cursor", cursor],
      ],
      values.tags,
    );
    const page = asExecutionPage(parseServerJson(await request(client, "GET", `executions${query}`)));
    for (const row of page.executions) {
      if (row.retriedBy !== null) continue;
      candidates.push(row);
      if (max !== undefined && candidates.length >= max) break;
    }
    if (max !== undefined && candidates.length >= max) break;
    cursor = page.cursor;
  } while (cursor !== undefined);

  if (values.dryRun) {
    const list = candidates.map((row) => ({
      id: row.id,
      workflow: row.workflow,
      version: row.version,
      startKey: row.startKey,
    }));
    if (client.json) {
      writeJson(JSON.stringify({ dryRun: true, runs: list }));
      return;
    }
    const lines = [`dry run: would retry ${list.length} failed execution(s)`];
    for (const row of list) lines.push(`  run ${safe(row.id)} ${safe(row.workflow)}@${safe(row.version)} key=${safe(row.startKey)}`);
    process.stdout.write(`${lines.join("\n")}\n`);
    return;
  }

  const body = values.by === undefined ? {} : { by: values.by };
  const retried: { source: number; id: number; started: boolean }[] = [];
  const failed: { source: number; error: string }[] = [];
  for (const row of candidates) {
    try {
      const answer = asRetry(parseServerJson(await request(client, "POST", `runs/${String(row.id)}/retry`, body)));
      retried.push({ source: row.id, id: answer.id, started: answer.started });
    } catch (error) {
      failed.push({ source: row.id, error: errorText(error) });
    }
  }
  if (client.json) {
    writeJson(JSON.stringify({ retried, failed }));
  } else {
    const lines = [`retried ${retried.length} failed execution(s)`];
    for (const entry of retried) {
      lines.push(`  ${safe(entry.source)} -> run ${safe(entry.id)} ${entry.started ? "started" : "already started"}`);
    }
    for (const entry of failed) {
      lines.push(`  ${safe(entry.source)} failed: ${safe(entry.error)}`);
    }
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  if (failed.length > 0) throw new Error(`${failed.length} retry request(s) failed`);
}

function parseOptionalLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`Invalid limit "${raw}"`);
  return parsed;
}

async function commandBranch(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error("branch needs one run ID");
  if (values.from === undefined || values.from === "") throw new Error("branch needs --from with the operation key");
  const client = clientConfig(values);
  const body = { from: values.from, ...(values.by === undefined ? {} : { by: values.by }) };
  const text = await request(
    client,
    "POST",
    `runs/${encodeURIComponent(args[0] ?? "")}/branch`,
    body,
  );
  writeAnswer(client, text, (answer) => retryText(asRetry(answer)));
}

async function commandInfo(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 0) throw new Error("info takes only its options");
  const client = clientConfig(values);
  const text = await request(client, "GET", "info");
  writeAnswer(client, text, (body) => infoText(asInfo(body)));
}

async function commandWorkspaces(args: string[], values: CommandValues): Promise<void> {
  const client = clientConfig(values);
  if (args[0] === "rm") {
    if (args.length !== 2) throw new Error("workspaces rm needs one execution ID");
    const id = Number(args[1]);
    if (!Number.isInteger(id) || id <= 0) throw new Error(`Invalid execution ID "${String(args[1])}"`);
    const text = await request(client, "DELETE", `workspaces/${String(id)}`);
    writeAnswer(client, text, (body) => {
      const answer = body as { execution: number; result: string };
      return `execution ${safe(answer.execution)} workspaces ${safe(answer.result)}`;
    });
    return;
  }
  if (args.length !== 0) throw new Error("workspaces takes only rm or its options");
  const text = await request(client, "GET", "workspaces");
  writeAnswer(client, text, (body) => workspacesText(asWorkspaces(body)));
}

async function commandMcp(args: string[]): Promise<void> {
  const [command, file, server] = args;
  if (command === undefined || file === undefined) {
    throw new Error("mcp needs pull, login, logout or status and an app file");
  }
  if (command !== "pull" && command !== "login" && command !== "logout" && command !== "status") {
    throw new Error(`Unknown mcp command "${command}"`);
  }
  const app = await loadApp(file);
  if (command === "pull") {
    if (server !== undefined) throw new Error("mcp pull takes one app file");
    const result = await pullMcp(app);
    if (result.failed > 0 && result.pulled === 0) throw new Error("No MCP server could be pulled");
    return;
  }
  if (command === "status") {
    await statusMcp(app);
    return;
  }
  if (server === undefined) throw new Error(`mcp ${command} needs a server name`);
  if (command === "login") await loginMcp(app, server);
  else await logoutMcp(app, server);
}

async function commandEvents(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error("events needs one run ID");
  const client = clientConfig(values);
  const query = queryText([
    ["limit", values.limit],
    ["cursor", values.cursor],
  ]);
  const text = await request(client, "GET", `runs/${encodeURIComponent(args[0] ?? "")}/events${query}`);
  writeAnswer(client, text, (body) => eventsText(asEvents(body)));
}

async function commandCancel(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error("cancel needs one run ID");
  const client = clientConfig(values);
  const text = await request(client, "POST", `runs/${encodeURIComponent(args[0] ?? "")}/cancel`);
  writeAnswer(client, text, (body) => cancelText(asCancel(body)));
}

async function commandPause(action: "pause" | "resume", args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error(`${action} needs one run ID`);
  const id = args[0] ?? "";
  await sendPause(values, `runs/${encodeURIComponent(id)}/${action}`, `run ${id}`);
}

/** `schedules` lists them; `schedules pause|resume <name>` changes one. */
async function commandSettings(args: string[], values: CommandValues): Promise<void> {
  const [action, name, value] = args;
  const client = clientConfig(values);
  if (action === undefined) {
    const text = await request(client, "GET", "settings");
    writeAnswer(client, text, (body) => asSettings(body).settings.map(settingText).join("\n") || "no settings");
    return;
  }
  if (name === undefined || args.length !== (action === "set" ? 3 : 2)) {
    throw new Error("settings needs nothing, or set <name> <value>, or reset, undo, lock, unlock, changes or measure with a <name>");
  }
  const path = `settings/${encodeURIComponent(name)}/${action}`;
  if (action === "changes") {
    const text = await request(client, "GET", path);
    // the server this CLI talks to writes this shape
    writeAnswer(client, text, (body) => (body as { changes: SettingChange[] }).changes.map(changeText).join("\n") || "no changes");
    return;
  }
  if (action === "measure") {
    const text = await request(client, "GET", path);
    // the server this CLI talks to writes this shape
    writeAnswer(client, text, (body) => measuredText((body as { measure: SettingMeasure | null }).measure));
    return;
  }
  if (!["set", "reset", "undo", "lock", "unlock"].includes(action)) throw new Error(`settings has no action "${action}"`);
  const body = {
    ...(action === "set" ? { value: settingValue(value ?? "") } : {}),
    ...(values.by === undefined ? {} : { by: values.by }),
    ...(values.reason === undefined ? {} : { reason: values.reason }),
  };
  const text = await request(client, "POST", path, body);
  writeAnswer(client, text, (row) => settingText(row as SettingRow)); // the server this CLI talks to writes this shape
}

/** JSON, or else the text itself, so that a model or a word needs no quotes. */
function settingValue(text: string): JsonValue {
  try {
    return JSON.parse(text) as JsonValue; // JSON.parse only returns JSON values
  } catch {
    return text;
  }
}

async function commandSchedules(args: string[], values: CommandValues): Promise<void> {
  const [action, name] = args;
  if (action === undefined) {
    const client = clientConfig(values);
    const text = await request(client, "GET", "schedules");
    writeAnswer(client, text, (body) => schedulesText(asSchedules(body)));
    return;
  }
  if ((action !== "pause" && action !== "resume") || name === undefined || args.length !== 2) {
    throw new Error("schedules needs nothing, or pause <name> or resume <name>");
  }
  await sendPause(values, `schedules/${encodeURIComponent(name)}/${action}`, `schedule ${name}`);
}

async function sendPause(values: CommandValues, path: string, what: string): Promise<void> {
  const client = clientConfig(values);
  const text = await request(client, "POST", path, values.by === undefined ? {} : { by: values.by });
  writeAnswer(client, text, (body) => {
    const answer = asPause(body);
    return `${safe(what)} ${answer.changed ? "" : "already "}${safe(answer.result)}`;
  });
}

async function commandSend(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 3) throw new Error("send needs a run ID, an event key and a JSON value");
  const client = clientConfig(values);
  const value = parseJsonArgument(args[2] ?? "", "value");
  const body = { value, ...(values.by === undefined ? {} : { by: values.by }) };
  const text = await request(
    client,
    "POST",
    `runs/${encodeURIComponent(args[0] ?? "")}/events/${encodeURIComponent(args[1] ?? "")}`,
    body,
  );
  const result = asDeliver(parseServerJson(text));
  if (result.result !== "delivered" && result.result !== "duplicate") {
    if (client.json) writeJson(text);
    throw new Error(deliverText(result));
  }
  writeAnswer(client, text, () => deliverText(result));
}

type WorkspacesAnswer = { workspaces: WorkspaceInfo[] };

function asWorkspaces(value: unknown): WorkspacesAnswer {
  return value as WorkspacesAnswer; // the server this CLI talks to writes this shape
}

function workspacesText(answer: WorkspacesAnswer): string {
  const lines = answer.workspaces.map(
    (workspace) =>
      `${safe(workspace.executionId)} ${safe(workspace.workspace)} image=${safe(workspace.image)} ` +
      `state=${safe(workspace.state)} age=${safe(Math.round(workspace.ageMs / 1000))}s kept=${workspace.kept ? "yes" : "no"}`,
  );
  return lines.length === 0 ? "no workspaces" : lines.join("\n");
}

function clientConfig(values: CommandValues): ClientConfig {
  const baseText = values.url ?? DEFAULT_URL;
  let parsed: URL;
  try {
    parsed = new URL(baseText);
  } catch {
    throw new Error(`Invalid server URL "${baseText}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`The server URL must be http or https, not ${parsed.protocol}`);
  }
  const token = process.env.PI_WORKFLOWS_TOKEN;
  if (token === undefined || token === "") {
    throw new Error("Set PI_WORKFLOWS_TOKEN to the running server's API token");
  }
  return {
    base: parsed.href.endsWith("/") ? parsed.href : `${parsed.href}/`,
    token,
    json: values.json,
  };
}

/** One HTTP request; a refused connection and a non-2xx answer both become an error without a stack. */
async function request(client: ClientConfig, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<string> {
  let response: Response;
  try {
    response = await fetch(new URL(path, client.base), {
      method,
      headers: {
        authorization: `Bearer ${client.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(`Could not reach ${client.base}: ${errorText(error)}`);
  }
  const text = await response.text();
  if (!response.ok) {
    throw new Error(errorAnswer(response.status, text));
  }
  return text;
}

function errorAnswer(status: number, text: string): string {
  const fallback = `The server answered HTTP ${status}`;
  try {
    const body = JSON.parse(text) as unknown; // a server error body is JSON data
    if (typeof body === "object" && body !== null) {
      const problem = (body as { error?: unknown }).error; // read as data
      if (typeof problem === "string" && problem !== "") return `The server answered HTTP ${status}: ${problem}`;
    }
  } catch {
    // A non-JSON error body still gets the status line.
  }
  return fallback;
}

/** `--json` prints the server's own JSON; plain output goes through guards for terminal control characters. */
function writeAnswer(client: ClientConfig, text: string, plain: (body: unknown) => string): void {
  if (client.json) {
    writeJson(text);
    return;
  }
  process.stdout.write(`${plain(parseServerJson(text))}\n`);
}

function writeJson(text: string): void {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

function parseServerJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown; // the server's JSON answer
  } catch {
    throw new Error("The server answered with text that is not JSON");
  }
}

function asStart(value: unknown): StartResult {
  return value as StartResult; // the server this CLI talks to writes this shape
}

function asList(value: unknown): ListResult {
  return value as ListResult; // the server this CLI talks to writes this shape
}

function asExecutionPage(value: unknown): ExecutionPage {
  return value as ExecutionPage; // the server this CLI talks to writes this shape
}

function asSessionPage(value: unknown): SessionPage {
  return value as SessionPage; // the server this CLI talks to writes this shape
}

function asSummary(value: unknown): SummaryAnswer {
  return value as SummaryAnswer; // the server this CLI talks to writes this shape
}

type McpInfo = { server: string; place: string; state: string; lastError: string | null };
type InfoAnswer = IndexInfo & { mcp?: McpInfo[] };

function asInfo(value: unknown): InfoAnswer {
  return value as InfoAnswer; // the server this CLI talks to writes this shape
}

function asSessions(value: unknown): SessionsResult {
  return value as SessionsResult; // the server this CLI talks to writes this shape
}

type Transcript = { entries: EntryRecord[]; cursor?: string };

function asTranscript(value: unknown): Transcript {
  return value as Transcript; // the server this CLI talks to writes this shape
}

type RetryAnswer = { id: number; started: boolean };

function asRetry(value: unknown): RetryAnswer {
  return value as RetryAnswer; // the server this CLI talks to writes this shape
}

function asExecution(value: unknown): Execution {
  return value as Execution; // the server this CLI talks to writes this shape
}

function asEvents(value: unknown): EventPage {
  return value as EventPage; // the server this CLI talks to writes this shape
}

function asCancel(value: unknown): CancelAnswer {
  return value as CancelAnswer; // the server this CLI talks to writes this shape
}

function asPause(value: unknown): PauseAnswer {
  return value as PauseAnswer; // the server this CLI talks to writes this shape
}

function asSettings(value: unknown): { settings: SettingRow[] } {
  return value as { settings: SettingRow[] }; // the server this CLI talks to writes this shape
}

function asSchedules(value: unknown): { schedules: ScheduleRow[] } {
  return value as { schedules: ScheduleRow[] }; // the server this CLI talks to writes this shape
}

function asDeliver(value: unknown): DeliverResult {
  return value as DeliverResult; // the server this CLI talks to writes this shape
}

function asSnapshotList(value: unknown): SnapshotList {
  return value as SnapshotList; // the server this CLI talks to writes this shape
}

function asPruneReport(value: unknown): SnapshotPruneReport {
  return value as SnapshotPruneReport; // the server this CLI talks to writes this shape
}

function snapshotsText(list: SnapshotList): string {
  const lines = [`retention ${list.retentionDays} days, generated ${isoTime(list.generatedAt)}`];
  for (const execution of list.executions) {
    const state =
      execution.removedAt === null
        ? execution.pinned
          ? "pinned"
          : execution.removalAt === null
            ? "kept"
            : `removal-at=${isoTime(execution.removalAt)}`
        : snapshotRemovalText({
            pinned: execution.pinned,
            pendingRestores: {},
            removalPending: null,
            removedAt: execution.removedAt,
            removedWhy: execution.removedWhy,
          });
    lines.push(
      `${safe(execution.execution)} ${safe(execution.status)} ${safe(execution.workflow)}@${safe(execution.version)} ` +
        `bytes=${execution.bytes} ended=${isoTime(execution.endedAt ?? undefined)} ${safe(state)}`,
    );
    for (const workspace of execution.workspaces) {
      const checkpoints = workspace.checkpoints.map((checkpoint) => checkpoint.key).join(", ");
      lines.push(
        `  ${safe(workspace.workspace)} bytes=${workspace.bytes} checkpoints=[${safe(checkpoints)}] ` +
          `methods=[${safe([...new Set(workspace.checkpoints.map((checkpoint) => checkpoint.method))].join(", "))}]`,
      );
    }
  }
  if (lines.length === 1) lines.push("no snapshot data");
  return lines.join("\n");
}

function pruneText(report: SnapshotPruneReport): string {
  const verb = report.dryRun ? "would remove" : "removed";
  const lines = [
    `${report.dryRun ? "dry run: " : ""}${verb} ${report.removed.length} execution(s), ${report.bytes} bytes`,
  ];
  for (const removed of report.removed) {
    lines.push(`  ${safe(removed.execution)} ${safe(removed.why)} bytes=${removed.bytes}`);
  }
  for (const kept of report.kept) {
    lines.push(`  kept ${safe(kept.execution)} removal-at=${isoTime(kept.removalAt)}`);
  }
  return lines.join("\n");
}

function snapshotAnswerText(action: string, id: string, value: unknown): string {
  if (typeof value !== "object" || value === null) return String(value);
  const answer = value as { readonly result?: unknown; readonly pinned?: unknown; readonly bytes?: unknown }; // the server's answer
  if (action === "drop") {
    if (answer.result === "no_snapshot_data") return `run ${safe(id)} has no snapshot data`;
    return `run ${safe(id)} removed, bytes=${String(answer.bytes ?? 0)}`;
  }
  return `run ${safe(id)} ${action === "pin" ? "pinned" : "unpinned"}`;
}

function startText(result: StartResult): string {
  return `run ${safe(result.id)} ${result.started ? "started" : "already started"}`;
}

function runsText(result: ListResult): string {
  const lines = result.runs.map(runLine);
  if (lines.length === 0) lines.push("no runs");
  if (result.cursor !== undefined) lines.push(`cursor ${safe(result.cursor)}`);
  return lines.join("\n");
}

/** The pause in force, right after a status; nothing when there is none. */
function pausedText(paused: PauseInfo | null | undefined): string {
  if (paused === null || paused === undefined) return "";
  return ` paused=${isoTime(paused.at)}${paused.by === null ? "" : ` paused-by=${safe(paused.by)}`}`;
}

function settingText(row: SettingRow): string {
  const { changed, agents, locked } = row;
  const lines = [
    `${safe(row.name)} = ${safe(JSON.stringify(row.value))}${row.isDefault ? " (default)" : ` (default ${safe(JSON.stringify(row.default))})`}`,
    `  ${safe(row.description)}`,
  ];
  if (changed !== null) lines.push(`  last change: ${changeText(changed)}`);
  if (agents !== null) lines.push(`  agents may set ${safe(JSON.stringify(agents.schema))}, ${agents.waitMs / 60_000} minutes after a change`);
  if (locked !== null) lines.push(`  locked for agents since ${isoTime(locked.at)} by=${safe(locked.by ?? "-")}`);
  if (row.problem !== null) lines.push(`  the stored value does not count: ${safe(row.problem)}`);
  return lines.join("\n");
}

function changeText(change: SettingChange): string {
  const who = `${change.agent ? "agent-made " : ""}by=${safe(change.by ?? "-")}`;
  const why = change.reason === null ? "" : ` reason=${safe(change.reason)}`;
  return `#${change.n} ${isoTime(change.at)} ${change.kind} ${safe(JSON.stringify(change.from))} -> ${safe(JSON.stringify(change.to))} ${who}${why}`;
}

function measuredText(measure: SettingMeasure | null): string {
  if (measure === null) return "no change to measure";
  const part = (title: string, { from, until, workflows, agents }: Measured): string =>
    `${title}: ${isoTime(from)} to ${isoTime(until)}\n${workLines(workflows, agents).join("\n") || "no executions"}`;
  return [
    changeText(measure.change),
    part("before", measure.before),
    part("after", measure.after),
    ...measure.others.map(({ name, change }) => `also changed: ${safe(name)} ${changeText(change)}`),
    `pending ${measure.pending}`,
  ].join("\n");
}

function schedulesText(answer: { schedules: ScheduleRow[] }): string {
  const lines = answer.schedules.map(
    (schedule) => `${safe(schedule.name)} every=${schedule.everyMs}ms${pausedText(schedule.paused)}`,
  );
  return lines.length === 0 ? "no schedules" : lines.join("\n");
}

function runLine(run: ListResult["runs"][number]): string {
  const error = run.error === undefined ? "" : ` error=${safe(run.error)}`;
  return `${safe(run.id)} ${safe(shownStatus(run))}${pausedText(run.paused)} created=${isoTime(run.startedAt)} ${safe(run.workflow)}@${safe(run.version)} key=${safe(run.startKey)}${error}`;
}

function showText(execution: Execution, sessions: SessionsResult): string {
  const lines: string[] = [];
  const costs = new Map<number, { tokens: number; cost: number }>();
  for (const group of sessions.groups) {
    const total = { tokens: 0, cost: 0 };
    for (const session of group.sessions) {
      total.tokens += session.usage.totalTokens;
      total.cost += session.usage.cost;
    }
    costs.set(group.runId, total);
  }
  for (const run of execution.runs) printRun(run, 0, lines, costs);
  if (sessions.groups.length > 0) {
    lines.push("sessions:");
    for (const group of sessions.groups) {
      for (const session of group.sessions) {
        const model = session.model === null ? "-" : `${session.model.provider}/${session.model.modelId}`;
        lines.push(
          safe(
            `  run ${group.runId} ${session.conversationId} session=${session.session} agent=${session.agent ?? "-"} model=${model} ` +
              `tokens=${session.usage.totalTokens} cost=${session.usage.cost} thinking=${session.thinking ?? "-"} ` +
              `tools=[${session.tools.join(", ")}]${workspaceSuffix(session.environment)}` +
              `${session.continues === null ? "" : ` continues=${session.continues}`}`,
          ),
        );
      }
    }
  }
  return lines.length === 0 ? "no runs" : lines.join("\n");
}

function workspaceSuffix(environment: unknown): string {
  if (typeof environment !== "object" || environment === null || Array.isArray(environment)) return "";
  const workspace = (environment as Record<string, unknown>)["workspace"]; // a stored JSON reference
  return typeof workspace === "string" ? ` workspace=${safe(workspace)}` : "";
}

/** An agent step's filter: the patterns it named and the entries that matched none of the agent's tools. */
function filterSuffix(filter: ToolFilterRecord): string {
  const parts: string[] = [];
  if (filter.tools !== undefined) parts.push(`tools=[${filter.tools.join(", ")}]`);
  if (filter.mcp !== undefined) parts.push(`mcp=[${filter.mcp.join(", ")}]`);
  parts.push(`unmatched=[${filter.unmatched.join(", ")}]`);
  return parts.join(" ");
}

/** A directory checkpoint or a restore step marks its method, workspace and the size its snapshot stored. */
function snapshotSuffix(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "";
  const record = value as Record<string, unknown>; // a stored step value
  const workspace = record["workspace"];
  const bytes = record["bytes"];
  const method = record["method"];
  if (typeof workspace !== "string" || typeof bytes !== "number") return "";
  return ` method=${safe(typeof method === "string" ? method : "-")} workspace=${safe(workspace)} bytes=${bytes}`;
}

function printRun(
  run: ExecutionRun,
  depth: number,
  lines: string[],
  costs: ReadonlyMap<number, { tokens: number; cost: number }>,
): void {
  const indent = "  ".repeat(depth);
  const trigger =
    run.trigger === null
      ? "parent"
      : `${safe(run.trigger.kind)}${run.trigger.name === undefined ? "" : ` ${safe(run.trigger.name)}`}`;
  const duration = run.endedAt === null ? "-" : `${run.endedAt - run.createdAt}ms`;
  const total = costs.get(run.id);
  const cost = total === undefined ? "" : ` tokens=${total.tokens} cost=${total.cost}`;
  lines.push(
    `${indent}${safe(run.workflow)}@${safe(run.version)} run=${safe(run.id)} ${safe(shownStatus(run))}${pausedText(run.paused)} ` +
      `key=${safe(run.startKey)} trigger=${trigger} created=${isoTime(run.createdAt)} ` +
      `ended=${isoTime(run.endedAt)} duration=${duration}${cost}`,
  );
  if (Object.keys(run.tags).length > 0) lines.push(`${indent}  tags=${safe(JSON.stringify(run.tags))}`);
  if (run.trigger?.kind === "branch" && run.trigger.ref !== undefined && run.trigger.at !== undefined) {
    lines.push(`${indent}  branch-of=${safe(run.trigger.ref)}@${safe(run.trigger.at)}`);
  }
  if (run.snapshots !== undefined && run.snapshots.removedAt !== null) {
    lines.push(`${indent}  ${safe(snapshotRemovalText(run.snapshots))}`);
  }
  if (run.error !== null) lines.push(`${indent}  error=${safe(run.error)}`);
  for (const reminder of run.reminders) {
    lines.push(
      `${indent}  reminder ${safe(reminder.id)} ${safe(reminder.status)} due=${isoTime(reminder.dueAt)}` +
        ` set-by=${safe(reminder.setBy)} turn=${reminder.turn === null ? "-" : safe(reminder.turn)}` +
        ` session=${safe(reminder.session)} note=${safe(reminder.note)}`,
    );
  }
  for (const operation of run.operations) {
    const session = operation.session === null ? "" : ` session=${safe(operation.session)}`;
    const agent = operation.agent === null ? "" : ` agent=${safe(operation.agent)}`;
    const error = operation.error === null ? "" : ` error=${safe(operation.error)}`;
    const reused = operation.reusedFrom === null ? "" : ` reused-from=${operation.reusedFrom}`;
    const snapshot = snapshotSuffix(operation.value);
    const filter = operation.filter === null ? "" : ` filter=${safe(filterSuffix(operation.filter))}`;
    lines.push(
      `${indent}  ${operation.parent === null ? "" : "  "}${safe(operation.kind)} ${safe(operation.key)} ` +
        `${safe(operation.status)}${agent}${session}` +
        ` started=${isoTime(operation.startedAt ?? undefined)} ended=${isoTime(operation.endedAt ?? undefined)}` +
        `${reused}${snapshot}${filter}${error}`,
    );
  }
  for (const child of run.children) printRun(child, depth + 1, lines, costs);
}

function eventsText(page: EventPage): string {
  const lines = page.events.map((event) => `${isoTime(event.at)} ${eventLine(event)}`);
  if (lines.length === 0) lines.push("no events");
  if (page.cursor !== undefined) lines.push(`cursor ${safe(page.cursor)}`);
  return lines.join("\n");
}

function eventLine(event: WorkflowEvent): string {
  switch (event.type) {
    case "run.started":
      return `${event.type} run=${safe(event.runId)}`;
    case "run.cancel-requested":
      return `${event.type} run=${safe(event.runId)}${event.by === undefined || event.by === null ? "" : ` by=${safe(event.by)}`}`;
    case "run.paused":
    case "run.resumed":
      return `${event.type} run=${safe(event.runId)} by=${event.by === null ? "-" : safe(event.by)}`;
    case "run.ended":
      return `${event.type} run=${safe(event.runId)} ${safe(event.status)}${event.error === null ? "" : ` error=${safe(event.error)}`}`;
    case "op.created":
      return `${event.type} run=${safe(event.runId)} ${safe(event.kind)} ${safe(event.key)}`;
    case "op.ended":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} ${safe(event.status)}${event.error === null ? "" : ` error=${safe(event.error)}`}`;
    case "step.attempt-failed":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} attempt=${safe(event.attempt)} error=${safe(event.error)}`;
    case "step.ended":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} ${safe(event.status)}${event.error === null ? "" : ` error=${safe(event.error)}`}`;
    case "message.received":
      return `${event.type} run=${safe(event.runId)} session=${safe(event.key)} by=${safe(event.by)}`;
    case "event.delivered":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} by=${event.by === null ? "-" : safe(event.by)}`;
    case "tag.set":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)}=${safe(event.value)}`;
    case "note":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} ${safe(JSON.stringify(event.data))}`;
    case "reminder.set":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} due=${isoTime(event.dueAt)} session=${safe(event.session)} set-by=${safe(event.setBy)}`;
    case "reminder.cancelled":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)}`;
    case "reminder.fired":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} turn=${safe(event.turn)}`;
    case "snapshot.created":
      return `${event.type} run=${safe(event.runId)} method=${safe(event.method)} workspace=${safe(event.workspace)} key=${safe(event.key)} bytes=${event.bytes}`;
    case "workspace.restored":
      return `${event.type} run=${safe(event.runId)} method=${safe(event.method)} workspace=${safe(event.workspace)} from=${safe(event.from)} source-run=${event.sourceRun}`;
    case "snapshots.removed":
      return `${event.type} run=${safe(event.runId)} ${safe(event.why)} bytes=${event.bytes}`;
  }
}
function executionsText(page: ExecutionPage): string {
  const lines = page.executions.map((execution) => {
    const links = [
      ...(execution.retryOf === null ? [] : [`retry-of=${execution.retryOf}`]),
      ...(execution.retriedBy === null ? [] : [`retried-by=${execution.retriedBy}`]),
      ...(execution.branchOf === null
        ? []
        : [`branch-of=${execution.branchOf}@${execution.branchAt ?? ""}`]),
      ...(execution.branchedBy === null ? [] : [`branched-by=${execution.branchedBy}`]),
    ];
    const link = links.length === 0 ? "" : ` ${links.join(" ")}`;
    const error = execution.error === null ? "" : ` error=${safe(execution.error)}`;
    return (
      `${safe(execution.id)} ${safe(execution.status)}` +
      `${execution.pausedAt === null ? "" : ` paused=${isoTime(execution.pausedAt)}`} ${safe(execution.workflow)}@${safe(execution.version)}` +
      ` created=${isoTime(execution.created)} ended=${isoTime(execution.ended)}` +
      ` duration=${execution.duration === null ? "-" : `${execution.duration}ms`}` +
      ` trigger=${safe(execution.trigger.kind)}${execution.trigger.name === undefined ? "" : `:${safe(execution.trigger.name)}`}` +
      ` key=${safe(execution.startKey)} runs=${execution.runs} ops=${execution.operations}` +
      ` sessions=${execution.sessions} tokens=${execution.tokens} cost=${execution.cost}${link}${error}`
    );
  });
  if (lines.length === 0) lines.push("no executions");
  if (page.cursor !== undefined) lines.push(`cursor ${safe(page.cursor)}`);
  lines.push(`pending ${page.pending}`);
  return lines.join("\n");
}

function sessionsText(page: SessionPage): string {
  const lines = page.sessions.map((session) => {
    const model = session.model === null ? "-" : `${session.model.provider}/${session.model.modelId}`;
    return (
      `${safe(session.conversation)} execution=${session.execution} run=${session.run} session=${safe(session.session)}` +
      ` agent=${safe(session.agent ?? "-")} model=${safe(model)} thinking=${safe(session.thinking ?? "-")}` +
      ` created=${isoTime(session.created)} ended=${isoTime(session.ended)}` +
      ` tokens=${session.tokens} cost=${session.cost} tools=[${safe(session.tools.join(", "))}]`
    );
  });
  if (lines.length === 0) lines.push("no sessions");
  if (page.cursor !== undefined) lines.push(`cursor ${safe(page.cursor)}`);
  lines.push(`pending ${page.pending}`);
  return lines.join("\n");
}

function summaryText(answer: SummaryAnswer): string {
  const lines = workLines(answer.workflows, answer.agents);
  if (lines.length === 0) lines.push("no executions");
  lines.push(`pending ${answer.pending}`);
  return lines.join("\n");
}

/** A line for each workflow, then one for each agent with its model and thinking level. */
function workLines(workflows: readonly SummaryRow[], agents: readonly AgentSummaryRow[]): string[] {
  const counts = (of: StatusCounts): string => Object.entries(of).map(([status, count]) => `${status}=${count}`).join(" ");
  const average = (ms: number | null): string => ms === null ? "-" : `${Math.round(ms)}ms`;
  return [
    ...workflows.map((row) =>
      `${safe(row.workflow)} ${counts(row.counts)} tokens=${row.tokens} cost=${row.cost} average=${average(row.averageMs)}`),
    ...agents.map((row) =>
      `agent ${safe(row.agent ?? "-")} model=${safe(row.model ?? "-")} thinking=${safe(row.thinking ?? "-")} sessions=${row.sessions} ` +
      `steps: ${counts(row.steps)} tokens=${row.tokens} cost=${row.cost} average=${average(row.averageStepMs)}`),
  ];
}

function infoText(info: InfoAnswer): string {
  const indexed = info.index.indexed === null ? "-" : String(info.index.indexed);
  const lines = [
    `version ${safe(info.version)}`,
    `database ${info.databaseSize} bytes`,
    `index ${info.indexSize} bytes`,
    `index state=${info.index.state} indexed=${indexed} pending=${info.index.pending}`,
  ];
  if (info.executions === null) {
    lines.push("executions unavailable");
  } else {
    const counts = Object.entries(info.executions)
      .map(([status, count]) => `${status}=${count}`)
      .join(" ");
    lines.push(`executions ${counts}`);
  }
  for (const server of info.mcp ?? []) {
    lines.push(
      `mcp ${safe(server.server)} place=${safe(server.place)} state=${safe(server.state)}` +
        `${server.lastError === null ? "" : ` error=${safe(server.lastError)}`}`,
    );
  }
  return lines.join("\n");
}

function retryText(answer: RetryAnswer): string {
  return `run ${safe(answer.id)} ${answer.started ? "started" : "already started"}`;
}

/** The transcript as readable text; tool results are cut at 2,000 characters unless `full`. */
function logText(entries: readonly EntryRecord[], full: boolean): string {
  const lines: string[] = [];
  for (const entry of entries) {
    for (const message of entry.model ?? []) logMessage(message, full, lines);
  }
  return lines.length === 0 ? "no messages" : lines.join("\n");
}

function logMessage(message: Message, full: boolean, lines: string[]): void {
  if (message.role === "system") return;
  if (message.role === "user") {
    pushText("user", contentText(message.content), lines);
    return;
  }
  if (message.role === "assistant") {
    for (const part of message.content) {
      if (part.type === "text") pushText("assistant", part.text, lines);
      else if (part.type === "toolCall") {
        lines.push(safe(`assistant tool call ${part.name} ${JSON.stringify(part.arguments)}`));
      }
    }
    return;
  }
  const text = full ? contentText(message.content) : clipText(contentText(message.content), 2_000);
  pushText(message.isError ? `tool ${message.toolName} error` : `tool ${message.toolName}`, text, lines);
}

function pushText(label: string, text: string, lines: string[]): void {
  const parts = text.split("\n");
  for (let index = 0; index < parts.length; index++) {
    lines.push(safe(index === 0 ? `${label}: ${parts[index] ?? ""}` : `  ${parts[index] ?? ""}`));
  }
}

function clipText(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[cut at ${limit} characters]`;
}

/** A query text with repeated tag parameters, which URLSearchParams.set would overwrite. */
function searchQuery(pairs: readonly (readonly [string, string | undefined])[], tags: readonly string[]): string {
  const search = new URLSearchParams();
  for (const [key, value] of pairs) {
    if (value !== undefined) search.set(key, value);
  }
  for (const tag of tags) search.append("tag", tag);
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

function cancelText(answer: CancelAnswer): string {
  return `run ${safe(answer.id)} ${safe(answer.status)}`;
}

function deliverText(result: DeliverResult): string {
  if (result.result === "invalid" || result.result === "too_large") {
    return `${result.result}: ${safe(result.message)}`;
  }
  return result.result;
}

function queryText(pairs: readonly (readonly [string, string | undefined])[]): string {
  const search = new URLSearchParams();
  for (const [key, value] of pairs) {
    if (value !== undefined) search.set(key, value);
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

function parseJsonArgument(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown; // user-supplied JSON, sent as data
  } catch (error) {
    throw new Error(`${what} is not JSON: ${errorText(error)}`);
  }
}

/** An ISO 8601 UTC time, or "-" when the server gave no usable time. */
function isoTime(at: number | null | undefined): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return "-";
  return new Date(at).toISOString();
}

/** A value from the server or the app, safe for a terminal line: no control characters, no embedded newline. */
function safe(value: unknown): string {
  return oneLine(String(value));
}

function oneLine(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** One line per report; the token is redacted even if some error text repeated it. */
function reportLine(report: HostReport, token: string): string {
  const where = reportWhere(report);
  const message = oneLine(errorText(report.error));
  const line = `report ${report.kind}${where}${message === "" ? "" : `: ${message}`}`;
  return token === "" ? line : line.split(token).join("[redacted]");
}

function reportWhere(report: HostReport): string {
  if (report.kind === "http_error") return " http";
  if (report.kind === "webhook_error") return ` webhook ${safe(report.path)}`;
  if (report.kind === "schedule_error") return ` schedule ${safe(report.name)}`;
  if (report.kind === "index_error") return " index";
  if (report.kind === "settings_error") return " settings";
  if (report.kind === "environment_error") return " environment";
  if (report.kind === "mcp_error") return ` mcp ${safe(report.server)}`;
  if ("task" in report && report.task !== undefined) {
    return ` task ${safe(report.task.kind)} ${safe(report.task.id)}`;
  }
  if ("extension" in report && report.extension !== undefined) return ` extension ${safe(report.extension)}`;
  return "";
}

process.exitCode = await run(process.argv.slice(2));
