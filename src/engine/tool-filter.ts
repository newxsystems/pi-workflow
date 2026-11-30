// The per-step tool filter: wildcard patterns that narrow an agent's own tools, and the record of what matched.
import type { ToolRegistration } from "@earendil-works/pi-durable";

/** The filter of one agent step as the request stores it; absent means no narrowing of that kind. */
export type AgentToolFilter = {
  tools?: string[];
  mcp?: string[];
};

/** The filter of one operation, with the entries that matched none of the agent's tools. */
export type ToolFilterRecord = {
  tools?: string[];
  mcp?: string[];
  unmatched: string[];
};

/** The characters a pattern may use; `*` is the only wildcard and no other character is special. */
const PATTERN = /^[A-Za-z0-9._*-]+$/;

/** Why one filter entry cannot be used, naming it; undefined when it is well formed. */
export function filterEntryProblem(kind: "tools" | "mcp", entry: unknown): string | undefined {
  if (typeof entry !== "string" || entry === "") return "an empty entry";
  if (!PATTERN.test(entry)) return `"${entry}" has characters outside A-Za-z0-9._*-`;
  if (kind === "mcp" && entry.indexOf(".") <= 0) return `"${entry}" names no server`;
  return undefined;
}

/** Whether one wildcard pattern matches a name: each part in order, `*` covering any run of characters. */
export function patternMatches(pattern: string, name: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return name === pattern;
  const first = parts[0] ?? "";
  if (!name.startsWith(first) || name.length < first.length) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    if (part === "") continue;
    const found = name.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  const last = parts[parts.length - 1] ?? "";
  if (last === "") return true;
  const found = name.lastIndexOf(last);
  return found >= at && found + last.length === name.length;
}

/** An MCP filter entry split into its exact server and its tool pattern. */
export function mcpPattern(entry: string): { server: string; pattern: string } {
  const at = entry.indexOf(".");
  return { server: entry.slice(0, at), pattern: entry.slice(at + 1) };
}

/** The names a set of patterns keeps, and the patterns that matched no name at all. */
export function narrowNames(
  names: readonly string[],
  patterns: readonly string[],
): { kept: Set<string>; unmatched: string[] } {
  const kept = new Set<string>();
  const unmatched: string[] = [];
  for (const pattern of patterns) {
    const matches = names.filter((name) => patternMatches(pattern, name));
    for (const name of matches) kept.add(name);
    if (matches.length === 0) unmatched.push(pattern);
  }
  return { kept, unmatched };
}

/** The tools a `tools` filter keeps: only names it matches, and every pattern is accounted for. */
export function narrowTools(tools: readonly ToolRegistration[], patterns: readonly string[]): {
  tools: ToolRegistration[];
  unmatched: string[];
} {
  const { kept, unmatched } = narrowNames(tools.map((tool) => tool.name), patterns);
  return { tools: tools.filter((tool) => kept.has(tool.name)), unmatched };
}

/** One MCP registration with the server and locked tool name the model's name hides. */
export type McpToolEntry = {
  server: string;
  tool: string;
  registration: ToolRegistration;
};

/** The MCP tools an `mcp` filter keeps: server exactly, tool name by pattern. */
export function narrowMcpTools(entries: readonly McpToolEntry[], patterns: readonly string[]): {
  entries: McpToolEntry[];
  unmatched: string[];
} {
  const kept: McpToolEntry[] = [];
  const unmatched: string[] = [];
  for (const pattern of patterns) {
    const { server, pattern: tool } = mcpPattern(pattern);
    let matched = false;
    for (const entry of entries) {
      if (entry.server !== server || !patternMatches(tool, entry.tool)) continue;
      matched = true;
      if (!kept.includes(entry)) kept.push(entry);
    }
    if (!matched) unmatched.push(pattern);
  }
  return { entries: kept, unmatched };
}
