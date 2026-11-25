// The HTTP API and the webhook door: node:http, a bearer token, and a raw body that a webhook can verify.
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Workflow } from "../engine/context.ts";
import type { RunId, RunStatus } from "../engine/runs.ts";
import { constantTimeTextEqual } from "../triggers/compare.ts";
import { withTimeLimit } from "../triggers/timeout.ts";
import type { WebhookAction, WebhookDefinition, WebhookRequest } from "../triggers/webhook.ts";
import type { Host } from "./host.ts";

/** The body limit of every request, webhooks and the API alike. */
const MAX_BODY_BYTES = 1024 * 1024;
/** A webhook handler's time limit. */
const HANDLER_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
const HEADERS_TIMEOUT_MS = 10_000;

export type ServeHttpOptions = {
  port: number;
  hostname?: string;
  token: string;
  webhooks?: readonly WebhookDefinition[];
};

export type HttpCloseOptions = {
  /** How long running requests may finish; 0, the default, drops them at once. */
  readonly graceMs?: number;
};

export type HttpServer = {
  readonly port: number;
  readonly hostname: string;
  /** The base URL, with the port the operating system chose when `port` was 0. */
  readonly url: string;
  /**
   * Stops accepting and refuses new requests, then waits up to `graceMs` for the running ones. A plain `close()`
   * keeps the old behaviour for the examples: it drops every live connection at once.
   */
  close(options?: HttpCloseOptions): Promise<void>;
};

