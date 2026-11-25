// MCP server definitions: a stdio server in a container or on the host, or a remote Streamable HTTP server.
import type { JsonValue } from "@earendil-works/chord/json";

/** A value read at connect time, so a changed variable works without a restart. */
export type McpEnvValue = string | (() => string | undefined);

export type McpOAuthConfig = {
  clientId?: string;
  /** Read at connect and refresh time; never stored, logged or returned. */
  clientSecret?: () => string | undefined;
  scope?: string;
  /** The loopback port the owner registered for this client; absent means a free one. */
  callbackPort?: number;
  callbackUrl?: string;
};

type Common = {
  /** A sandbox server belongs to one session; `workspace` shares it by execution and workspace. */
  scope?: "session" | "workspace";
  /** Time without progress before a call fails; the total limit is ten minutes. */
  progressTimeoutMs?: number;
};

export type McpStdioDefinition = Common & {
  transport: "stdio";
  /** Must be written out: host means trusted host code and gets the local command environment. */
  environment: "docker" | "host";
  command: readonly string[];
  /** Required for `docker`: the image a session's environment must also name. */
  image?: string;
  /** Host: the local command list plus these. Docker: plain strings only, so a secret cannot be passed by accident. */
  env?: Readonly<Record<string, McpEnvValue>>;
  cwd?: string;
};

export type McpHttpDefinition = {
  transport: "http";
  url: string;
  headers?: Readonly<Record<string, McpEnvValue>>;
  oauth?: McpOAuthConfig;
  progressTimeoutMs?: number;
};

export type McpServerDefinition = McpStdioDefinition | McpHttpDefinition;

/** `mcpStdio({ environment: "docker", image: "my-coder:1", command: ["playwright-mcp"] })`. */
export function mcpStdio(options: {
  environment: "docker" | "host";
  command: readonly string[];
  image?: string;
  env?: Readonly<Record<string, McpEnvValue>>;
  cwd?: string;
  scope?: "session" | "workspace";
  progressTimeoutMs?: number;
}): McpStdioDefinition {
  if (options.environment !== "docker" && options.environment !== "host") {
    throw new Error('mcpStdio() needs environment "docker" or "host", written out');
  }
  if (!Array.isArray(options.command) || options.command.length === 0 ||
      options.command.some((part) => typeof part !== "string" || part === "")) {
    throw new Error("mcpStdio() needs a non-empty command of strings");
  }
  for (const [name, value] of Object.entries(options.env ?? {})) {
    if (typeof value !== "string" && typeof value !== "function") {
      throw new Error(`mcpStdio() env "${name}" must be a string or a function`);
    }
    if (options.environment === "docker" && typeof value !== "string") {
      throw new Error(`mcpStdio() with environment "docker" takes plain strings in env, not a function: "${name}"`);
    }
  }
  if (options.environment === "docker" && (typeof options.image !== "string" || options.image === "")) {
    throw new Error('mcpStdio() with environment "docker" needs an image');
  }
  if (options.cwd !== undefined && (typeof options.cwd !== "string" || options.cwd === "")) {
    throw new Error("mcpStdio() cwd must be a non-empty string");
  }
  return {
    transport: "stdio",
    environment: options.environment,
    command: [...options.command],
    ...(options.image === undefined ? {} : { image: options.image }),
    ...(options.env === undefined ? {} : { env: { ...options.env } }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    scope: options.scope ?? "session",
    progressTimeoutMs: progress(options.progressTimeoutMs),
  };
}

/** `mcpHttp({ url: "https://crm.example/mcp", headers: { authorization: () => token() } })`. */
export function mcpHttp(options: {
  url: string;
  headers?: Readonly<Record<string, McpEnvValue>>;
  oauth?: McpOAuthConfig;
  progressTimeoutMs?: number;
}): McpHttpDefinition {
  const url = parseLoopbackOrHttps(options.url);
  if (options.oauth !== undefined && options.headers !== undefined &&
      Object.keys(options.headers).some((name) => name.toLowerCase() === "authorization")) {
    throw new Error("mcpHttp() takes oauth or an authorization header, not both");
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (name === "" || (typeof value !== "string" && typeof value !== "function")) {
      throw new Error(`mcpHttp() header "${name}" must be a string or a function`);
    }
  }
  return {
    transport: "http",
    url,
    ...(options.headers === undefined ? {} : { headers: { ...options.headers } }),
    ...(options.oauth === undefined ? {} : { oauth: { ...options.oauth } }),
    progressTimeoutMs: progress(options.progressTimeoutMs),
  };
}

function progress(value: number | undefined): number {
  const ms = value ?? 60_000;
  if (!Number.isFinite(ms) || ms <= 0) throw new Error("An MCP server's progressTimeoutMs must be above 0");
  return ms;
}

function parseLoopbackOrHttps(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`MCP server URL "${text}" is not a URL`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("MCP server URL must not carry a user name or password; use headers or oauth");
  }
  if (url.protocol === "https:") return url.toString();
  if (url.protocol !== "http:") throw new Error(`MCP server URL "${text}" must be https (http only on loopback)`);
  const host = url.hostname.toLowerCase();
  if (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1") {
    return url.toString();
  }
  throw new Error(`MCP server URL "${text}" must be https unless it is on loopback`);
}

