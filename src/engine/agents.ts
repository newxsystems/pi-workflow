// Agent definitions and the per-open host binding that lets an agent step find them without mixing hosts.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  defineExtension,
  type Agent,
  type ConversationId,
  type Extension,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { checkDescription } from "./bounds.ts";
import type { Workflow } from "./context.ts";
import type { SessionEnd } from "./continue-session.ts";
import type { EnvironmentDefinition } from "./environments.ts";
import type { FinishExtensions } from "./finish-tools.ts";
import type { MiniAppStore } from "./mini-app.ts";
import type { Search } from "../index/search.ts";
import type { Runs } from "./runs.ts";
import type { HostSettings } from "./setting-changes.ts";
import type { Schedules } from "../triggers/schedule-pause.ts";
import { firstValueOf, isSetting, type ModelOption, type Setting } from "./settings.ts";
import type { SnapshotCapture, SnapshotStore } from "./snapshots.ts";
import type { McpToolEntry } from "./tool-filter.ts";

/** A tool name the framework itself offers; a host tool may not take one. */
export const RESERVED_TOOL_NAMES: readonly string[] = [
  "finish",
  "give_up",
  "read",
  "write",
  "edit",
  "bash",
  "remind",
  "cancel_reminder",
  "list_reminders",
  "subagent",
];

/** The environment tools an agent may list. */
export const ENVIRONMENT_TOOL_NAMES = ["read", "write", "edit", "bash"] as const;
export type EnvironmentToolName = (typeof ENVIRONMENT_TOOL_NAMES)[number];

/** The agents an agent may call as subagents, and how many calls one of its steps may make, at once and in all. */
export type SubagentsOption = { readonly agents: readonly string[]; readonly atOnce: number; readonly total: number };

/** One agent definition: its model, thinking, instructions, tools, environment tools, MCP tools and turn limit. */
export type AgentDefinition = {
  readonly name: string;
  /** What the agent is good for, in one line, for an agent that may call it as a subagent. */
  readonly description?: string;
  /** Undefined: the host's default model. */
  readonly model?: ModelOption;
  readonly thinking: ModelThinkingLevel | Setting<ModelThinkingLevel>;
  readonly instructions: string;
  readonly tools: readonly ToolRegistration[];
  readonly environmentTools: readonly EnvironmentToolName[];
  /** Locked MCP tools by server name, or `*` for every locked tool of that server. */
  readonly mcp: Readonly<Record<string, readonly string[] | "*">>;
  readonly maxTurns: number | Setting<number>;
  /** Whether sessions of this agent are offered remind, cancel_reminder and list_reminders. */
  readonly reminders: boolean;
  /** Tools that pages written by this agent may call while a person looks at them. They must only read. */
  readonly miniAppTools: readonly ToolRegistration[];
  /** Undefined: sessions of this agent are not offered the subagent tool. */
  readonly subagents?: SubagentsOption;
};

/** Defines an agent, refusing a name or turn limit the harness cannot run with. */
export function defineAgent(definition: {
  name: string;
  /** One line for agents that may call this one as a subagent. */
  description?: string;
  /** Fixed, or a setting with the text `provider/model`. */
  model?: ModelOption;
  thinking?: ModelThinkingLevel | Setting<ModelThinkingLevel>;
  instructions?: string;
  tools?: readonly ToolRegistration[];
  environmentTools?: readonly EnvironmentToolName[];
  mcp?: Readonly<Record<string, readonly string[] | "*">>;
  maxTurns?: number | Setting<number>;
  /** Offer remind, cancel_reminder and list_reminders to sessions of this agent. */
  reminders?: boolean;
  /**
   * Tools out of `tools` that the mini apps of this agent may call, with no agent at work. List only tools that read: whoever may open the
   * page calls them. They get no environment and no task of their own.
   */
  miniAppTools?: readonly ToolRegistration[];
  /** Offer the subagent tool to sessions of this agent. */
  subagents?: SubagentsOption;
}): AgentDefinition {
  if (typeof definition.name !== "string" || definition.name === "") throw new Error("An agent needs a name");
  const maxTurns = definition.maxTurns ?? 50;
  if (!Number.isInteger(firstValueOf(maxTurns)) || firstValueOf(maxTurns) < 1) {
    throw new Error(`Agent "${definition.name}" needs maxTurns to be an integer of 1 or more`);
  }
  const tools = [...(definition.tools ?? [])];
  const toolNames = new Set<string>();
  for (const tool of tools) {
    if (toolNames.has(tool.name)) throw new Error(`Agent "${definition.name}" lists tool "${tool.name}" twice`);
    toolNames.add(tool.name);
  }
  const miniAppTools = [...(definition.miniAppTools ?? [])];
  for (const tool of miniAppTools) {
    if (!tools.includes(tool)) throw new Error(`Agent "${definition.name}" lists mini app tool "${tool.name}" that is not one of its tools`);
  }
  const environmentTools = [...(definition.environmentTools ?? [])];
  const environmentNames = new Set<string>();
  for (const name of environmentTools) {
    if (!ENVIRONMENT_TOOL_NAMES.includes(name)) {
      throw new Error(`Agent "${definition.name}" names unknown environment tool "${String(name)}"`);
    }
    if (environmentNames.has(name)) {
      throw new Error(`Agent "${definition.name}" lists environment tool "${name}" twice`);
    }
    environmentNames.add(name);
  }
  const mcp: Record<string, readonly string[] | "*"> = {};
  for (const [server, tools] of Object.entries(definition.mcp ?? {})) {
    if (!/^[a-z0-9_]{1,24}$/.test(server)) {
      throw new Error(`Agent "${definition.name}" names an MCP server "${server}"; names match [a-z0-9_]{1,24}`);
    }
    if (tools === "*") mcp[server] = "*";
    else if (Array.isArray(tools) && tools.every((tool) => typeof tool === "string" && tool !== "")) {
      if (new Set(tools).size !== tools.length) {
        throw new Error(`Agent "${definition.name}" lists an MCP tool of "${server}" twice`);
      }
      mcp[server] = [...tools];
    } else {
      throw new Error(`Agent "${definition.name}" mcp "${server}" must be "*" or a list of tool names`);
    }
  }
  const { description } = definition;
  checkDescription(`Agent "${definition.name}"`, description);
  return {
    name: definition.name,
    ...(description === undefined ? {} : { description }),
    ...(definition.model === undefined ? {} : { model: isSetting(definition.model) ? definition.model : { ...definition.model } }),
    thinking: definition.thinking ?? "off",
    instructions: definition.instructions ?? "",
    tools,
    environmentTools,
    mcp,
    maxTurns,
    reminders: definition.reminders === true,
    miniAppTools,
    ...(definition.subagents === undefined ? {} : { subagents: checkSubagents(definition.name, definition.subagents) }),
  };
}

