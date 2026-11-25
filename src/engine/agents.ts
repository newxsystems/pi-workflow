// Agent definitions and the per-open host binding that lets an agent step find them without mixing hosts.
import type { Context } from "@earendil-works/chord/context";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  defineExtension,
  type Agent,
  type ConversationId,
  type Extension,
  type ModelRef,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { EnvironmentDefinition } from "./environments.ts";
import type { FinishExtensions } from "./finish-tools.ts";

/** A tool name the framework itself offers; a host tool may not take one. */
export const RESERVED_TOOL_NAMES: readonly string[] = ["finish", "give_up", "read", "write", "edit", "bash"];

/** The environment tools an agent may list. */
export const ENVIRONMENT_TOOL_NAMES = ["read", "write", "edit", "bash"] as const;
export type EnvironmentToolName = (typeof ENVIRONMENT_TOOL_NAMES)[number];

/** One agent definition: its model, thinking, instructions, tools, environment tools and turn limit. */
export type AgentDefinition = {
  readonly name: string;
  /** Undefined: the host's default model. */
  readonly model?: ModelRef;
  readonly thinking: ModelThinkingLevel;
  readonly instructions: string;
  readonly tools: readonly ToolRegistration[];
  readonly environmentTools: readonly EnvironmentToolName[];
  readonly maxTurns: number;
};

/** Defines an agent, refusing a name or turn limit the harness cannot run with. */
export function defineAgent(definition: {
  name: string;
  model?: ModelRef;
  thinking?: ModelThinkingLevel;
  instructions?: string;
  tools?: readonly ToolRegistration[];
  environmentTools?: readonly EnvironmentToolName[];
  maxTurns?: number;
}): AgentDefinition {
  if (typeof definition.name !== "string" || definition.name === "") throw new Error("An agent needs a name");
  const maxTurns = definition.maxTurns ?? 50;
  if (!Number.isInteger(maxTurns) || maxTurns < 1) {
    throw new Error(`Agent "${definition.name}" needs maxTurns to be an integer of 1 or more`);
  }
  const tools = [...(definition.tools ?? [])];
  const toolNames = new Set<string>();
  for (const tool of tools) {
    if (toolNames.has(tool.name)) throw new Error(`Agent "${definition.name}" lists tool "${tool.name}" twice`);
    toolNames.add(tool.name);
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
  return {
    name: definition.name,
    ...(definition.model === undefined ? {} : { model: { ...definition.model } }),
    thinking: definition.thinking ?? "off",
    instructions: definition.instructions ?? "",
    tools,
    environmentTools,
    maxTurns,
  };
}

/** What one open host gives its agent steps: the definitions and the tools their conversations select. */
export type AgentHost = {
  readonly definitions: ReadonlyMap<string, AgentDefinition>;
  readonly defaultModel: ModelRef;
  readonly hostTools: Extension;
  readonly environmentTools: Extension;
  readonly environments: ReadonlyMap<string, EnvironmentDefinition>;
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
