#!/usr/bin/env node
// The command line: `serve` opens an app file; every other command talks to that server over HTTP.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { DeliverResult, Execution, ExecutionRun, EventPage, ListResult, StartResult } from "./engine/runs.ts";
import type { WorkflowEvent } from "./engine/events.ts";
import { errorText } from "./engine/bounds.ts";
import { isApp, type App } from "./host/app.ts";
import { openHost, type HostReport } from "./host/host.ts";
import { serveHttp, type HttpServer } from "./host/http.ts";

const DEFAULT_URL = "http://127.0.0.1:8787";
const STOP_GRACE_MS = 10_000;

const USAGE = `Usage:
  pi-workflows serve <app file>
  pi-workflows start <workflow> <key> [input-json] [--url URL] [--json]
  pi-workflows runs [--workflow NAME] [--status STATUS] [--limit N] [--cursor CURSOR] [--url URL] [--json]
  pi-workflows show <run-id> [--url URL] [--json]
  pi-workflows events <run-id> [--limit N] [--cursor CURSOR] [--url URL] [--json]
  pi-workflows cancel <run-id> [--url URL] [--json]
  pi-workflows send <run-id> <key> <value-json> [--by NAME] [--url URL] [--json]

The client commands read PI_WORKFLOWS_TOKEN; serve reads the token from the app file or that variable.
Use -- before a JSON argument that starts with "-", for example: start note N-1 -- -5`;

type CommandValues = {
  readonly json: boolean;
  readonly url?: string;
  readonly workflow?: string;
  readonly status?: string;
  readonly limit?: string;
  readonly cursor?: string;
  readonly by?: string;
};

type CommandLine = { readonly values: CommandValues; readonly positionals: string[] };

type ClientConfig = { readonly base: string; readonly token: string; readonly json: boolean };

type CancelAnswer = { readonly id: number; readonly status: string };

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
      case "send":
        await commandSend(args, line.values);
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
      url: { type: "string" },
      workflow: { type: "string" },
      status: { type: "string" },
      limit: { type: "string" },
      cursor: { type: "string" },
      by: { type: "string" },
    },
  });
  return {
    values: {
      json: parsed.values.json,
      ...(parsed.values.url === undefined ? {} : { url: parsed.values.url }),
      ...(parsed.values.workflow === undefined ? {} : { workflow: parsed.values.workflow }),
      ...(parsed.values.status === undefined ? {} : { status: parsed.values.status }),
      ...(parsed.values.limit === undefined ? {} : { limit: parsed.values.limit }),
      ...(parsed.values.cursor === undefined ? {} : { cursor: parsed.values.cursor }),
      ...(parsed.values.by === undefined ? {} : { by: parsed.values.by }),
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
  const onSignal = (): void => {
    signalCount++;
    if (signalCount > 1) process.exit(1);
    stop();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const app = await loadApp(args[0] ?? "");
    const token = resolveToken(app.http.token);
    const host = await openHost({
      database: app.database,
      workflows: [...app.workflows],
      agents: [...app.agents],
      environments: { ...app.environments },
      schedules: [...app.schedules],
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
          token,
          webhooks: [...app.webhooks],
        });
        process.stdout.write(`Listening on ${api.url}\n`);
      }
      // A signal that arrived while the server was opening stops here; a later one resolves `stopped`.
      if (signalCount === 0) await stopped;
    } finally {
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

async function commandShow(args: string[], values: CommandValues): Promise<void> {
  if (args.length !== 1) throw new Error("show needs one run ID");
  const client = clientConfig(values);
  const text = await request(client, "GET", `runs/${encodeURIComponent(args[0] ?? "")}`);
  writeAnswer(client, text, (body) => showText(asExecution(body)));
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
async function request(client: ClientConfig, method: "GET" | "POST", path: string, body?: unknown): Promise<string> {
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

function asExecution(value: unknown): Execution {
  return value as Execution; // the server this CLI talks to writes this shape
}

function asEvents(value: unknown): EventPage {
  return value as EventPage; // the server this CLI talks to writes this shape
}

function asCancel(value: unknown): CancelAnswer {
  return value as CancelAnswer; // the server this CLI talks to writes this shape
}

function asDeliver(value: unknown): DeliverResult {
  return value as DeliverResult; // the server this CLI talks to writes this shape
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

function runLine(run: ListResult["runs"][number]): string {
  const error = run.error === undefined ? "" : ` error=${safe(run.error)}`;
  return `${safe(run.id)} ${safe(run.status)} created=${isoTime(run.startedAt)} ${safe(run.workflow)}@${safe(run.version)} key=${safe(run.startKey)}${error}`;
}

function showText(execution: Execution): string {
  const lines: string[] = [];
  for (const run of execution.runs) printRun(run, 0, lines);
  return lines.length === 0 ? "no runs" : lines.join("\n");
}

function printRun(run: ExecutionRun, depth: number, lines: string[]): void {
  const indent = "  ".repeat(depth);
  const trigger =
    run.trigger === null
      ? "parent"
      : `${safe(run.trigger.kind)}${run.trigger.name === undefined ? "" : ` ${safe(run.trigger.name)}`}`;
  lines.push(
    `${indent}${safe(run.workflow)}@${safe(run.version)} run=${safe(run.id)} ${safe(run.status)} ` +
      `key=${safe(run.startKey)} trigger=${trigger}`,
  );
  if (Object.keys(run.tags).length > 0) lines.push(`${indent}  tags=${safe(JSON.stringify(run.tags))}`);
  if (run.error !== null) lines.push(`${indent}  error=${safe(run.error)}`);
  for (const operation of run.operations) {
    const session = operation.session === null ? "" : ` session=${safe(operation.session)}`;
    const agent = operation.agent === null ? "" : ` agent=${safe(operation.agent)}`;
    const error = operation.error === null ? "" : ` error=${safe(operation.error)}`;
    lines.push(`${indent}  ${safe(operation.kind)} ${safe(operation.key)} ${safe(operation.status)}${agent}${session}${error}`);
  }
  for (const child of run.children) printRun(child, depth + 1, lines);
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
    case "run.cancel-requested":
      return `${event.type} run=${safe(event.runId)}`;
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
    case "event.delivered":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} by=${event.by === null ? "-" : safe(event.by)}`;
    case "tag.set":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)}=${safe(event.value)}`;
    case "note":
      return `${event.type} run=${safe(event.runId)} ${safe(event.key)} ${safe(JSON.stringify(event.data))}`;
  }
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
function isoTime(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at)) return "-";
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
  if ("task" in report && report.task !== undefined) {
    return ` task ${safe(report.task.kind)} ${safe(report.task.id)}`;
  }
  if ("extension" in report && report.extension !== undefined) return ` extension ${safe(report.extension)}`;
  return "";
}

process.exitCode = await run(process.argv.slice(2));
