// The HTTP API and the webhook door: node:http, a bearer token, and a raw body that a webhook can verify. It also
// serves the web UI, its one-time login, same-origin manual retry, and the open session's event stream.
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  ConversationId,
  ConversationView,
  ConversationWatch,
  EntryId,
  EntryQuery,
} from "@earendil-works/pi-durable";
import type { Workflow } from "../engine/context.ts";
import { findWorkflow } from "../engine/find-workflow.ts";
import { tagProblem } from "../engine/tags.ts";
import type { PauseResult } from "../engine/pause-runs.ts";
import type { SettingResult } from "../engine/setting-changes.ts";
import type { RunId, RunStatus, ShownStatus } from "../engine/runs.ts";
import { BadFilter, IndexUnavailable, type ExecutionQuery, type SessionGroupsQuery, type SummaryQuery, type SessionQuery, type TriggerKind } from "../index/search.ts";
import { constantTimeTextEqual } from "../triggers/compare.ts";
import { withTimeLimit } from "../triggers/timeout.ts";
import type { WebhookAction, WebhookDefinition, WebhookRequest } from "../triggers/webhook.ts";
import type { Host } from "./host.ts";
import { appRouteLinks, checkAppRoutes, matchAppRoute, uiRouteCspHeader, type AppRoute } from "./routes.ts";

/** The body limit of every request, webhooks and the API alike. */
const MAX_BODY_BYTES = 1024 * 1024;
/** A webhook handler's time limit. */
const HANDLER_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** How long a person's reply waits for a session that is ending, and how often it looks. */
const REPLY_WAIT_MS = 8_000;
const REPLY_RETRY_MS = 100;
const HEADERS_TIMEOUT_MS = 10_000;
/** One SSE write at most this often; a slower reader's pending views are folded into the next one. */
const VIEW_EVENT_MS = 250;
/** A comment line every this often shows a client that vanished without closing. */
const HEARTBEAT_MS = 25_000;

/** One file the UI serves from memory; `path` is its URL path below `/ui/`. */
export type WebUiAsset = { readonly type: string; readonly body: Uint8Array };

/** The built web UI: its page and every asset, in memory. `ui/index.ts` builds it; `src/` only serves it. */
export type WebUi = {
  readonly page: string;
  readonly assets: ReadonlyMap<string, WebUiAsset>;
};

export type ServeHttpOptions = {
  port: number;
  hostname?: string;
  /** External base URL for user-facing links such as `loginUrl`, without a trailing slash. */
  publicUrl?: string;
  token: string;
  webhooks?: readonly WebhookDefinition[];
  routes?: readonly AppRoute[];
  ui?: WebUi;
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
  /** The one-time login link, printed by `serve`; absent without a UI. */
  readonly loginUrl?: string;
  /**
   * Stops accepting and refuses new requests, then waits up to `graceMs` for the running ones. A plain `close()`
   * keeps the old behaviour for the examples: it drops every live connection at once.
   */
  close(options?: HttpCloseOptions): Promise<void>;
};

