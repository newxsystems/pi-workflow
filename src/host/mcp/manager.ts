// The MCP instances of one host: clients, processes and their idle end; no durable state lives here.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationId } from "@earendil-works/pi-durable";
import { definitionSecrets, type McpServerDefinition } from "./definitions.ts";
import { openMcpClient, type OpenedMcpClient } from "./client.ts";
import { isEnvironmentReference } from "../../engine/environments.ts";
import type { EnvironmentDefinition, EnvironmentReference, EnvironmentScope } from "../../engine/environments.ts";
import { errorText } from "../../engine/bounds.ts";
import { boundedServerText, lockedToolText, type McpLockedTool, type McpLock } from "./lock.ts";
import type { LlmContent } from "@earendil-works/pi-mcp";
import { limitMcpContent, normalizeMcpInputSchema, toLlmContent } from "@earendil-works/pi-mcp";
import {
  McpOAuthAuthorizationRequiredError,
  McpRefreshLockBusyError,
} from "@earendil-works/pi-mcp/oauth";
import { McpAuthRequiredError } from "@earendil-works/pi-mcp";
import { schemaProblem } from "../../engine/schema.ts";
import { authTokenSecrets } from "./oauth-store.ts";

const IDLE_MS = 10 * 60_000;
const TOTAL_CALL_MS = 10 * 60_000;
const START_RETRY_MS = 1_000;

export type McpSession = {
  conversationId: ConversationId;
  executionId: number;
  environment: JsonValue;
};

export type McpServerState = {
  server: string;
  place: "docker" | "host" | "remote";
  state: "idle" | "starting" | "ready" | "sign_in" | "failed";
  lastError: string | null;
};

export type McpCallResult = {
  content: LlmContent[];
  isError: boolean;
};

type Instance = {
  key: string;
  server: string;
  definition: McpServerDefinition;
  place: "docker" | "host" | "remote";
  executionId: number;
  opened: OpenedMcpClient;
  active: number;
  lastUsed: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  closed: boolean;
  /** The transport error that made this instance unusable, for the call it interrupted. */
  transportError: string | undefined;
};

export type McpManagerOptions = {
  databaseId: string;
  definitions: ReadonlyMap<string, McpServerDefinition>;
  lock: McpLock;
  authFile?: string;
  environments: ReadonlyMap<string, EnvironmentDefinition>;
  report: (server: string, error: unknown) => void;
  now?: () => number;
};

/** The MCP manager of one open host. */
export class McpManager {
  readonly #options: McpManagerOptions;
  readonly #instances = new Map<string, Instance>();
  readonly #starting = new Map<string, Promise<Instance>>();
  readonly #lastFailure = new Map<string, { at: number; message: string }>();
  readonly #states = new Map<string, McpServerState>();
  #closed = false;

  constructor(options: McpManagerOptions) {
    this.#options = options;
    for (const [server, definition] of options.definitions) {
      this.#states.set(server, { server, place: placeOf(definition), state: "idle", lastError: null });
    }
  }