/** The plain values of a definition's env or headers, read now; an undefined function value is left out. */
export function resolveValues(values: Readonly<Record<string, McpEnvValue>> | undefined): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const [name, value] of Object.entries(values ?? {})) {
    const text = typeof value === "function" ? value() : value;
    if (typeof text === "string") resolved[name] = text;
  }
  return resolved;
}

/** Header values that are not secrets and would flood the redaction list. */
const OPEN_HEADERS = new Set(["accept", "content-type", "user-agent"]);
/** A literal env value under such a name is redacted even though it is not a function. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|AUTH|CREDENTIAL/i;

/** The values a result must never repeat: functions, secret-named literals, headers and a client secret. */
export function definitionSecrets(definition: McpServerDefinition): string[] {
  const values: string[] = [];
  const add = (value: string | undefined): void => {
    if (value !== undefined && value.length >= 8) values.push(value);
  };
  if (definition.transport === "stdio") {
    // A function is the rule for a secret; a literal is redacted too when its name says it is one.
    for (const [name, value] of Object.entries(definition.env ?? {})) {
      if (typeof value === "function" || SECRET_NAME.test(name)) add(readSecret(value));
    }
  } else {
    // Every header can carry a credential except these three; client secrets and tokens are added separately.
    for (const [name, value] of Object.entries(definition.headers ?? {})) {
      if (!OPEN_HEADERS.has(name.toLowerCase())) add(readSecret(value));
    }
    try {
      add(definition.oauth?.clientSecret?.());
    } catch {
      // A secret that cannot be read cannot appear in an error either.
    }
  }
  return values;
}

function readSecret(value: McpEnvValue): string | undefined {
  if (typeof value === "string") return value;
  try {
    return value();
  } catch {
    return undefined;
  }
}

/** Whether a definition's value is JSON-able plain data; MCP definitions hold functions, so hosts keep them out. */
export function isMcpServerDefinition(value: unknown): value is McpServerDefinition {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>; // checked field by field below
  if (record["transport"] === "stdio") {
    const command = record["command"];
    if (record["environment"] !== "docker" && record["environment"] !== "host") return false;
    if (!Array.isArray(command) || command.length === 0 ||
        command.some((part) => typeof part !== "string" || part === "")) return false;
    if (record["environment"] === "docker" && (typeof record["image"] !== "string" || record["image"] === "")) {
      return false;
    }
    return record["env"] === undefined || typeof record["env"] === "object";
  }
  return record["transport"] === "http" && typeof record["url"] === "string" && isHttpUrl(record["url"]);
}

function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** A JSON copy of a locked value, for the lock file's plain data. */
export function jsonCopy(value: unknown): JsonValue {
  const text = JSON.stringify(value);
  if (text === undefined) return null;
  return JSON.parse(text) as JsonValue; // JSON.parse of JSON text is a JsonValue
}