/** Serves the API and the webhooks on one node:http server. It refuses to start without a token or with a path clash. */
export async function serveHttp(host: Host, options: ServeHttpOptions): Promise<HttpServer> {
  const webhooks = options.webhooks ?? [];
  checkOptions(options, webhooks);
  const hostname = options.hostname ?? "127.0.0.1";
  let stopping = false;
  const sockets = new Set<Socket>();
  const busy = new Map<Socket, number>();
  const runningResponses = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    const socket = request.socket;
    if (stopping) {
      // A request on a kept-alive connection can still arrive after close() began; refuse it and end that connection.
      response.setHeader("connection", "close");
      response.shouldKeepAlive = false;
      request.resume();
      response.once("finish", () => {
        if (!socket.destroyed) socket.end();
      });
      sendError(response, 503, "Server is stopping");
      return;
    }
    busy.set(socket, (busy.get(socket) ?? 0) + 1);
    runningResponses.add(response);
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      runningResponses.delete(response);
      const remaining = (busy.get(socket) ?? 1) - 1;
      if (remaining <= 0) busy.delete(socket);
      else busy.set(socket, remaining);
      // A pipelined socket closes only after its last running response, so no answer is cut off.
      if (stopping && remaining <= 0 && !socket.destroyed) socket.end();
    };
    // Both events can fire; finish completes the request exactly once, after its response is sent.
    response.once("finish", finish);
    response.once("close", finish);
    void handle(host, options, webhooks, request, response).catch((error: unknown) => {
      host.report(error, { kind: "http" });
      sendError(response, 500, "Internal error");
    });
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      busy.delete(socket);
    });
    // A connection accepted just as close began has no running request and is dropped at once.
    if (stopping) socket.destroy();
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  await listen(server, options.port, hostname);
  // A server error after startup, such as a failed accept, must not crash the process.
  server.on("error", (error: Error) => host.report(error, { kind: "http" }));
  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : options.port;
  const dropUnbusy = (): void => {
    for (const socket of [...sockets]) {
      if ((busy.get(socket) ?? 0) === 0) socket.destroy();
    }
  };
  const dropAll = (): void => {
    for (const socket of [...sockets]) socket.destroy();
  };
  let closing: Promise<void> | undefined;
  return {
    port: boundPort,
    hostname,
    url: `http://${hostname}:${boundPort}`,
    close(closeOptions) {
      closing ??= (async () => {
        stopping = true;
        const graceMs = Math.max(0, closeOptions?.graceMs ?? 0);
        const closed = new Promise<void>((resolve, reject) => {
          server.close((error) => (error === undefined ? resolve() : reject(error)));
        });
        // Running responses get a clean connection close; their sockets end only after the last response.
        for (const response of runningResponses) {
          response.shouldKeepAlive = false;
          if (!response.headersSent) response.setHeader("connection", "close");
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        if (graceMs === 0) {
          dropAll();
        } else {
          // Silent or half-header connections are not requests, so they need not wait for the grace at all.
          dropUnbusy();
          timer = setTimeout(dropAll, graceMs);
        }
        try {
          await closed;
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      })();
      return closing;
    },
  };
}

function checkOptions(options: ServeHttpOptions, webhooks: readonly WebhookDefinition[]): void {
  if (typeof options.token !== "string" || options.token === "") {
    throw new Error("serveHttp() needs an API token; it does not start without one");
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65_535) {
    throw new Error(`serveHttp() needs a port between 0 and 65535, not ${String(options.port)}`);
  }
  if (options.hostname !== undefined && (typeof options.hostname !== "string" || options.hostname === "")) {
    throw new Error("serveHttp() needs a host name or none");
  }
  const seen = new Set<string>();
  for (const webhook of webhooks) {
    if (seen.has(webhook.path)) throw new Error(`Two webhooks use the path "${webhook.path}"`);
    seen.add(webhook.path);
    if (apiPath(webhook.path)) {
      throw new Error(`Webhook path "${webhook.path}" collides with the API`);
    }
  }
}

/** Whether a path is one of the API's own routes or below one. */
function apiPath(path: string): boolean {
  return (
    path === "/health" ||
    path === "/workflows" ||
    path === "/runs" ||
    path === "/sessions" ||
    path.startsWith("/workflows/") ||
    path.startsWith("/runs/") ||
    path.startsWith("/sessions/")
  );
}

async function handle(
  host: Host,
  options: ServeHttpOptions,
  webhooks: readonly WebhookDefinition[],
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(request.url ?? "/", "http://localhost");
  } catch {
    // A request target the URL parser refuses is the sender's mistake, not a host failure: no report.
    sendError(response, 400, "The request URL is not valid");
    return;
  }
  const path = url.pathname;
  const webhook = webhooks.find((candidate) => candidate.path === path);
  if (webhook !== undefined) {
    await serveWebhook(host, webhook, request, response);
    return;
  }
  if (path === "/health") {
    if (request.method !== "GET") {
      sendError(response, 405, "Method not allowed");
      return;
    }
    sendJson(response, 200, { status: "ok" });
    return;
  }
  if (!authorized(request.headers, options.token)) {
    sendError(response, 401, "Unauthorized");
    return;
  }
  let segments: string[];
  try {
    segments = path
      .split("/")
      .slice(1)
      .filter((segment) => segment !== "")
      .map((segment) => decodeURIComponent(segment));
  } catch {
    sendError(response, 400, "The path is not valid");
    return;
  }
  await serveApi(host, request, response, url, segments);
}

/** The token from `Authorization: Bearer`, compared in constant time; a missing header is refused. */
function authorized(headers: IncomingHttpHeaders, token: string): boolean {
  const header = headers.authorization;
  if (header === undefined) return false;
  const match = /^Bearer[ ]+(.+)$/i.exec(header);
  if (match === null) return false;
  return constantTimeTextEqual(match[1] ?? "", token);
}