  /** One server's newest state, without secrets. */
  info(): McpServerState[] {
    return [...this.#states.values()].sort((left, right) => left.server.localeCompare(right.server));
  }

  /** Why an agent's sandbox servers cannot run in this session's environment, or undefined. */
  checkEnvironment(definition: { readonly mcp: Readonly<Record<string, readonly string[] | "*">> }, environment: JsonValue): string | undefined {
    for (const server of Object.keys(definition.mcp)) {
      const serverDefinition = this.#options.definitions.get(server);
      if (serverDefinition === undefined || serverDefinition.transport !== "stdio" ||
          serverDefinition.environment !== "docker") continue;
      const problem = dockerReferenceProblem(server, serverDefinition, environment);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }

  /** One locked tool call; every failure is an error result for the model, never a thrown tool. */
  async call(
    server: string,
    tool: McpLockedTool,
    args: Record<string, unknown>,
    session: McpSession,
    context: Context,
  ): Promise<McpCallResult> {
    const definition = this.#options.definitions.get(server);
    if (definition === undefined) {
      return errorResult(`MCP server "${server}" is not configured`);
    }
    const locked = this.#options.lock.servers[server];
    if (locked === undefined) {
      return errorResult(`MCP server "${server}" is not in the lock file; run: pi-workflows mcp pull <app file>`);
    }
    const normalized = normalizeMcpInputSchema(tool.inputSchema as Record<string, unknown>); // the lock holds an object schema
    const argumentProblem = schemaProblem(normalized, args);
    if (argumentProblem !== undefined) {
      return errorResult(`Arguments for MCP tool "${tool.name}" do not match its locked schema: ${argumentProblem}`);
    }
    let instance: Instance;
    try {
      instance = await this.#instance(server, definition, session, context);
    } catch (error) {
      const secrets = await this.#secrets(server, definitionSecrets(definition));
      const message = this.#message(server, error, definition, secrets);
      return errorResult(
        this.#states.get(server)?.state === "sign_in"
          ? `${message}\nRun: pi-workflows mcp login <app file> ${server}`
          : message,
      );
    }
    const sealed = this.#seal(instance, context);
    instance.active++;
    instance.lastUsed = this.now();
    this.#clearTimer(instance);
    const total = setTimeout(() => {
      sealed.controller.abort(new Error(`MCP server "${server}" did not answer within ${TOTAL_CALL_MS} ms`));
    }, TOTAL_CALL_MS);
    try {
      const result = await instance.opened.client.callTool(tool.name, args, {
        signal: sealed.signal,
        timeoutMs: definition.progressTimeoutMs ?? 60_000,
        onProgress: () => {
          // The client renews its own per-request timeout on progress.
        },
      });
      const content = await limitMcpContent(toLlmContent(result));
      const secrets = await this.#secrets(server, instance.opened.secrets);
      const output = redactContent(content.content, secrets);
      this.#markState(server, "ready", null);
      return {
        content: output.length > 0 ? output : [{ type: "text", text: "The MCP server returned no content" }],
        isError: result.isError === true,
      };
    } catch (error) {
      const secrets = await this.#secrets(server, instance.opened.secrets);
      const message = this.#message(server, instance.transportError ?? error, definition, secrets);
      this.#markState(server, authProblem(error) ? "sign_in" : "failed", message);
      if (authProblem(error)) {
        return errorResult(`${message}\nRun: pi-workflows mcp login <app file> ${server}`);
      }
      return errorResult(message);
    } finally {
      clearTimeout(total);
      instance.active--;
      instance.lastUsed = this.now();
      if (instance.active === 0) this.#armTimer(instance);
    }
  }

  /** An execution ended: its sandbox instances end now. */
  async executionEnded(executionId: number): Promise<void> {
    for (const instance of [...this.#instances.values()]) {
      if (instance.place === "docker" && instance.executionId === executionId) await this.#closeInstance(instance);
    }
  }

  /** Closes every client and process; containers are the environment's business. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const instance of [...this.#instances.values()]) await this.#closeInstance(instance);
    this.#instances.clear();
    this.#starting.clear();
  }

  now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  async #instance(
    server: string,
    definition: McpServerDefinition,
    session: McpSession,
    context: Context,
  ): Promise<Instance> {
    if (this.#closed) throw new Error("The MCP manager is closed");
    const key = instanceKey(server, definition, session);
    const existing = this.#instances.get(key);
    if (existing !== undefined && !existing.closed) return existing;
    const failed = this.#lastFailure.get(key);
    if (failed !== undefined && this.now() - failed.at < START_RETRY_MS) {
      throw new Error(failed.message);
    }
    const starting = this.#starting.get(key);
    if (starting !== undefined) return starting;
    const startingNow = this.#start(key, server, definition, session, context);
    this.#starting.set(key, startingNow);
    try {
      return await startingNow;
    } finally {
      this.#starting.delete(key);
    }
  }

  async #start(
    key: string,
    server: string,
    definition: McpServerDefinition,
    session: McpSession,
    context: Context,
  ): Promise<Instance> {
    this.#markState(server, "starting", null);
    const place = placeOf(definition);
    let opened: OpenedMcpClient;
    try {
      const environment = sandboxEnvironment(server, definition, session, this.#options.environments, this.#options.databaseId);
      opened = await openMcpClient({
        server,
        definition,
        ...(environment === undefined ? {} : {
          environment: environment.definition,
          reference: environment.reference,
          scope: environment.scope,
        }),
        ...(this.#options.authFile === undefined ? {} : { authFile: this.#options.authFile }),
        onAuthRequired: () => {
          this.#markState(server, "sign_in", `MCP server "${server}" needs sign-in; run: pi-workflows mcp login <app file> ${server}`);
        },
      });
    } catch (error) {
      const secrets = await this.#secrets(server, definitionSecrets(definition));
      const message = this.#message(server, error, definition, secrets);
      this.#lastFailure.set(key, { at: this.now(), message });
      this.#markState(server, authProblem(error) ? "sign_in" : "failed", message);
      throw new Error(message);
    }
    const instance: Instance = {
      key,
      server,
      definition,
      place,
      executionId: session.executionId,
      opened,
      active: 0,
      lastUsed: this.now(),
      timer: undefined,
      closed: false,
      transportError: undefined,
    };
    // Register errors before connecting: a message over the bound can arrive during initialize or the tool list.
    opened.client.onError((error) => {
      void (async () => {
        const secrets = await this.#secrets(server, opened.secrets);
        const message = this.#message(server, error, definition, secrets);
        this.#markState(server, "failed", message);
        // pi-mcp reports transport errors without saying whether the connection survived. Only a message
        // over our bound cannot be answered, so only that closes the instance and fails the call.
        if (messageMatchesBound(error) && !instance.closed) {
          instance.transportError = message;
          await this.#closeInstance(instance);
          this.#markState(server, "failed", message);
        }
      })();
    });
    try {
      await opened.client.connect(opened.transport);
      await this.#verify(server, definition, opened);
      if (this.#closed || instance.closed) {
        instance.closed = true;
        await opened.client.close().catch(() => {});
        throw new Error("The MCP manager closed while the server started");
      }
      this.#instances.set(key, instance);
      this.#lastFailure.delete(key);
      this.#markState(server, "ready", null);
      this.#armTimer(instance);
      opened.client.onClose(() => {
        if (instance.closed) return;
        instance.closed = true;
        this.#instances.delete(key);
        this.#markState(server, "failed", `MCP server "${server}" closed its connection`);
      });
      if (context.abortSignal?.aborted) await this.#closeInstance(instance);
      return instance;
    } catch (error) {
      instance.closed = true;
      await opened.client.close().catch(() => {});
      const secrets = await this.#secrets(server, opened.secrets);
      const message = this.#message(server, instance.transportError ?? error, definition, secrets);
      this.#lastFailure.set(key, { at: this.now(), message });
      this.#markState(server, authProblem(error) ? "sign_in" : "failed", message);
      throw new Error(message);
    }
  }

  async #verify(server: string, definition: McpServerDefinition, opened: OpenedMcpClient): Promise<void> {
    if (definition.transport !== "http" && definition.transport !== "stdio") {
      throw new Error("Unknown MCP transport");
    }
    const listed = await opened.client.listTools({ timeoutMs: 60_000 });
    const locked = this.#options.lock.servers[server]?.tools ?? [];
    const listedByName = new Map(listed.map((tool) => [tool.name, tool]));
    for (const tool of locked) {
      const found = listedByName.get(tool.name);
      if (found === undefined) {
        throw new Error(
          `MCP server "${server}" no longer offers tool "${tool.name}"; run: pi-workflows mcp pull <app file>`,
        );
      }
      const current: McpLockedTool = {
        name: found.name,
        description: boundedServerText(found.description ?? ""),
        inputSchema: jsonValue(found.inputSchema),
        ...(found.annotations === undefined ? {} : { annotations: jsonValue(found.annotations) }),
      };
      if (lockedToolText(current) !== lockedToolText(tool)) {
        throw new Error(
          `MCP server "${server}" changed tool "${tool.name}"; run: pi-workflows mcp pull <app file>`,
        );
      }
    }
  }

  #seal(instance: Instance, context: Context): { signal: AbortSignal; controller: AbortController } {
    const controller = new AbortController();
    const parent = context.abortSignal;
    const signal = parent === undefined ? controller.signal : AbortSignal.any([parent, controller.signal]);
    return { signal, controller };
  }

  #armTimer(instance: Instance): void {
    this.#clearTimer(instance);
    const timer = setTimeout(() => {
      if (instance.active > 0) return;
      void this.#closeInstance(instance);
    }, IDLE_MS);
    timer.unref();
    instance.timer = timer;
  }

  #clearTimer(instance: Instance): void {
    if (instance.timer !== undefined) clearTimeout(instance.timer);
    instance.timer = undefined;
  }

  async #closeInstance(instance: Instance): Promise<void> {
    if (instance.closed) return;
    instance.closed = true;
    this.#clearTimer(instance);
    if (this.#instances.get(instance.key) === instance) this.#instances.delete(instance.key);
    await instance.opened.settled?.().catch(() => {});
    await instance.opened.client.close().catch(() => {});
    this.#markState(instance.server, "idle", null);
  }

  async #secrets(server: string, base: readonly string[]): Promise<string[]> {
    if (this.#options.authFile === undefined) return [...base];
    return [...base, ...await authTokenSecrets(this.#options.authFile, server)];
  }

  #message(server: string, error: unknown, definition: McpServerDefinition, secrets?: readonly string[]): string {
    const message = authProblem(error)
      ? `MCP server "${server}" needs sign-in`
      : errorText(error);
    const text = redact(message, secrets ?? definitionSecrets(definition));
    const clipped = boundedServerText(stripTerminal(text));
    return clipped === "" ? `MCP server "${server}" failed` : clipped;
  }

  #markState(server: string, state: McpServerState["state"], lastError: string | null): void {
    const previous = this.#states.get(server);
    const place = previous?.place ?? "remote";
    const next = { server, place, state, lastError };
    this.#states.set(server, next);
    if (state === "sign_in" && previous?.state !== "sign_in" && lastError !== null) {
      this.#options.report(server, new Error(lastError));
    }
  }
}

function placeOf(definition: McpServerDefinition): "docker" | "host" | "remote" {
  if (definition.transport === "http") return "remote";
  return definition.environment === "docker" ? "docker" : "host";
}

function instanceKey(server: string, definition: McpServerDefinition, session: McpSession): string {
  if (definition.transport === "http") return `${server}:http`;
  if (definition.environment === "host") return `${server}:host`;
  const reference = session.environment;
  const workspace = isEnvironmentReference(reference) ? reference["workspace"] : undefined;
  if (definition.scope === "workspace" && typeof workspace === "string") {
    return `${server}:ws:${session.executionId}:${workspace}`;
  }
  return `${server}:s:${session.conversationId}`;
}

function sandboxEnvironment(
  server: string,
  definition: McpServerDefinition,
  session: McpSession,
  environments: ReadonlyMap<string, EnvironmentDefinition>,
  databaseId: string,
): { definition: EnvironmentDefinition; reference: EnvironmentReference; scope: EnvironmentScope } | undefined {
  if (definition.transport === "http" || definition.environment !== "docker") return undefined;
  const problem = dockerReferenceProblem(server, definition, session.environment);
  if (problem !== undefined) throw new Error(problem);
  const environment = environments.get("docker");
  if (environment === undefined) throw new Error('this host has no environment kind "docker"');
  if (!isEnvironmentReference(session.environment)) throw new Error("the session has no environment reference");
  return {
    definition: environment,
    reference: session.environment,
    scope: { databaseId, executionId: session.executionId, conversationId: session.conversationId },
  };
}

function dockerReferenceProblem(
  server: string,
  definition: McpServerDefinition,
  environment: JsonValue,
): string | undefined {
  if (definition.transport !== "stdio" || definition.environment !== "docker") return undefined;
  if (!isEnvironmentReference(environment) || environment.kind !== "docker") {
    return `MCP server "${server}" needs a docker environment on this session`;
  }
  const image = environment["image"];
  if (image !== definition.image) {
    return `MCP server "${server}" needs image "${definition.image ?? "?"}"; the session uses "${String(image)}"`;
  }
  return undefined;
}

function authProblem(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (current instanceof McpOAuthAuthorizationRequiredError || current instanceof McpAuthRequiredError) return true;
    if (current instanceof McpRefreshLockBusyError) return false;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

function messageMatchesBound(error: unknown): boolean {
  return error instanceof Error && /MCP (?:stdio message|JSON response) exceeds \d+ bytes/.test(error.message);
}

/** Removes terminal control sequences in one pass over the string, so a hostile one cannot make it the slow path. */
function stripTerminal(text: string): string {
  const kept: string[] = [];
  let plainFrom = 0;
  let index = 0;
  const cut = (at: number): void => {
    if (at > plainFrom) kept.push(text.slice(plainFrom, at));
  };
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x1b) {
      cut(index);
      index = escapeEnd(text, index);
      plainFrom = index;
      continue;
    }
    if (code === 0x9b) {
      cut(index);
      const end = csiEnd(text, index + 1);
      index = end === -1 ? index + 1 : end;
      plainFrom = index;
      continue;
    }
    if (code === 0x9d) {
      cut(index);
      index = stringEnd(text, index + 1);
      plainFrom = index;
      continue;
    }
    if (isTerminalControl(code)) {
      cut(index);
      index += 1;
      plainFrom = index;
      continue;
    }
    index += 1;
  }
  cut(index);
  return kept.join("");
}

/** The index after an escape sequence that starts at `at`; a broken one loses only its introducer. */
function escapeEnd(text: string, at: number): number {
  const next = at + 1;
  if (next >= text.length) return next;
  const code = text.charCodeAt(next);
  if (code === 0x5b) {
    const end = csiEnd(text, next + 1);
    return end === -1 ? next : end;
  }
  if (code === 0x5d) return stringEnd(text, next + 1);
  if (code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) return controlStringEnd(text, next + 1);
  // A two-character escape such as ESC 7 (final byte @-Z) or ESC \ (a string terminator alone).
  if ((code >= 0x40 && code <= 0x5a) || code === 0x5c) return next + 1;
  return next;
}

/** The index after a CSI final byte, or -1 when the sequence has none. */
function csiEnd(text: string, from: number): number {
  let index = from;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code >= 0x30 && code <= 0x3f) index += 1;
    else if (code >= 0x20 && code <= 0x2f) index += 1;
    else return code >= 0x40 && code <= 0x7e ? index + 1 : -1;
  }
  return -1;
}

