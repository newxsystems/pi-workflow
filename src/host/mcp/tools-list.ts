// One connection's tool list, in the lock file's shape; used by `mcp pull` and by no running host.
import type { EnvironmentDefinition, EnvironmentReference, EnvironmentScope } from "../../engine/environments.ts";
import { openMcpClient } from "./client.ts";
import { jsonCopy, type McpServerDefinition } from "./definitions.ts";
import { boundedServerText, MAX_TOOL_NAME_CHARS, type McpLockedTool } from "./lock.ts";
import { jsonBytes } from "../../engine/bounds.ts";

export type ListMcpToolsOptions = {
  server: string;
  definition: McpServerDefinition;
  environment?: EnvironmentDefinition;
  reference?: EnvironmentReference;
  scope?: EnvironmentScope;
  authFile?: string;
};

/** Connects, lists every tool page, and closes; the caller gets the tools sorted by name. */
export async function listMcpTools(options: ListMcpToolsOptions): Promise<McpLockedTool[]> {
  const opened = await openMcpClient(options);
  try {
    await opened.client.connect(opened.transport);
    const tools = await opened.client.listTools({ timeoutMs: 60_000 });
    return tools
      .map((tool) => {
        if (tool.name === "" || tool.name.length > MAX_TOOL_NAME_CHARS) {
          throw new Error(`MCP tool name is longer than ${MAX_TOOL_NAME_CHARS} characters`);
        }
        const inputSchema = jsonCopy(tool.inputSchema);
        const bytes = jsonBytes(inputSchema);
        if (bytes === undefined || bytes > 256 * 1024) {
          throw new Error(`MCP tool "${tool.name}" has an input schema above 256 KiB`);
        }
        const annotations = tool.annotations === undefined ? undefined : jsonCopy(tool.annotations);
        if (annotations !== undefined && (jsonBytes(annotations) ?? 0) > 256 * 1024) {
          throw new Error(`MCP tool "${tool.name}" has annotations above 256 KiB`);
        }
        return {
          name: tool.name,
          description: boundedServerText(tool.description ?? ""),
          inputSchema,
          ...(annotations === undefined ? {} : { annotations }),
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name));
  } finally {
    await opened.settled?.().catch(() => {});
    await opened.client.close().catch(() => {});
  }
}