async function serveApi(
  host: Host,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  segments: string[],
): Promise<void> {
  if (segments[0] === "workflows" && segments.length === 1) {
    if (!method(request, response, "GET")) return;
    sendJson(
      response,
      200,
      host.workflows.map((workflow) => ({
        name: workflow.name,
        version: workflow.version,
        input: workflow.input,
      })),
    );
    return;
  }
  if (segments[0] === "runs") {
    if (segments.length === 1) {
      if (request.method === "POST") {
        await startRun(host, request, response);
        return;
      }
      if (request.method === "GET") {
        await listRuns(host, response, url);
        return;
      }
      sendError(response, 405, "Method not allowed");
      return;
    }
    const id = runId(segments[1]);
    if (id === undefined) {
      sendError(response, 404, "Not found");
      return;
    }
    if (segments.length === 2) {
      if (!method(request, response, "GET")) return;
      const tree = await host.runs.execution(id);
      if (tree === undefined) sendError(response, 404, "Not found");
      else sendJson(response, 200, tree);
      return;
    }
    if (segments.length === 3 && segments[2] === "sessions") {
      if (!method(request, response, "GET")) return;
      const sessions = await host.runs.sessions(id);
      if (sessions === undefined) sendError(response, 404, "Not found");
      else sendJson(response, 200, sessions);
      return;
    }
    if (segments.length === 3 && segments[2] === "events") {
      if (!method(request, response, "GET")) return;
      await listEvents(host, response, url, id);
      return;
    }
    if (segments.length === 3 && segments[2] === "cancel") {
      if (!method(request, response, "POST")) return;
      const status = await host.runs.cancel(id);
      if (status === undefined) sendError(response, 404, "Not found");
      else sendJson(response, 200, { id, status });
      return;
    }
    if (segments.length === 4 && segments[2] === "events") {
      if (!method(request, response, "POST")) return;
      await deliverEvent(host, request, response, id, segments[3] ?? "");
      return;
    }
    sendError(response, 404, "Not found");
    return;
  }
  if (segments[0] === "sessions" && segments.length === 3 && segments[2] === "transcript") {
    if (!method(request, response, "GET")) return;
    const conversation = conversationId(segments[1]);
    if (conversation === undefined) {
      sendError(response, 404, "Not found");
      return;
    }
    await transcript(host, response, url, conversation);
    return;
  }
  sendError(response, 404, "Not found");
}

/** A numeric task ID from a path segment, or undefined when the segment is not one. */
function runId(segment: string | undefined): RunId | undefined {
  if (segment === undefined || !/^\d+$/.test(segment)) return undefined;
  return Number(segment) as RunId; // a run ID is the numeric Durable task ID
}

/** A numeric Durable conversation ID from a path segment, or undefined when the segment is not one. */
function conversationId(segment: string | undefined): ConversationId | undefined {
  if (segment === undefined || !/^\d+$/.test(segment)) return undefined;
  return Number(segment) as ConversationId; // conversation IDs are the numeric Durable IDs
}

function method(request: IncomingMessage, response: ServerResponse, wanted: "GET" | "POST"): boolean {
  if (request.method === wanted) return true;
  sendError(response, 405, "Method not allowed");
  return false;
}

async function startRun(host: Host, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJsonBody(request, response);
  if (body === undefined) return;
  const object = jsonObject(body);
  if (object === undefined) {
    sendError(response, 400, "The body must be a JSON object");
    return;
  }
  const name = object.workflow;
  const key = object.key;
  if (typeof name !== "string" || typeof key !== "string") {
    sendError(response, 400, "A run needs a workflow name and a key");
    return;
  }
  if (key === "") {
    sendError(response, 422, "A start key must be a non-empty string");
    return;
  }
  const input = object["input"];
  if (input === undefined) {
    sendError(response, 400, "A run needs an input");
    return;
  }
  const tags = readTags(object.tags);
  if ("problem" in tags) {
    sendError(response, 422, tags.problem);
    return;
  }
  const found = findWorkflow(host.workflows, name);
  if (found === undefined) {
    sendError(response, 404, `No workflow is named "${name}"`);
    return;
  }
  if (found === "ambiguous") {
    sendError(response, 422, `More than one version of workflow "${name}" is registered; name the version`);
    return;
  }
  const workflow = found;
  const existing = await host.runs.find(workflow, key);
  if (existing !== undefined) {
    sendJson(response, 202, { id: existing, started: false });
    return;
  }
  const startOptions = tags.tags === undefined ? undefined : { tags: tags.tags };
  const problem = host.runs.startProblem(workflow, key, input, startOptions);
  if (problem !== undefined) {
    sendError(response, 422, problem);
    return;
  }
  const result = await host.runs.start(workflow, key, input, startOptions);
  sendJson(response, 202, result);
}

