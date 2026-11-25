// One MCP client per server place: a process in a session's container, a host process, or a remote HTTP endpoint.
import type { Connection } from "@earendil-works/pi-env";
import { openProcess } from "@earendil-works/pi-env";
import {
  McpClient,
  PipeTransport,
  StdioTransport,
  StreamableHttpTransport,
  type McpFetch,
  type McpTransport,
  type Root,
} from "@earendil-works/pi-mcp";
import { createMcpAuthProvider } from "@earendil-works/pi-mcp/oauth";
import type { EnvironmentDefinition, EnvironmentReference, EnvironmentScope } from "../../engine/environments.ts";
import { LOCAL_COMMAND_ENV } from "../local-environment.ts";
import type { McpHttpDefinition, McpServerDefinition, McpStdioDefinition } from "./definitions.ts";
import { definitionSecrets, resolveValues } from "./definitions.ts";
import { FileMcpAuthStore } from "./oauth-store.ts";

const CLIENT_NAME = "pi-workflows";
const CLIENT_VERSION = "0.1.0";
const MCP_MESSAGE_MAX_BYTES = 8 * 1024 * 1024;

export type OpenedMcpClient = {
  client: McpClient;
  transport: McpTransport;
  /** Header and env values that must never appear in anything the framework returns or stores. */
  secrets: string[];
  /** For an OAuth server: resolves when a refresh has saved its rotated tokens, so close waits for it. */
  settled?: () => Promise<void>;
};

export type OpenMcpClientOptions = {
  server: string;
  definition: McpServerDefinition;
  /** For a sandbox server: the session environment's kind and the reference it was created with. */
  environment?: EnvironmentDefinition;
  reference?: EnvironmentReference;
  scope?: EnvironmentScope;
  authFile?: string;
  onAuthRequired?: () => void;
};

/** Connects one MCP server. The caller closes the client; a sandbox process ends with its container. */
export async function openMcpClient(options: OpenMcpClientOptions): Promise<OpenedMcpClient> {
  const definition = options.definition;
  const secrets = definitionSecrets(definition);
  if (definition.transport === "stdio") {
    const opened = definition.environment === "docker"
      ? dockerTransport(options, definition)
      : hostTransport(definition);
    const client = new McpClient({
      name: CLIENT_NAME,
      version: CLIENT_VERSION,
      ...(definition.environment === "docker" ? { roots: workspaceRoots() } : {}),
    });
    return { client, transport: opened, secrets };
  }
  return httpClient(options, definition, secrets);
}

function workspaceRoots(): Root[] {
  return [{ uri: "file:///workspace", name: "workspace" }];
}

function dockerTransport(options: OpenMcpClientOptions, definition: McpStdioDefinition): McpTransport {
  if (options.environment === undefined || options.reference === undefined || options.scope === undefined) {
    throw new Error(`MCP server "${options.server}" runs in a container but the session has no docker environment`);
  }
  const connection = options.environment.connection?.(options.reference, options.scope);
  if (connection === undefined) {
    throw new Error(`The "${options.environment.kind}" environment cannot run MCP servers`);
  }
  return pipeTransport(connection, definition);
}

function pipeTransport(connection: Connection, definition: McpStdioDefinition): McpTransport {
  return new PipeTransport({
    maxMessageBytes: MCP_MESSAGE_MAX_BYTES,
    open: (handlers) =>
      openProcess(connection, {
        cwd: definition.cwd ?? "/workspace",
        argv: definition.command,
        env: resolveValues(definition.env),
        onStdout: handlers.onStdout,
        onStderr: handlers.onStderr,
      }),
    onStderr: () => {
      // The server's diagnostics can hold anything; they are dropped rather than logged or returned.
    },
  });
}

function hostTransport(definition: McpStdioDefinition): McpTransport {
  const env: Record<string, string> = {};
  for (const name of LOCAL_COMMAND_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, resolveValues(definition.env));
  const command = definition.command[0];
  if (command === undefined) throw new Error("An MCP stdio server needs a command");
  return new StdioTransport({
    maxMessageBytes: MCP_MESSAGE_MAX_BYTES,
    command,
    args: definition.command.slice(1),
    ...(definition.cwd === undefined ? {} : { cwd: definition.cwd }),
    env,
    inheritEnv: false,
    stderr: "pipe",
    onStderr: () => {
      // Dropped for the same reason as a sandbox server's stderr.
    },
  });
}

async function httpClient(
  options: OpenMcpClientOptions,
  definition: McpHttpDefinition,
  secrets: string[],
): Promise<OpenedMcpClient> {
  const headers = resolveValues(definition.headers);
  const client = new McpClient({ name: CLIENT_NAME, version: CLIENT_VERSION });
  if (definition.oauth === undefined) {
    return {
      client,
      transport: new StreamableHttpTransport({
        url: definition.url,
        headers,
        fetch: guardedFetch,
        maxMessageBytes: MCP_MESSAGE_MAX_BYTES,
      }),
      secrets,
    };
  }
  if (options.authFile === undefined) {
    throw new Error(`MCP server "${options.server}" uses OAuth, so the host needs mcp.authFile`);
  }
  const store = new FileMcpAuthStore(options.authFile, options.server, definition.url);
  const authProvider = createMcpAuthProvider({
    serverUrl: definition.url,
    store,
    clientName: CLIENT_NAME,
    onChallenge: () => options.onAuthRequired?.(),
    settings: () => {
      const oauth = definition.oauth;
      if (oauth === undefined) return {};
      const secret = oauth.clientSecret?.();
      return {
        ...(oauth.clientId === undefined ? {} : { clientId: oauth.clientId }),
        ...(secret === undefined ? {} : { clientSecret: secret }),
        ...(oauth.scope === undefined ? {} : { scope: oauth.scope }),
        ...(oauth.callbackPort === undefined ? {} : { callbackPort: oauth.callbackPort }),
        ...(oauth.callbackUrl === undefined ? {} : { callbackUrl: oauth.callbackUrl }),
      };
    },
  });
  return {
    client,
    transport: new StreamableHttpTransport({
      url: definition.url,
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      authProvider,
      fetch: guardedFetch,
      maxMessageBytes: MCP_MESSAGE_MAX_BYTES,
    }),
    secrets,
    settled: () => authProvider.settled(),
  };
}

/** fetch with manual redirects, so a redirect to another origin carries none of the request's headers. */
const guardedFetch: McpFetch = async (input, init) => {
  let url = input instanceof URL ? input : new URL(String(input));
  let request: RequestInit = { ...init, redirect: "manual" };
  for (let redirects = 0; redirects < 5; redirects++) {
    const response = await fetch(url, request);
    if (response.status !== 301 && response.status !== 302 && response.status !== 303 &&
        response.status !== 307 && response.status !== 308) {
      return response;
    }
    const location = response.headers.get("location");
    if (location === null) return response;
    const next = new URL(location, url);
    if (next.origin !== url.origin) request = withoutHeaders(request);
    if (response.status === 303 || ((response.status === 301 || response.status === 302) &&
        (request.method ?? "GET").toUpperCase() === "POST")) {
      request = { ...request, method: "GET", body: undefined };
      request = withoutContentHeaders(request);
    }
    url = next;
  }
  throw new Error("Too many redirects from the MCP server");
};

function withoutHeaders(init: RequestInit): RequestInit {
  const { headers: _headers, ...rest } = init;
  return rest;
}

function withoutContentHeaders(init: RequestInit): RequestInit {
  if (init.headers === undefined) return init;
  const headers = new Headers(init.headers);
  headers.delete("content-type");
  headers.delete("content-length");
  return { ...init, headers };
}