/** An OSC string ends at BEL or ST; an unterminated one is removed to the end. */
function stringEnd(text: string, from: number): number {
  let index = from;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x07) return index + 1;
    if (code === 0x1b && text.charCodeAt(index + 1) === 0x5c) return index + 2;
    index += 1;
  }
  return index;
}

/** DCS, SOS, PM and APC end at ST or at the next escape, which is then read on its own. */
function controlStringEnd(text: string, from: number): number {
  let index = from;
  while (index < text.length) {
    if (text.charCodeAt(index) !== 0x1b) {
      index += 1;
      continue;
    }
    return text.charCodeAt(index + 1) === 0x5c ? index + 2 : index;
  }
  return index;
}

function isTerminalControl(code: number): boolean {
  return code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) ||
    code === 0x7f || (code >= 0x80 && code <= 0x9f);
}

function errorResult(text: string): McpCallResult {
  return { content: [{ type: "text", text }], isError: true };
}

function redactContent(content: readonly LlmContent[], secrets: readonly string[]): LlmContent[] {
  return content.map((item) =>
    item.type === "text" ? { type: "text", text: stripTerminal(redact(item.text, secrets)) } : item,
  );
}

function redact(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length < 8) continue;
    result = result.split(secret).join("[redacted]");
  }
  return result;
}

function jsonValue(value: unknown): JsonValue {
  const text = JSON.stringify(value);
  return text === undefined ? null : JSON.parse(text) as JsonValue; // JSON.parse of JSON text is a JsonValue
}