async function listRuns(host: Host, response: ServerResponse, url: URL): Promise<void> {
  const workflow = url.searchParams.get("workflow") ?? undefined;
  const status = url.searchParams.get("status") ?? undefined;
  const cursor = cursorParam(url);
  if ("problem" in cursor) {
    sendError(response, 422, cursor.problem);
    return;
  }
  if (status !== undefined && !isRunStatus(status)) {
    sendError(response, 422, `Invalid run status: ${status}`);
    return;
  }
  const limitText = url.searchParams.get("limit");
  const limit = limitText === null ? undefined : Number(limitText);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    sendError(response, 422, `Invalid list limit: ${String(limitText)}`);
    return;
  }
  const runs = await host.runs.list({
    ...(workflow === undefined ? {} : { workflow }),
    ...(status === undefined ? {} : { status }),
    ...(limit === undefined ? {} : { limit }),
    ...(cursor.cursor === undefined ? {} : { cursor: cursor.cursor }),
  });
  sendJson(response, 200, runs);
}

async function listEvents(host: Host, response: ServerResponse, url: URL, id: RunId): Promise<void> {
  const page = pageQuery(url);
  if ("problem" in page) {
    sendError(response, 422, page.problem);
    return;
  }
  const events = await host.runs.events(id, page.query);
  if (events === undefined) sendError(response, 404, "Not found");
  else sendJson(response, 200, events);
}

async function transcript(
  host: Host,
  response: ServerResponse,
  url: URL,
  conversation: ConversationId,
): Promise<void> {
  const page = pageQuery(url);
  if ("problem" in page) {
    sendError(response, 422, page.problem);
    return;
  }
  const session = await host.session(conversation);
  if (session === undefined) {
    sendError(response, 404, "Not found");
    return;
  }
  // A session document names its execution's run; only a conversation the framework wrote as a session is served.
  const execution = await host.runs.get(session.executionId as RunId); // a session stores the run ID as a number
  if (execution === undefined) {
    sendError(response, 404, "Not found");
    return;
  }
  const entries = await host.runs.transcript(conversation, page.query);
  sendJson(response, 200, entries);
}

async function deliverEvent(
  host: Host,
  request: IncomingMessage,
  response: ServerResponse,
  id: RunId,
  key: string,
): Promise<void> {
  const body = await readJsonBody(request, response);
  if (body === undefined) return;
  const object = jsonObject(body);
  const value = object?.["value"];
  if (value === undefined) {
    sendError(response, 400, "A delivery needs a value");
    return;
  }
  const by = object?.by;
  if (by !== undefined && typeof by !== "string") {
    sendError(response, 400, "A delivery's by must be a string");
    return;
  }
  const result = await host.runs.deliver(id, key, value, by === undefined ? undefined : { by });
  // The result itself says what happened; only a missing run is an HTTP error.
  if (result.result === "not_found") sendError(response, 404, "Not found");
  else sendJson(response, 200, result);
}