function checkSubagents(name: string, option: SubagentsOption): SubagentsOption {
  const { agents, atOnce, total } = option;
  if (!Array.isArray(agents) || agents.length === 0 || new Set(agents).size !== agents.length) {
    throw new Error(`Agent "${name}" needs subagents.agents to be a list of agent names, each one once`);
  }
  for (const [field, value] of [["atOnce", atOnce], ["total", total]] as const) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`Agent "${name}" needs subagents.${field} to be an integer of 1 or more, not ${String(value)}`);
    }
  }
  return { agents: [...agents], atOnce, total };
}

/** What an open host's MCP configuration gives an agent step: one extension and the tools one agent may use. */
export type AgentMcp = {
  readonly extension: Extension;
  /** This agent's MCP tools, each with the server and locked tool name a filter matches. */
  readonly entriesFor: (definition: AgentDefinition) => readonly McpToolEntry[];
  /** Why this agent's sandbox servers cannot run in the session's environment, or undefined; only `mcp` is read. */
  readonly checkEnvironment: (
    definition: { readonly mcp: Readonly<Record<string, readonly string[] | "*">> },
    environment: JsonValue,
  ) => string | undefined;
};

/** What one open host gives its agent steps: the definitions and the tools their conversations select. */
export type AgentHost = {
  readonly definitions: ReadonlyMap<string, AgentDefinition>;
  readonly defaultModel: ModelOption;
  readonly hostTools: Extension;
  readonly environmentTools: Extension;
  readonly environments: ReadonlyMap<string, EnvironmentDefinition>;
  /** The host's directory snapshot store, when `openHost` was given `snapshots`. */
  readonly snapshots?: SnapshotStore;
  /** A top-level run ended: remove its containers and networks in the background. */
  readonly executionEnded?: (executionId: number) => void;
  /** Only the next message of a person wakes this live execution. */
  readonly executionRests?: (executionId: number) => void;
  /** A directory checkpoint was stored: add it to the host's index and catalog copy, which decide nothing. */
  readonly snapshotCaptured?: (executionId: number, captured: SnapshotCapture) => void;
  /** The host's locked MCP tools, when it has MCP servers. */
  readonly mcp?: AgentMcp;
  /** The host's code mode extension and all its tools, when `openHost` was given `codemode`. */
  readonly codemode?: { readonly extension: Extension; readonly tools: readonly ToolRegistration[] };
  /** The subagent tool of each agent that has subagents, by the agent's name. */
  readonly subagents: ReadonlyMap<string, Extension>;
  /** Where the session of another run ends, for a step that continues it. */
  readonly sessionEnd: (conversationId: ConversationId) => Promise<SessionEnd | { problem: string }>;
  readonly miniApps: MiniAppStore;
  /** The runs of this host and the workflows it can start, for the management tools. */
  readonly runs: Runs;
  readonly settings: HostSettings;
  readonly schedules: Schedules;
  readonly search: Search;
  readonly workflows: readonly Workflow[];
  /** The per-schema finish extensions this host registered, and the open steps that use them. */
  readonly finishes: FinishExtensions;
  /** The resolved agent of one session conversation, read through the host's open Harness. */
  readonly agentOf: (conversationId: ConversationId, context: Context) => Promise<Agent>;
};

/** The host a task belongs to, by the fresh host id in the host limits document. */
const hosts = new Map<string, AgentHost>();

export function installAgentHost(hostId: string, host: AgentHost): void {
  hosts.set(hostId, host);
}

export function removeAgentHost(hostId: string): void {
  hosts.delete(hostId);
}

/** The open host for a task, or undefined when the id belongs to no open host. */
export function agentHost(hostId: string): AgentHost | undefined {
  return hosts.get(hostId);
}

/** One extension for every host tool used by any agent of this host. Duplicate and reserved names are refused. */
export function hostToolsExtension(agents: readonly AgentDefinition[]): Extension {
  const tools: ToolRegistration[] = [];
  const seen = new Map<string, ToolRegistration>();
  for (const agent of agents) {
    for (const tool of agent.tools) {
      if (RESERVED_TOOL_NAMES.includes(tool.name)) {
        throw new Error(`Tool "${tool.name}" is reserved by pi-workflows`);
      }
      const existing = seen.get(tool.name);
      if (existing !== undefined) {
        if (existing !== tool) throw new Error(`Two different tools are named "${tool.name}"`);
        continue;
      }
      seen.set(tool.name, tool);
      tools.push(tool);
    }
  }
  return defineExtension({ name: "wf.host-tools", tools });
}