/** Serves the API and the webhooks on one node:http server. It refuses to start without a token or with a path clash. */
export async function serveHttp(host: Host, options: ServeHttpOptions): Promise<HttpServer> {
  const webhooks = options.webhooks ?? [];
  const routes = options.routes ?? [];
  checkOptions(options, webhooks, routes);
  const hostname = options.hostname ?? "127.0.0.1";
  let stopping = false;
  const sockets = new Set<Socket>();
  const busy = new Map<Socket, number>();
  const runningResponses = new Set<ServerResponse>();
  // The UI's login code is held in memory and works once; the cookie is an HMAC of the API token, so it survives a
  // restart and ends when the token changes.
  let loginCode: string | undefined = options.ui === undefined ? undefined : randomBytes(32).toString("base64url");
  let cookieName: string | undefined;
  let cookieValue: string | undefined;
  const viewStreams = new Set<() => void>();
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
    void handle(host, options, webhooks, routes, request, response, {
      login: () => loginCode,
      useLogin: () => {
        loginCode = undefined;
      },
      cookie: () =>
        cookieName === undefined || cookieValue === undefined
          ? undefined
          : { name: cookieName, value: cookieValue },
      isCookie: (headers) =>
        cookieName !== undefined && cookieValue !== undefined && cookieMatches(headers, cookieName, cookieValue),
      addStream: (close) => {
        if (stopping) return false;
        viewStreams.add(close);
        return true;
      },
      removeStream: (close) => viewStreams.delete(close),
    }).catch((error: unknown) => {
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
  if (options.ui !== undefined) {
    cookieName = `pi-workflows-ui-${boundPort}`;
    cookieValue = uiCookieValue(options.token, cookieName);
  }
  const dropUnbusy = (): void => {
    for (const socket of [...sockets]) {
      if ((busy.get(socket) ?? 0) === 0) socket.destroy();
    }
  };
  const dropAll = (): void => {
    for (const socket of [...sockets]) socket.destroy();
  };
  let closing: Promise<void> | undefined;
  const url = `http://${hostname}:${boundPort}`;
  const loginBase = options.publicUrl === undefined ? url : normalizePublicUrl(options.publicUrl);
  return {
    port: boundPort,
    hostname,
    url,
    ...(options.ui === undefined || loginCode === undefined
      ? {}
      : { loginUrl: `${loginBase}/ui/login?code=${encodeURIComponent(loginCode)}` }),
    close(closeOptions) {
      closing ??= (async () => {
        stopping = true;
        // An open page's event stream must not hold the stop for the whole grace period.
        for (const close of [...viewStreams]) close();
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

function checkOptions(
  options: ServeHttpOptions,
  webhooks: readonly WebhookDefinition[],
  routes: readonly AppRoute[],
): void {
  if (typeof options.token !== "string" || options.token === "") {
    throw new Error("serveHttp() needs an API token; it does not start without one");
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65_535) {
    throw new Error(`serveHttp() needs a port between 0 and 65535, not ${String(options.port)}`);
  }
  if (options.hostname !== undefined && (typeof options.hostname !== "string" || options.hostname === "")) {
    throw new Error("serveHttp() needs a host name or none");
  }
  if (options.publicUrl !== undefined) normalizePublicUrl(options.publicUrl);
  if (
    options.ui !== undefined &&
    (typeof options.ui.page !== "string" || typeof options.ui.assets.get !== "function")
  ) {
    throw new Error("serveHttp() needs a UI built by ui/index.ts");
  }
  const seen = new Set<string>();
  for (const webhook of webhooks) {
    if (seen.has(webhook.path)) throw new Error(`Two webhooks use the path "${webhook.path}"`);
    seen.add(webhook.path);
    if (apiPath(webhook.path)) {
      throw new Error(`Webhook path "${webhook.path}" collides with the API`);
    }
  }
  checkAppRoutes(routes);
}

/** Whether a path is one of the API's own routes or below one. */
function apiPath(path: string): boolean {
  return (
    path === "/health" ||
    path === "/workflows" ||
    path === "/runs" ||
    path === "/sessions" ||
    path === "/session-groups" ||
    path === "/agents" ||
    path === "/executions" ||
    path === "/summary" ||
    path === "/info" ||
    path === "/workspaces" ||
    path.startsWith("/workspaces/") ||
    path === "/ui" ||
    path.startsWith("/ui/") ||
    path === "/app" ||
    path.startsWith("/app/") ||
    path.startsWith("/workflows/") ||
    path.startsWith("/runs/") ||
    path.startsWith("/sessions/")
  );
}

/** What the request handler needs to keep the UI's one-time login, cookie and open streams. */
type UiState = {
  login(): string | undefined;
  useLogin(): void;
  cookie(): { name: string; value: string } | undefined;
  isCookie(headers: IncomingHttpHeaders): boolean;
  addStream(close: () => void): boolean;
  removeStream(close: () => void): void;
};

async function handle(
  host: Host,
  options: ServeHttpOptions,
  webhooks: readonly WebhookDefinition[],
  routes: readonly AppRoute[],
  request: IncomingMessage,
  response: ServerResponse,
  ui: UiState,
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
  if (path === "/" && request.method === "GET") {
    if (options.ui === undefined) {
      sendError(response, 404, "Not found");
      return;
    }
    redirect(response, "/ui/");
    return;
  }
  if (path === "/ui" || path.startsWith("/ui/")) {
    await serveUi(options, ui, request, response, url);
    return;
  }
  const matchedRoute = matchAppRoute(routes, path);
  if (matchedRoute !== undefined) {
    await serveAppRoute(host, options, ui, matchedRoute.route, matchedRoute.subpath, request, response, url);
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
  const bearer = authorized(request.headers, options.token);
  const cookie = ui.isCookie(request.headers);
  let segments: string[];
  try {
    segments = path
      .split("/")
      .slice(1)
      .filter((segment) => segment !== "")
      .map((segment) => decodeURIComponent(segment));
  } catch {
    // A malformed path is still refused for lack of credentials before it is called a bad path.
    sendError(response, bearer || cookie ? 400 : 401, bearer || cookie ? "The path is not valid" : "Unauthorized");
    return;
  }
  // The cookie opens GET on read routes and same-origin POST on retry; every other mutation keeps the bearer rule.
  const cookieAllowed =
    cookie &&
    ((request.method === "GET" && isReadPath(segments)) ||
      (request.method === "POST" && isUiRetryPath(segments) && isSameOriginUiPost(request.headers)));
  if (!bearer && !cookieAllowed) {
    sendError(response, 401, "Unauthorized");
    return;
  }
  await serveApi(host, routes, request, response, url, segments, ui);
}

/** Serves one app-mounted route under `/app/...`, enforcing the host's Bearer token and UI cookie rules. */
async function serveAppRoute(
  host: Host,
  options: ServeHttpOptions,
  ui: UiState,
  route: AppRoute,
  subpath: string,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<void> {
  const bearer = authorized(request.headers, options.token);
  const cookie = ui.isCookie(request.headers);
  const isRead = request.method === "GET" || request.method === "HEAD";
  if (route.kind === "handler") {
    if (!bearer && !(route.auth === "read" && cookie && isRead)) {
      sendError(response, 401, "Unauthorized");
      return;
    }
    await route.handle({ host, request, response, url, subpath });
    if (!response.writableEnded && !response.headersSent) sendError(response, 404, "Not found");
    return;
  }
  if (subpath === "/api" || subpath.startsWith("/api/")) {
    if (!bearer && !(cookie && isRead)) {
      sendError(response, 401, "Unauthorized");
      return;
    }
    if (route.api === undefined) {
      sendError(response, 404, "Not found");
      return;
    }
    await route.api({ host, request, response, url, subpath: subpath.slice("/api".length) });
    if (!response.writableEnded && !response.headersSent) sendError(response, 404, "Not found");
    return;
  }
  if (request.method !== "GET") {
    sendError(response, 405, "Method not allowed");
    return;
  }
  if (subpath === "") {
    routeUiHeaders(response, route, "text/plain; charset=utf-8", "no-store");
    response.writeHead(303, { location: `${route.path}/${url.search}`, "content-length": 0 });
    response.end();
    return;
  }
  const key = subpath.slice(1);
  const asset = route.ui.assets.get(key);
  if (asset !== undefined) {
    routeUiHeaders(response, route, asset.type, "public, max-age=31536000, immutable");
    response.writeHead(200, { "content-length": asset.body.byteLength });
    response.end(asset.body);
    return;
  }
  if (subpath.startsWith("/assets/")) {
    sendError(response, 404, "Not found");
    return;
  }
  const page = Buffer.from(route.ui.page, "utf8");
  routeUiHeaders(response, route, "text/html; charset=utf-8", "no-store");
  response.writeHead(200, { "content-length": page.byteLength });
  response.end(page);
}

/** Security headers for one mounted dashboard UI, allowing only its declared extra CSP sources and referrer policy. */
function routeUiHeaders(
  response: ServerResponse,
  route: Extract<AppRoute, { kind: "ui" }>,
  type: string,
  cache: string,
): void {
  response.setHeader("content-security-policy", uiRouteCspHeader(route.csp));
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("referrer-policy", route.referrerPolicy ?? "no-referrer");
  response.setHeader("content-type", type);
  response.setHeader("cache-control", cache);
}

/** The one write route the web UI may invoke with its session cookie. */
function isUiRetryPath(segments: readonly string[]): boolean {
  return segments.length === 3 && segments[0] === "runs" && segments[2] === "retry";
}

/** Requires a custom header and same-origin browser headers so cross-site forms or pages cannot trigger a retry. */
function isSameOriginUiPost(headers: IncomingHttpHeaders): boolean {
  if (headers["x-pi-workflows-ui"] !== "1") return false;
  const site = headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") return false;
  const origin = headers.origin;
  if (origin !== undefined) {
    const host = headers.host;
    if (host === undefined || /[\s/@\\]/.test(host)) return false;
    try {
      const parsed = new URL(origin);
      if (new URL(`${parsed.protocol}//${host}`).host !== parsed.host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The API routes the UI cookie may read: GET only, and every route renders data and changes nothing. */
function isReadPath(segments: readonly string[]): boolean {
  const first = segments[0];
  const third = segments[2];
  if (first === "workflows") return segments.length === 1;
  if (
    first === "executions" ||
    first === "summary" ||
    first === "info" ||
    first === "workspaces" ||
    first === "session-groups" ||
    first === "agents"
  ) {
    return segments.length === 1;
  }
  if (first === "sessions") {
    if (segments.length === 1) return true;
    if (segments.length !== 3) return false;
    return third === "transcript" || third === "view" || third === "entries" || third === "context";
  }
  if (first !== "runs") return false;
  if (segments.length === 1) return true;
  if (segments.length === 2) return true;
  return segments.length === 3 && (third === "sessions" || third === "events");
}

/** The page, its assets and the one-time login; no API data, so none of this needs the bearer token. */
async function serveUi(
  options: ServeHttpOptions,
  ui: UiState,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<void> {
  if (options.ui === undefined) {
    sendError(response, 404, "Not found");
    return;
  }
  if (request.method !== "GET") {
    sendError(response, 405, "Method not allowed");
    return;
  }
  if (url.pathname === "/ui/login") {
    const expected = ui.login();
    const code = url.searchParams.get("code") ?? "";
    if (expected === undefined || code === "" || !constantTimeTextEqual(code, expected)) {
      const body = "Unauthorized";
      uiHeaders(response, "text/plain; charset=utf-8", "no-store");
      response.writeHead(401, { "content-length": Buffer.byteLength(body) });
      response.end(body);
      return;
    }
    ui.useLogin();
    const cookie = ui.cookie();
    if (cookie === undefined) {
      sendError(response, 500, "Internal error");
      return;
    }
    uiHeaders(response, "text/plain; charset=utf-8", "no-store");
    response.writeHead(303, {
      location: "/ui/",
      "set-cookie": `${cookie.name}=${cookie.value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`,
      "content-length": 0,
    });
    response.end();
    return;
  }
  if (url.pathname === "/ui") {
    redirect(response, "/ui/");
    return;
  }
  if (url.pathname.startsWith("/ui/")) {
    const key = url.pathname.slice("/ui/".length);
    const asset = options.ui.assets.get(key);
    if (asset !== undefined) {
      // Asset names carry their content hash, so a name always means the same bytes; the page itself is never stored.
      uiHeaders(response, asset.type, "public, max-age=31536000, immutable");
      response.writeHead(200, { "content-length": asset.body.byteLength });
      response.end(asset.body);
      return;
    }
    if (url.pathname.startsWith("/ui/assets/")) {
      sendError(response, 404, "Not found");
      return;
    }
  }
  // Every other path below /ui is the page: the browser routes on history.pushState.
  const page = Buffer.from(options.ui.page, "utf8");
  uiHeaders(response, "text/html; charset=utf-8", "no-store");
  response.writeHead(200, { "content-length": page.byteLength });
  response.end(page);
}

/** The UI's own origin only: no inline script or style, no remote anything, and its images may be data URLs. */
function uiHeaders(response: ServerResponse, type: string, cache: string): void {
  response.setHeader(
    "content-security-policy",
    // React writes style attributes (spacer heights, image boxes); the stylesheet itself is still own-origin only.
    "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; " +
      "img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; " +
      "object-src 'none'; frame-ancestors 'none'",
  );
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader("content-type", type);
  response.setHeader("cache-control", cache);
}

/** The cookie value: an HMAC of the API token and the port in the cookie's name, so a token change ends it. */
function uiCookieValue(token: string, cookieName: string): string {
  return createHmac("sha256", token).update(`pi-workflows-ui:${cookieName}`).digest("base64url");
}

function cookieMatches(headers: IncomingHttpHeaders, name: string, expected: string): boolean {
  const header = headers.cookie;
  if (header === undefined) return false;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at === -1) continue;
    if (part.slice(0, at).trim() !== name) continue;
    return constantTimeTextEqual(part.slice(at + 1).trim(), expected);
  }
  return false;
}

function redirect(response: ServerResponse, location: string): void {
  uiHeaders(response, "text/plain; charset=utf-8", "no-store");
  response.writeHead(303, { location, "content-length": 0 });
  response.end();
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
  routes: readonly AppRoute[],
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  segments: string[],
  ui: UiState,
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
  if (segments[0] === "executions" && segments.length === 1) {
    if (!method(request, response, "GET")) return;
    const query = executionQuery(url);
    if ("problem" in query) {
      sendError(response, 422, query.problem);
      return;
    }
    await searchAnswer(response, () => host.search.executions(query.value));
    return;
  }
  if (segments[0] === "summary" && segments.length === 1) {
    if (!method(request, response, "GET")) return;
    const query = summaryQuery(url);
    if ("problem" in query) {
      sendError(response, 422, query.problem);
      return;
    }
    await searchAnswer(response, () => host.search.summary(query.value));
    return;
  }
  if (segments[0] === "info" && segments.length === 1) {
    if (!method(request, response, "GET")) return;
    // Info always answers, also while the index starts or is unavailable.
    sendJson(response, 200, {
      ...(await host.search.info()),
      mcp: host.mcpServers(),
      routes: appRouteLinks(routes),
    });
    return;
  }
  if (segments[0] === "workspaces") {
    if (segments.length === 1) {
      if (!method(request, response, "GET")) return;
      sendJson(response, 200, { workspaces: await host.workspaces() });
      return;
    }
    if (segments.length === 2) {
      if (request.method !== "DELETE") {
        sendError(response, 405, "Method not allowed");
        return;
      }
      const id = runId(segments[1]);
      if (id === undefined) {
        sendError(response, 404, "Not found");
        return;
      }
      const result = await host.removeWorkspaces(id);
      if (result.result === "not_found") sendError(response, 404, "Not found");
      else if (result.result === "refused") sendError(response, 409, result.message);
      else sendJson(response, 200, { execution: id, result: result.result });
      return;
    }
    sendError(response, 404, "Not found");
    return;
  }
  if (segments[0] === "snapshots") {
    if (segments.length === 1) {
      if (!method(request, response, "GET")) return;
      sendJson(response, 200, await host.snapshots.list());
      return;
    }
    if (segments.length === 2 && segments[1] === "prune") {
      if (!method(request, response, "POST")) return;
      const body = await readBody(request);
      if (body.kind === "too_large") {
        sendError(response, 413, `The body is above ${MAX_BODY_BYTES} bytes`);
        return;
      }
      if (body.kind === "error") {
        sendError(response, 400, "The body could not be read");
        return;
      }
      let dryRun = false;
      if (body.bytes.length > 0) {
        const json = parseJson(body.bytes);
        const object = json === undefined ? undefined : jsonObject(json);
        if (object === undefined) {
          sendError(response, 400, "The body must be a JSON object");
          return;
        }
        const value = object["dryRun"];
        if (value !== undefined && typeof value !== "boolean") {
          sendError(response, 400, "dryRun must be a boolean");
          return;
        }
        dryRun = value === true;
      }
      sendJson(response, 200, await host.snapshots.prune({ dryRun }));
      return;
    }
    sendError(response, 404, "Not found");
    return;
  }
  if (segments[0] === "sessions" && segments.length === 1) {
    if (!method(request, response, "GET")) return;
    const query = sessionQuery(url);
    if ("problem" in query) {
      sendError(response, 422, query.problem);
      return;
    }
    await searchAnswer(response, () => host.search.sessions(query.value));
    return;
  }
  if (segments[0] === "session-groups" && segments.length === 1) {
    if (!method(request, response, "GET")) return;
    const query = sessionGroupsQuery(url);
    if ("problem" in query) {
      sendError(response, 422, query.problem);
      return;
    }
    await searchAnswer(response, () => host.search.sessionGroups(query.value));
    return;
  }
  if (segments[0] === "agents" && segments.length === 1) {
    if (!method(request, response, "GET")) return;
    await searchAnswer(response, () => host.search.agents());
    return;
  }
  if (segments[0] === "schedules") {
    await serveSchedules(host, request, response, segments);
    return;
  }
  if (segments[0] === "settings") {
    await serveSettings(host, request, response, url, segments);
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
    if (segments.length === 3 && (segments[2] === "pause" || segments[2] === "resume")) {
      if (!method(request, response, "POST")) return;
      const action = segments[2];
      const body = await readRunBody(request, response, action);
      if (!body.ok) return;
      sendPause(response, { id }, await host.runs[action](id, body.by === undefined ? undefined : { by: body.by }));
      return;
    }
    if (segments.length === 3 && segments[2] === "retry") {
      if (!method(request, response, "POST")) return;
      const body = await readRunBody(request, response, "retry");
      if (!body.ok) return;
      const result = await host.runs.retry(id, body.by === undefined ? undefined : { by: body.by });
      if (result.result === "not_found") sendError(response, 404, "Not found");
      else if (result.result === "refused") sendError(response, 422, result.message);
      else sendJson(response, 202, { id: result.id, started: result.started });
      return;
    }
    if (segments.length === 3 && segments[2] === "branch") {
      if (!method(request, response, "POST")) return;
      const body = await readRunBody(request, response, "branch");
      if (!body.ok || body.from === undefined) return;
      const result = await host.runs.branch(id, {
        from: body.from,
        ...(body.by === undefined ? {} : { by: body.by }),
      });
      if (result.result === "not_found") sendError(response, 404, "Not found");
      else if (result.result === "refused") sendError(response, 422, result.message);
      else sendJson(response, 202, { id: result.id, started: result.started });
      return;
    }
    if (segments.length === 4 && segments[2] === "snapshots") {
      const action = segments[3];
      if (action !== "pin" && action !== "unpin" && action !== "drop") {
        sendError(response, 404, "Not found");
        return;
      }
      if (!method(request, response, "POST")) return;
      if (action === "drop") {
        const result = await host.snapshots.drop(id);
        if (result.result === "not_found") sendError(response, 404, "Not found");
        else if (result.result === "refused") sendError(response, 422, result.message);
        else sendJson(response, 200, result);
        return;
      }
      const result = action === "pin" ? await host.snapshots.pin(id) : await host.snapshots.unpin(id);
      if (result.result === "not_found") sendError(response, 404, "Not found");
      else if (result.result === "refused") sendError(response, 422, result.message);
      else sendJson(response, 200, result);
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
  if (segments[0] === "sessions" && segments.length === 3 && segments[2] === "context") {
    if (!method(request, response, "GET")) return;
    const conversation = conversationId(segments[1]);
    if (conversation === undefined || !(await isSession(host, conversation))) {
      sendError(response, 404, "Not found");
      return;
    }
    const context = await host.runs.sessionContext(conversation);
    if (context === undefined) sendError(response, 404, "Not found");
    else sendJson(response, 200, context);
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
  if (segments[0] === "sessions" && segments.length === 3 && segments[2] === "view") {
    if (!method(request, response, "GET")) return;
    const conversation = conversationId(segments[1]);
    if (conversation === undefined || !(await isSession(host, conversation))) {
      sendError(response, 404, "Not found");
      return;
    }
    await sessionView(host, request, response, conversation, ui);
    return;
  }
  if (segments[0] === "sessions" && segments.length === 3 && segments[2] === "entries") {
    if (!method(request, response, "GET")) return;
    const conversation = conversationId(segments[1]);
    if (conversation === undefined || !(await isSession(host, conversation))) {
      sendError(response, 404, "Not found");
      return;
    }
    await sessionEntries(host, response, url, conversation);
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

/** Whether a conversation is one the framework wrote as a session: its document names an existing run. */
async function isSession(host: Host, conversation: ConversationId): Promise<boolean> {
  const session = await host.session(conversation);
  if (session === undefined) return false;
  // A session stores its execution's run ID as a number.
  return (await host.runs.get(session.executionId as RunId)) !== undefined;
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
  if (!(await isSession(host, conversation))) {
    sendError(response, 404, "Not found");
    return;
  }
  const entries = await host.runs.transcript(conversation, page.query);
  sendJson(response, 200, entries);
}

/**
 * One session as server-sent events: the whole view first, then at most four deltas a second. A slow reader's pending
 * views are folded into one, and closing the page ends the watch.
 */
async function sessionView(
  host: Host,
  request: IncomingMessage,
  response: ServerResponse,
  conversation: ConversationId,
  ui: UiState,
): Promise<void> {
  const controller = new AbortController();
  const context = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
  let watch: ConversationWatch | undefined;
  try {
    watch = await host.watchSession(conversation, context);
  } catch (error) {
    host.report(error, { kind: "http" });
    sendError(response, 500, "Internal error");
    return;
  }
  if (watch === undefined) {
    controller.abort();
    sendError(response, 404, "Not found");
    return;
  }
  // The client may leave while the session and watch are being read: do not register a stream nobody sees.
  if (request.destroyed || response.destroyed || response.writableEnded) {
    controlledStop(watch, controller);
    return;
  }
  let ended = false;
  let blocked = false;
  let blockedHearts = 0;
  let pending: ConversationView | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  /** Where the last event left the client: the newest entry and the documents it has. */
  let newest = watch.value.entries.at(-1)?.id;
  let docs = watch.value.docs;

  const close = (): void => {
    if (ended) return;
    ended = true;
    if (timer !== undefined) clearTimeout(timer);
    if (heartbeat !== undefined) clearInterval(heartbeat);
    controlledStop(watch, controller);
    ui.removeStream(close);
    if (!response.writableEnded) response.end();
  };
  const write = (event: string, value: unknown): boolean =>
    response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
  /** The next event: only the entries the client lacks and only the documents that changed. */
  const delta = (view: ConversationView): { payload: Record<string, unknown>; empty: boolean } => {
    const from = newest;
    const entries = from === undefined ? [...view.entries] : view.entries.filter((entry) => entry.id > from);
    const changed: Record<string, ConversationView["docs"][string]> = {};
    for (const [kind, value] of Object.entries(view.docs)) {
      if (docs[kind] !== value) changed[kind] = value;
    }
    const previousKeys = Object.keys(docs);
    const nextKeys = Object.keys(view.docs);
    const sameKeys =
      previousKeys.length === nextKeys.length && nextKeys.every((key) => Object.hasOwn(docs, key));
    const nextNewest = view.entries.at(-1)?.id;
    if (nextNewest !== undefined && (newest === undefined || nextNewest > newest)) newest = nextNewest;
    docs = view.docs;
    return {
      payload: {
        conversation: view.conversation,
        entries,
        ...(view.before === undefined ? {} : { before: view.before }),
        docs: changed,
        docKeys: nextKeys,
      },
      empty: entries.length === 0 && Object.keys(changed).length === 0 && sameKeys,
    };
  };
  const flush = (): void => {
    timer = undefined;
    if (ended || blocked || pending === undefined) return;
    const view = pending;
    pending = undefined;
    const next = delta(view);
    if (next.empty) return;
    if (!write("delta", next.payload)) blocked = true;
  };
  const schedule = (): void => {
    if (timer === undefined && !ended) timer = setTimeout(flush, VIEW_EVENT_MS);
  };

  if (!ui.addStream(close)) {
    // close() began while this stream was still opening: it ends now, without holding the grace wait.
    close();
    return;
  }
  response.once("close", close);
  response.once("finish", close);
  request.once("aborted", close);
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  response.flushHeaders();
  // A reconnect always starts from a whole view; later events carry deltas.
  if (!write("view", watch.value)) blocked = true;
  response.on("drain", () => {
    blocked = false;
    blockedHearts = 0;
    if (pending !== undefined) schedule();
  });
  // A vanished client is noticed by a comment line; two heartbeats blocked in a row mean the reader is gone.
  if (!ended) {
    heartbeat = setInterval(() => {
      if (ended) return;
      if (blocked) {
        blockedHearts++;
        if (blockedHearts >= 2) close();
        return;
      }
      blockedHearts = 0;
      if (!response.write(": keep-alive\n\n")) blocked = true;
    }, HEARTBEAT_MS);
  }
  watch.start(async (call) => {
    if (ended) return;
    if (call.kind === "failed") {
      // The client reconnects and gets a whole view again.
      close();
      return;
    }
    pending = call.value;
    schedule();
  });
  void watch.closed.then(close, close);
}

/** Ends one live view: its context aborts the watch, and the watch is stopped even if the abort lags. */
function controlledStop(watch: ConversationWatch | undefined, controller: AbortController): void {
  controller.abort();
  if (watch !== undefined) void watch.stop();
}

/** A session's entries for `loadEarlier()` and `fillGap()`: min and max inclusive, at most 100 a page. */
async function sessionEntries(
  host: Host,
  response: ServerResponse,
  url: URL,
  conversation: ConversationId,
): Promise<void> {
  const query = entryQuery(url);
  if ("problem" in query) {
    sendError(response, 422, query.problem);
    return;
  }
  const page = await host.sessionEntries(conversation, query.query, query.limit, BACKGROUND_CONTEXT);
  sendJson(response, 200, { entries: page.items, more: page.next !== undefined });
}

/** `min`, `max`, `order` and `limit` of one earlier page; `EntryLoader`'s query through the API. */
function entryQuery(
  url: URL,
): { query: Omit<EntryQuery, "conversationId">; limit: number } | { problem: string } {
  const min = entryBound(url, "min");
  if ("problem" in min) return min;
  const max = entryBound(url, "max");
  if ("problem" in max) return max;
  const orderText = url.searchParams.get("order");
  if (orderText !== null && orderText !== "ascending" && orderText !== "descending") {
    return { problem: `Invalid order: ${orderText}` };
  }
  const limitText = url.searchParams.get("limit");
  const limit = limitText === null ? 50 : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return { problem: `Invalid limit: ${String(limitText)}; it must be 1 to 100` };
  }
  return {
    query: {
      // The route checks the numeric shape; Durable's ID is a branded number.
      ...(min.value === undefined ? {} : { minEntryId: min.value as EntryId }),
      ...(max.value === undefined ? {} : { maxEntryId: max.value as EntryId }),
      ...(orderText === null ? {} : { order: orderText }),
    },
    limit,
  };
}

function entryBound(url: URL, name: "min" | "max"): { value?: number } | { problem: string } {
  const text = url.searchParams.get(name);
  if (text === null) return {};
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
    return { problem: `Invalid ${name}: ${text}` };
  }
  // An entry ID is the numeric Durable ID.
  return { value: Number(text) };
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
    const json = webhook.page === true && raw.method === "GET" && raw.body === "" ? null : parseJson(body.bytes);
    if (json === undefined) {
      sendError(response, 400, "The body is not JSON");
      return;
    }
    const handled = await withTimeLimit(
      () => webhook.handle({ ...raw, json }, host.miniApps),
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
  if (action.kind === "answer") {
    response.writeHead(action.status, { "cache-control": "no-store", ...action.headers, "content-length": Buffer.byteLength(action.body) });
    response.end(action.body);
    return;
  }
  if (action.kind === "reply") {
    await performReply(host, webhook, action, response);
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
      await tellDone(host, webhook, action.done?.());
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
    await tellDone(host, webhook, action.done?.());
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

/** The request is answered by now, so a failure to tell the person's app is only reported. */
async function tellDone(host: Host, webhook: WebhookDefinition, told: Promise<void> | undefined): Promise<void> {
  await told?.catch((error: unknown) => host.report(error, { kind: "webhook", path: webhook.path }));
}

/** A session is ending only for a moment: the reply waits for it, or the sender is asked to send it again. */
async function performReply(
  host: Host,
  webhook: WebhookDefinition,
  action: Extract<WebhookAction, { kind: "reply" }>,
  response: ServerResponse,
): Promise<void> {
  const until = Date.now() + REPLY_WAIT_MS;
  for (;;) {
    const result = await host.runs.reply(action, { trigger: { kind: "webhook", name: webhook.path } });
    if (result.result !== "ending") {
      sendJson(response, 202, result);
      await tellDone(host, webhook, action.done?.(result));
      return;
    }
    if (Date.now() > until) {
      sendError(response, 503, "The session is ending; send the message again");
      return;
    }
    await delay(REPLY_RETRY_MS);
  }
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

/** The search knows idle runs too. */
function isShownStatus(value: string): value is ShownStatus {
  return value === "idle" || isRunStatus(value);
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

/** Answers one search request; a bad filter is a 422 and an index that is not open a 503. */
async function searchAnswer(response: ServerResponse, work: () => Promise<unknown>): Promise<void> {
  let value: unknown;
  try {
    value = await work();
  } catch (error) {
    if (error instanceof BadFilter) {
      sendError(response, 422, error.message);
      return;
    }
    if (error instanceof IndexUnavailable) {
      sendError(response, 503, error.message);
      return;
    }
    throw error;
  }
  sendJson(response, 200, value);
}

function executionQuery(url: URL): { value: ExecutionQuery } | { problem: string } {
  const workflow = url.searchParams.get("workflow");
  if (workflow !== null && workflow === "") return { problem: "Invalid workflow: it must not be empty" };
  const versionText = url.searchParams.get("version");
  let version: number | undefined;
  if (versionText !== null) {
    const parsed = integerText(versionText);
    if (parsed === undefined || parsed < 1) return { problem: `Invalid version: ${versionText}` };
    version = parsed;
  }
  const status = url.searchParams.get("status");
  if (status !== null && !isShownStatus(status)) return { problem: `Invalid status: ${status}` };
  let tags: Record<string, string> | undefined;
  for (const entry of url.searchParams.getAll("tag")) {
    const at = entry.indexOf("=");
    if (at <= 0) return { problem: `Invalid tag: "${entry}" must be key=value` };
    const key = entry.slice(0, at);
    const value = entry.slice(at + 1);
    const problem = tagProblem(key, value);
    if (problem !== undefined) return { problem: `Invalid tag "${key}": ${problem}` };
    const earlier = tags?.[key];
    if (earlier !== undefined && earlier !== value) {
      return { problem: `Invalid tag "${key}": it is given twice with different values` };
    }
    tags = tags ?? {};
    tags[key] = value;
  }
  let trigger: { kind: TriggerKind; name?: string } | undefined;
  const triggerText = url.searchParams.get("trigger");
  if (triggerText !== null) {
    const at = triggerText.indexOf(":");
    const kind = at === -1 ? triggerText : triggerText.slice(0, at);
    if (!isTriggerKind(kind)) return { problem: `Invalid trigger: ${triggerText}` };
    const name = at === -1 ? undefined : triggerText.slice(at + 1);
    if (name !== undefined && name === "") return { problem: `Invalid trigger name: ${triggerText}` };
    trigger = { kind, ...(name === undefined ? {} : { name }) };
  }
  const paused = url.searchParams.get("paused");
  if (paused !== null && paused !== "true" && paused !== "false") {
    return { problem: `Invalid paused: ${paused} must be true or false` };
  }
  const startKey = url.searchParams.get("startKey");
  if (startKey !== null && startKey === "") return { problem: "Invalid startKey: it must not be empty" };
  const since = timeParam(url, "since");
  if ("problem" in since) return since;
  const until = timeParam(url, "until");
  if ("problem" in until) return until;
  const page = pageQuery(url);
  if ("problem" in page) return { problem: page.problem };
  return {
    value: {
      ...(workflow === null ? {} : { workflow }),
      ...(version === undefined ? {} : { version }),
      ...(status === null ? {} : { status }),
      ...(paused === null ? {} : { paused: paused === "true" }),
      ...(tags === undefined ? {} : { tags }),
      ...(trigger === undefined ? {} : { trigger }),
      ...(startKey === null ? {} : { startKey }),
      ...(since.value === undefined ? {} : { since: since.value }),
      ...(until.value === undefined ? {} : { until: until.value }),
      ...page.query,
    },
  };
}

function sessionQuery(url: URL): { value: SessionQuery } | { problem: string } {
  const executionText = url.searchParams.get("execution");
  let execution: number | undefined;
  if (executionText !== null) {
    const parsed = integerText(executionText);
    if (parsed === undefined || parsed < 1) return { problem: `Invalid execution: ${executionText}` };
    execution = parsed;
  }
  const workflow = url.searchParams.get("workflow");
  if (workflow !== null && workflow === "") return { problem: "Invalid workflow: it must not be empty" };
  const agent = url.searchParams.get("agent");
  if (agent !== null && agent === "") return { problem: "Invalid agent: it must not be empty" };
  let model: { provider?: string; modelId: string } | undefined;
  const modelText = url.searchParams.get("model");
  if (modelText !== null) {
    if (modelText === "") return { problem: "Invalid model: it must not be empty" };
    const at = modelText.indexOf("/");
    if (at === -1) model = { modelId: modelText };
    else {
      const provider = modelText.slice(0, at);
      const modelId = modelText.slice(at + 1);
      if (provider === "" || modelId === "") return { problem: `Invalid model: ${modelText}` };
      model = { provider, modelId };
    }
  }
  const since = timeParam(url, "since");
  if ("problem" in since) return since;
  const until = timeParam(url, "until");
  if ("problem" in until) return until;
  const page = pageQuery(url);
  if ("problem" in page) return { problem: page.problem };
  return {
    value: {
      ...(execution === undefined ? {} : { execution }),
      ...(workflow === null ? {} : { workflow }),
      ...(agent === null ? {} : { agent }),
      ...(model === undefined ? {} : { model }),
      ...(since.value === undefined ? {} : { since: since.value }),
      ...(until.value === undefined ? {} : { until: until.value }),
      ...page.query,
    },
  };
}

/** The sidebar's filters: text at most 200 characters, agent names, running, and a `created:id` cursor. */
function sessionGroupsQuery(url: URL): { value: SessionGroupsQuery } | { problem: string } {
  const text = url.searchParams.get("text");
  if (text !== null && text.length > 200) {
    return { problem: `Invalid text: at most 200 characters, not ${text.length}` };
  }
  const agents: string[] = [];
  for (const agent of url.searchParams.getAll("agent")) {
    if (agent === "") return { problem: "Invalid agent: it must not be empty" };
    if (!agents.includes(agent)) agents.push(agent);
  }
  const runningText = url.searchParams.get("running");
  if (runningText !== null && runningText !== "true") return { problem: `Invalid running: ${runningText}` };
  const limitText = url.searchParams.get("limit");
  let limit: number | undefined;
  if (limitText !== null) {
    const parsed = integerText(limitText);
    if (parsed === undefined || parsed < 1 || parsed > 100) {
      return { problem: `Invalid limit: ${limitText} (at most 100)` };
    }
    limit = parsed;
  }
  const cursor = url.searchParams.get("cursor");
  if (cursor !== null && !groupCursorText(cursor)) return { problem: `Invalid cursor: ${cursor}` };
  return {
    value: {
      ...(text === null ? {} : { text }),
      ...(agents.length === 0 ? {} : { agents }),
      ...(runningText === null ? {} : { running: true }),
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === null ? {} : { cursor }),
    },
  };
}

function groupCursorText(text: string): boolean {
  const match = /^(\d+):(\d+)$/.exec(text);
  if (match === null) return false;
  return Number.isSafeInteger(Number(match[1])) && Number.isSafeInteger(Number(match[2]));
}

function summaryQuery(url: URL): { value: SummaryQuery } | { problem: string } {
  const since = timeParam(url, "since");
  if ("problem" in since) return since;
  const until = timeParam(url, "until");
  if ("problem" in until) return until;
  return {
    value: {
      ...(since.value === undefined ? {} : { since: since.value }),
      ...(until.value === undefined ? {} : { until: until.value }),
    },
  };
}

/** Times come as epoch milliseconds or ISO 8601 text. */
function timeParam(url: URL, name: string): { value: number | undefined } | { problem: string } {
  const text = url.searchParams.get(name);
  if (text === null) return { value: undefined };
  const parsed = /^\d+$/.test(text) ? Number(text) : Date.parse(text);
  if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed)) return { problem: `Invalid ${name}: ${text}` };
  return { value: parsed };
}

function integerText(text: string): number | undefined {
  if (!/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

function isTriggerKind(value: string): value is TriggerKind {
  return value === "manual" || value === "webhook" || value === "schedule" || value === "retry" || value === "branch";
}

type RunBody = { ok: true; from?: string; by?: string } | { ok: false };

/** `GET /schedules` and `POST /schedules/:name/pause|resume`. */
async function serveSchedules(
  host: Host,
  request: IncomingMessage,
  response: ServerResponse,
  segments: readonly string[],
): Promise<void> {
  const [, name, action] = segments;
  if (name === undefined) {
    if (!method(request, response, "GET")) return;
    sendJson(response, 200, { schedules: await host.schedules.list() });
    return;
  }
  if (segments.length !== 3 || (action !== "pause" && action !== "resume")) {
    sendError(response, 404, "Not found");
    return;
  }
  if (!method(request, response, "POST")) return;
  const body = await readRunBody(request, response, action);
  if (!body.ok) return;
  sendPause(response, { name }, await host.schedules[action](name, body.by === undefined ? undefined : { by: body.by }));
}

/**
 * `GET /settings`, `GET /settings/:name/changes|measure`, and `POST /settings/:name/set|reset|undo|lock|unlock` with an
 * optional `by` and `reason`; `set` takes the `value`, `measure` the number `n` of a change.
 */
async function serveSettings(
  host: Host,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  segments: readonly string[],
): Promise<void> {
  const { settings } = host;
  const [, name, action] = segments;
  if (name === undefined) {
    if (!method(request, response, "GET")) return;
    sendJson(response, 200, { settings: await settings.list() });
    return;
  }
  if (segments.length !== 3) {
    sendError(response, 404, "Not found");
    return;
  }
  if (action === "changes") {
    if (!method(request, response, "GET")) return;
    const changes = await settings.changes(name);
    if (changes === undefined) sendError(response, 404, "Not found");
    else sendJson(response, 200, { changes });
    return;
  }
  if (action === "measure") {
    if (!method(request, response, "GET")) return;
    if (await settings.changes(name) === undefined) {
      sendError(response, 404, "Not found");
      return;
    }
    const n = url.searchParams.get("n");
    if (n !== null && !/^[1-9]\d{0,14}$/.test(n)) {
      sendError(response, 422, "n must be the number of a change");
      return;
    }
    await searchAnswer(response, async () => ({ measure: await settings.measure(name, n === null ? undefined : Number(n)) ?? null }));
    return;
  }
  if (action !== "set" && action !== "reset" && action !== "undo" && action !== "lock" && action !== "unlock") {
    sendError(response, 404, "Not found");
    return;
  }
  if (!method(request, response, "POST")) return;
  const json = await readJsonBody(request, response);
  if (json === undefined) return;
  const body = jsonObject(json);
  const by = body?.["by"];
  const reason = body?.["reason"];
  if (body === undefined || !isOptionalText(by) || !isOptionalText(reason) || (action === "set" && !Object.hasOwn(body, "value"))) {
    sendError(response, 400, "The body must be a JSON object, with a value for set, and by and reason as texts if given");
    return;
  }
  const options = { ...(by === undefined ? {} : { by }), ...(reason === undefined ? {} : { reason }) };
  if (action === "set") sendSetting(response, await settings.set(name, body["value"], options));
  else if (action === "unlock") sendSetting(response, await settings.unlock(name));
  else sendSetting(response, await settings[action](name, options));
}

function isOptionalText(value: JsonValue | undefined): value is string | undefined {
  return value === undefined || (typeof value === "string" && value !== "" && value.length <= 1_000);
}

function sendSetting(response: ServerResponse, answer: SettingResult): void {
  if (answer.result === "not_found") sendError(response, 404, "Not found");
  else if (answer.result === "refused") sendError(response, 422, answer.message);
  else sendJson(response, 200, answer.setting);
}

/** The answer of a pause or a resume, with what was paused in front. */
function sendPause(response: ServerResponse, what: { id: RunId } | { name: string }, result: PauseResult): void {
  if (result.result === "not_found") sendError(response, 404, "Not found");
  else if (result.result === "refused") sendError(response, 422, result.message);
  else sendJson(response, 200, { ...what, result: result.result, changed: result.changed });
}

/** The body of these requests: an optional `by`, and for a branch the `from` operation key. */
async function readRunBody(
  request: IncomingMessage,
  response: ServerResponse,
  kind: "retry" | "branch" | "pause" | "resume",
): Promise<RunBody> {
  const body = await readBody(request);
  if (body.kind === "too_large") {
    sendError(response, 413, `The body is above ${MAX_BODY_BYTES} bytes`);
    return { ok: false };
  }
  if (body.kind === "error") {
    sendError(response, 400, "The body could not be read");
    return { ok: false };
  }
  if (body.bytes.length === 0) {
    if (kind !== "branch") return { ok: true };
    sendError(response, 400, "A branch needs the operation key it starts from");
    return { ok: false };
  }
  const json = parseJson(body.bytes);
  if (json === undefined) {
    sendError(response, 400, "The body is not JSON");
    return { ok: false };
  }
  const object = jsonObject(json);
  if (object === undefined) {
    sendError(response, 400, "The body must be a JSON object");
    return { ok: false };
  }
  const from = object["from"];
  if (kind === "branch" && (typeof from !== "string" || from === "")) {
    sendError(response, 400, "A branch needs the operation key it starts from");
    return { ok: false };
  }
  const by = object["by"];
  if (by !== undefined && (typeof by !== "string" || by === "")) {
    sendError(response, 400, `A ${kind}'s by must be a non-empty string`);
    return { ok: false };
  }
  return {
    ok: true,
    ...(typeof from === "string" ? { from } : {}),
    ...(typeof by === "string" ? { by } : {}),
  };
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

/** Validates an external base URL and strips trailing slashes so paths join cleanly. */
export function normalizePublicUrl(value: string): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`publicUrl must be a valid http:// or https:// URL, not ${JSON.stringify(value)}`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("publicUrl must not contain credentials");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.search !== "" || parsed.hash !== "") {
    throw new Error(`publicUrl must be an http:// or https:// URL without query or fragment, not ${JSON.stringify(value)}`);
  }
  return parsed.href.replace(/\/+$/, "");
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