async function serveWebhook(
  host: Host,
  webhook: WebhookDefinition,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const report = (error: unknown): void => host.report(error, { kind: "webhook", path: webhook.path });
  try {
    const body = await readBody(request);
    if (body.kind === "too_large") {
      sendError(response, 413, `The body is above ${MAX_BODY_BYTES} bytes`);
      return;
    }
    if (body.kind === "error") {
      sendError(response, 400, "The body could not be read");
      return;
    }
    const raw: WebhookRequest = {
      method: request.method ?? "GET",
      path: webhook.path,
      headers: lowerHeaders(request.headers),
      body: body.bytes.toString("utf8"),
    };
    // Verification comes before parsing: it reads the raw body, never a re-serialized one.
    let verified: boolean;
    try {
      verified = await webhook.verify(raw, report);
    } catch (error) {
      report(error);
      verified = false;
    }
    if (!verified) {
      sendError(response, 401, "Not verified");
      return;
    }
    const json = parseJson(body.bytes);
    if (json === undefined) {
      sendError(response, 400, "The body is not JSON");
      return;
    }
    const handled = await withTimeLimit(
      () => webhook.handle({ ...raw, json }),
      HANDLER_TIMEOUT_MS,
      `Webhook "${webhook.path}" handler timed out after ${HANDLER_TIMEOUT_MS} ms`,
    );
    if (handled.kind === "timed_out") {
      report(new Error(handled.message));
      sendError(response, 500, "Internal error");
      return;
    }
    await perform(host, webhook, handled.value, response);
  } catch (error) {
    report(error);
    sendError(response, 500, "Internal error");
  }
}

async function perform(
  host: Host,
  webhook: WebhookDefinition,
  action: WebhookAction,
  response: ServerResponse,
): Promise<void> {
  if (action.kind === "ignore") {
    sendEmpty(response, 204);
    return;
  }
  if (!isWorkflow(action.workflow)) {
    throw new Error(`Webhook "${webhook.path}" returned an action without a workflow`);
  }
  if (action.kind === "start") {
    if (typeof action.key !== "string" || action.key === "") {
      sendError(response, 422, "A start key must be a non-empty string");
      return;
    }
    const tags = readTags(action.tags);
    if ("problem" in tags) {
      sendError(response, 422, tags.problem);
      return;
    }
    const existing = await host.runs.find(action.workflow, action.key);
    if (existing !== undefined) {
      sendJson(response, 202, { id: existing, started: false });
      return;
    }
    const startOptions = {
      ...(tags.tags === undefined ? {} : { tags: tags.tags }),
      trigger: { kind: "webhook" as const, name: webhook.path },
    };
    const problem = host.runs.startProblem(action.workflow, action.key, action.input, startOptions);
    if (problem !== undefined) {
      sendError(response, 422, problem);
      return;
    }
    const result = await host.runs.start(action.workflow, action.key, action.input, startOptions);
    sendJson(response, 202, { id: result.id, started: result.started });
    return;
  }
  if (action.kind === "deliver") {
    if (typeof action.step !== "string" || action.step === "") {
      sendError(response, 422, "A delivery needs a step key");
      return;
    }
    if (action.value === undefined) {
      sendError(response, 422, "A delivery needs a value");
      return;
    }
    if (action.by !== undefined && typeof action.by !== "string") {
      sendError(response, 422, "A delivery's by must be a string");
      return;
    }
    const id = await host.runs.find(action.workflow, action.key);
    if (id === undefined) {
      sendError(response, 404, "Not found");
      return;
    }
    const result = await host.runs.deliver(
      id,
      action.step,
      action.value,
      action.by === undefined ? undefined : { by: action.by },
    );
    if (result.result === "not_found") sendError(response, 404, "Not found");
    else sendJson(response, 200, result);
    return;
  }
  throw new Error(`Webhook "${webhook.path}" returned an unknown action`);
}

/** A workflow object from a webhook action, checked at runtime because the action comes from user code. */
function isWorkflow(value: unknown): value is Workflow {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "version" in value &&
    typeof value.version === "number" &&
    "task" in value &&
    typeof value.task === "object" &&
    value.task !== null
  );
}

/** A registered workflow by `name@version`, or by name when only one version of it exists. */
function findWorkflow(workflows: readonly Workflow[], name: string): Workflow | "ambiguous" | undefined {
  const at = name.lastIndexOf("@");
  if (at > 0) {
    const base = name.slice(0, at);
    const version = Number(name.slice(at + 1));
    if (!Number.isInteger(version)) return undefined;
    return workflows.find((workflow) => workflow.name === base && workflow.version === version);
  }
  const matches = workflows.filter((workflow) => workflow.name === name);
  if (matches.length === 0) return undefined;
  return matches.length === 1 ? matches[0] : "ambiguous";
}

