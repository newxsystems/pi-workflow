// One host's MCP configuration: the validated lock, the wf.mcp extension, and the manager behind its tools.
import { defineExtension, defineTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { normalizeMcpInputSchema } from "@earendil-works/pi-mcp";
import type { JsonValue } from "@earendil-works/chord/json";
import type { AgentDefinition, AgentMcp } from "../../engine/agents.ts";
import type { McpToolEntry } from "../../engine/tool-filter.ts";
import { RESERVED_TOOL_NAMES, ENVIRONMENT_TOOL_NAMES } from "../../engine/agents.ts";
import type { EnvironmentDefinition } from "../../engine/environments.ts";
import { sessionOf, type SessionDocState } from "../../engine/session-doc.ts";
import { isSafeServerName, mcpToolNames, PULL_COMMAND, readMcpLock, type McpLock, type McpLockedTool } from "./lock.ts";
import { isMcpServerDefinition, type McpServerDefinition } from "./definitions.ts";
import { McpManager, type McpServerState } from "./manager.ts";
import { checkAuthFile, defaultAuthFile } from "./oauth-store.ts";

/** The MCP part of `openHost` and `defineApp`: a lock file, an optional OAuth file, and the servers by name. */
export type McpOptions = {
  /** The file `mcp pull` writes; `openHost` reads it and connects nothing. */
  lock: string;
  /** Needed as soon as a server has `oauth`; never pi's own auth.json. */
  authFile?: string;
  servers: Readonly<Record<string, McpServerDefinition>>;
};

export type McpRuntime = {
  /** The one extension holding every locked tool. */
  extension: Extension;
  /** What an agent step offers this agent and checks about its session's environment. */
  agentMcp: AgentMcp;
  manager: McpManager;
  info: McpServerState[];
  executionEnded(executionId: number): void;
  close(): Promise<void>;
};

export type BuildMcpOptions = {
  options: McpOptions;
  agents: readonly AgentDefinition[];
  hostToolNames: readonly string[];
  environments: ReadonlyMap<string, EnvironmentDefinition>;
  databaseId: string;
  /** Code mode is on: a step enables these tools and a script calls them, but the model is not offered them. */
  deferred: boolean;
  report: (server: string, error: unknown) => void;
};

/** Validates the MCP configuration against the agents and the lock, then builds the tools and the manager. */
export async function buildMcpRuntime(build: BuildMcpOptions): Promise<McpRuntime> {
  const servers = new Map<string, McpServerDefinition>();
  for (const [name, definition] of Object.entries(build.options.servers)) {
    if (!/^[a-z0-9_]{1,24}$/.test(name) || !isSafeServerName(name)) {
      throw new Error(`MCP server name "${name}" must match [a-z0-9_]{1,24} and not be a prototype name`);
    }
    if (!isMcpServerDefinition(definition)) {
      throw new Error(`MCP server "${name}" is not a definition from mcpStdio() or mcpHttp()`);
    }
    servers.set(name, definition);
  }
  const hasOAuth = [...servers.values()].some(
    (definition) => definition.transport === "http" && definition.oauth !== undefined,
  );
  if (hasOAuth && (build.options.authFile === undefined || build.options.authFile === "")) {
    throw new Error(`An MCP server with oauth needs mcp.authFile in openHost() or defineApp(), for example ${defaultAuthFile()}`);
  }
  if (build.options.authFile !== undefined) await checkAuthFile(build.options.authFile);
  if (build.options.lock === "") throw new Error("mcp.lock must name the lock file `mcp pull` writes");

  const lock: McpLock = await readMcpLock(build.options.lock);
  const active: McpLock = { version: 1, servers: {} };
  for (const server of servers.keys()) {
    const entry = lock.servers[server];
    if (entry === undefined) {
      throw new Error(`MCP server "${server}" is missing from the lock file; run: ${PULL_COMMAND}`);
    }
    active.servers[server] = entry;
  }
  const taken = new Set<string>([...RESERVED_TOOL_NAMES, ...ENVIRONMENT_TOOL_NAMES, ...build.hostToolNames]);
  const named = mcpToolNames(active, taken);
  if (named.problem !== undefined) throw new Error(named.problem);

  const manager = new McpManager({
    databaseId: build.databaseId,
    definitions: servers,
    lock: active,
    ...(build.options.authFile === undefined ? {} : { authFile: build.options.authFile }),
    environments: build.environments,
    report: build.report,
  });

  const toolsByServer = new Map<string, Map<string, ToolRegistration>>();
  const allTools: ToolRegistration[] = [];
  for (const [server, entry] of Object.entries(active.servers)) {
    const perTool = new Map<string, ToolRegistration>();
    for (const locked of entry.tools) {
      const tool = mcpTool(server, locked, manager, named.names.get(server)?.get(locked.name) ?? locked.name, build.deferred);
      perTool.set(locked.name, tool);
      allTools.push(tool);
    }
    toolsByServer.set(server, perTool);
  }

  const perAgent = new Map<AgentDefinition, McpToolEntry[]>();
  for (const agent of build.agents) {
    const tools: McpToolEntry[] = [];
    for (const [server, selected] of Object.entries(agent.mcp)) {
      const definition = servers.get(server);
      if (definition === undefined) {
        throw new Error(`Agent "${agent.name}" names MCP server "${server}", which is not configured`);
      }
      const locked = active.servers[server]?.tools;
      if (locked === undefined) {
        throw new Error(`Agent "${agent.name}" names MCP server "${server}", which is missing from the lock; run: ${PULL_COMMAND}`);
      }
      const allowed = selected === "*" ? locked.map((tool) => tool.name) : selected;
      for (const tool of allowed) {
        if (!locked.some((candidate) => candidate.name === tool)) {
          throw new Error(
            `Agent "${agent.name}" names MCP tool "${server}/${tool}", which is not in the lock; run: ${PULL_COMMAND}`,
          );
        }
        const registration = toolsByServer.get(server)?.get(tool);
        if (registration === undefined) throw new Error(`MCP tool "${server}/${tool}" was not built`);
        tools.push({ server, tool, registration });
      }
    }
    perAgent.set(agent, tools);
  }

  const agentMcp: AgentMcp = {
    extension: defineExtension({ name: "wf.mcp", tools: allTools }),
    entriesFor: (definition) => perAgent.get(definition) ?? [],
    checkEnvironment: (definition, environment) => manager.checkEnvironment(definition, environment),
  };
  return {
    extension: agentMcp.extension,
    agentMcp,
    manager,
    get info() {
      return manager.info();
    },
    executionEnded(executionId) {
      void manager.executionEnded(executionId);
    },
    close: () => manager.close(),
  };
}

function mcpTool(
  server: string,
  locked: McpLockedTool,
  manager: McpManager,
  name: string,
  deferred: boolean,
): ToolRegistration {
  const parameters = normalizeMcpInputSchema(locked.inputSchema as Record<string, unknown>); // the lock holds an object schema
  return defineTool({
    name,
    description: locked.description === "" ? `MCP tool ${server}/${locked.name}` : locked.description,
    parameters,
    // With code mode a script finds and calls these; the model is not offered them, so they cost no prompt.
    ...(deferred ? { deferred: true as const } : {}),
    // Not replay-safe, whatever annotations the server claims: a crash must not repeat the call.
    async execute(args, api, context) {
      const session: Readonly<SessionDocState> | undefined = await sessionOf(api, context);
      if (session === undefined) {
        return { output: [{ type: "text", text: "This tool runs only inside an agent session" }], isError: true };
      }
      const result = await manager.call(
        server,
        locked,
        args as Record<string, unknown>, // the locked schema is an object; Durable checked its arguments
        {
          conversationId: api.conversationId,
          executionId: session.executionId,
          environment: session.environment,
        },
        context,
      );
      return {
        output: result.content,
        isError: result.isError,
        details: { server, tool: locked.name } satisfies JsonValue,
      };
    },
  });
}