function isRunStatus(value: string): value is RunStatus {
  return (
    value === "running" ||
    value === "waiting" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

/** `{ tags }` or the problem with the tag object as it arrived. */
function readTags(value: JsonValue | undefined): { tags?: Record<string, string> } | { problem: string } {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { problem: "tags must be an object of strings" };
  }
  const tags: Record<string, string> = {};
  for (const [key, tagValue] of Object.entries(value)) {
    if (typeof tagValue !== "string") return { problem: `Tag "${key}" must be a string` };
    tags[key] = tagValue;
  }
  return { tags };
}

function pageQuery(url: URL): { query: { limit?: number; cursor?: string } } | { problem: string } {
  const limitText = url.searchParams.get("limit");
  const limit = limitText === null ? undefined : Number(limitText);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    return { problem: `Invalid page limit: ${String(limitText)}` };
  }
  const cursor = cursorParam(url);
  if ("problem" in cursor) return cursor;
  return {
    query: {
      ...(limit === undefined ? {} : { limit }),
      ...(cursor.cursor === undefined ? {} : { cursor: cursor.cursor }),
    },
  };
}

/** A cursor is an ID string; readers parse it as a number, so its shape is checked here and not by a reader error. */
function cursorParam(url: URL): { cursor?: string } | { problem: string } {
  const cursor = url.searchParams.get("cursor");
  if (cursor === null) return {};
  if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) {
    return { problem: `Invalid cursor: ${cursor}` };
  }
  return { cursor };
}

/** The parsed body, or undefined after a 413, a 400 or an empty body was already answered. */
async function readJsonBody(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<JsonValue | undefined> {
  const body = await readBody(request);
  if (body.kind === "too_large") {
    sendError(response, 413, `The body is above ${MAX_BODY_BYTES} bytes`);
    return undefined;
  }
  if (body.kind === "error") {
    sendError(response, 400, "The body could not be read");
    return undefined;
  }
  const json = parseJson(body.bytes);
  if (json === undefined) {
    sendError(response, 400, "The body is not JSON");
    return undefined;
  }
  return json;
}

type ReadBody =
  | { readonly kind: "body"; readonly bytes: Buffer }
  | { readonly kind: "too_large" }
  | { readonly kind: "error" };

/** The body bytes; above the limit the rest is drained and dropped, so memory stays bounded. */
async function readBody(request: IncomingMessage): Promise<ReadBody> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let tooLarge = false;
  try {
    for await (const chunk of request) {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      bytes += buffer.length;
      if (bytes > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        continue;
      }
      if (!tooLarge) chunks.push(buffer);
    }
  } catch {
    return { kind: "error" };
  }
  return tooLarge ? { kind: "too_large" } : { kind: "body", bytes: Buffer.concat(chunks) };
}

/** JSON from the raw body, or undefined when it is not JSON. */
function parseJson(body: Buffer): JsonValue | undefined {
  try {
    return JSON.parse(body.toString("utf8")) as JsonValue; // JSON.parse of JSON text is a JsonValue
  } catch {
    return undefined;
  }
}

function jsonObject(value: JsonValue): { [key: string]: JsonValue } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value;
}

/** Incoming headers with lower-case names; a repeated header is joined as the HTTP field value allows. */
function lowerHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const lower: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    lower[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return lower;
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  if (response.writableEnded || response.headersSent) return;
  const text = JSON.stringify(payload) ?? "";
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
}

function sendEmpty(response: ServerResponse, status: number): void {
  if (response.writableEnded || response.headersSent) return;
  response.writeHead(status, { "cache-control": "no-store" });
  response.end();
}

/** An error answer; never the internal text, which goes to `onReport` instead. */
function sendError(response: ServerResponse, status: number, error: string): void {
  sendJson(response, status, { error });
}

function listen(server: ReturnType<typeof createServer>, port: number, hostname: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(port, hostname, () => {
      server.off("error", onError);
      resolve();
    });
  });
}
