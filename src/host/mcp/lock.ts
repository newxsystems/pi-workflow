// The MCP lock file: the exact tools a host declares, read by openHost and written by `mcp pull` alone.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { createMcpToolName } from "@earendil-works/pi-mcp";
import { canonicalJson } from "../../engine/canonical-json.ts";
import { jsonBytes } from "../../engine/bounds.ts";

/** One tool as the lock knows it: what the model is told, and the schema its arguments are checked against. */
export type McpLockedTool = {
  name: string;
  description: string;
  inputSchema: JsonValue;
  annotations?: JsonValue;
};

export type McpLock = {
  version: 1;
  servers: Record<string, { tools: McpLockedTool[] }>;
};

/** A missing lock file or a malformed one; the message names `mcp pull`. */
export class McpLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpLockError";
  }
}

export const PULL_COMMAND = "pi-workflows mcp pull <app file>";
/** Server descriptions are untrusted; keep what a model is told bounded. */
export const MAX_DESCRIPTION_CHARS = 2_000;
export const MAX_TOOL_NAME_CHARS = 128;

/** A server text cut to a bound and stripped of control characters, for descriptions and CLI lines. */
export function boundedServerText(value: string): string {
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
  return clean.length > MAX_DESCRIPTION_CHARS ? `${clean.slice(0, MAX_DESCRIPTION_CHARS)}...` : clean;
}

/** Reads and validates the lock file, treating a missing one as empty; `mcp pull` uses this. */
export async function readMcpLockOptional(path: string): Promise<McpLock> {
  try {
    return await readMcpLock(path);
  } catch (error) {
    if (error instanceof McpLockError && error.message.includes("is missing")) {
      return { version: 1, servers: {} };
    }
    throw error;
  }
}

/** Reads and validates the lock file. A missing file refuses to start and names the command that writes it. */
export async function readMcpLock(path: string): Promise<McpLock> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) {
      throw new McpLockError(`The MCP lock file ${path} is missing; run: ${PULL_COMMAND}`);
    }
    throw new McpLockError(`Could not read the MCP lock file ${path}: ${messageOf(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown; // the lock file is JSON data
  } catch (error) {
    throw new McpLockError(`The MCP lock file ${path} is not JSON: ${messageOf(error)}; run: ${PULL_COMMAND}`);
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new McpLockError(`The MCP lock file ${path} is not a lock; run: ${PULL_COMMAND}`);
  }
  const record = parsed as Record<string, unknown>; // checked field by field below
  if (record["version"] !== 1) {
    throw new McpLockError(`The MCP lock file ${path} has version ${String(record["version"])}; run: ${PULL_COMMAND}`);
  }
  const servers = record["servers"];
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    throw new McpLockError(`The MCP lock file ${path} has no servers; run: ${PULL_COMMAND}`);
  }
  const lock: McpLock = { version: 1, servers: {} };
  for (const [name, entry] of Object.entries(servers)) {
    if (!isSafeServerName(name)) {
      throw new McpLockError(`The MCP lock file ${path} has an invalid server name "${name}"`);
    }
    const tools = readTools(path, name, entry);
    lock.servers[name] = { tools };
  }
  return lock;
}

function readTools(path: string, server: string, entry: unknown): McpLockedTool[] {
  if (typeof entry !== "object" || entry === null) {
    throw new McpLockError(`The MCP lock file ${path} has no tools for "${server}"; run: ${PULL_COMMAND}`);
  }
  const tools = (entry as Record<string, unknown>)["tools"]; // checked next
  if (!Array.isArray(tools)) {
    throw new McpLockError(`The MCP lock file ${path} has no tools for "${server}"; run: ${PULL_COMMAND}`);
  }
  const seen = new Set<string>();
  const locked: McpLockedTool[] = [];
  for (const value of tools) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new McpLockError(`The MCP lock file ${path} has an invalid tool for "${server}"; run: ${PULL_COMMAND}`);
    }
    const tool = value as Record<string, unknown>; // checked next
    const name = tool["name"];
    const description = tool["description"];
    const inputSchema = tool["inputSchema"];
    if (typeof name !== "string" || name === "" || name.length > MAX_TOOL_NAME_CHARS ||
        typeof description !== "string" ||
        typeof inputSchema !== "object" || inputSchema === null || Array.isArray(inputSchema)) {
      throw new McpLockError(`The MCP lock file ${path} has an invalid tool for "${server}"; run: ${PULL_COMMAND}`);
    }
    if (seen.has(name)) {
      throw new McpLockError(`The MCP lock file ${path} lists tool "${name}" twice for "${server}"`);
    }
    seen.add(name);
    const annotations = tool["annotations"];
    if ((jsonBytes(inputSchema as JsonValue) ?? Number.POSITIVE_INFINITY) > 256 * 1024) {
      throw new McpLockError(`The MCP lock file ${path} has an input schema above 256 KiB for "${server}/${name}"`);
    }
    if (annotations !== undefined && (jsonBytes(annotations as JsonValue) ?? Number.POSITIVE_INFINITY) > 256 * 1024) {
      throw new McpLockError(`The MCP lock file ${path} has annotations above 256 KiB for "${server}/${name}"`);
    }
    locked.push({
      name,
      description,
      inputSchema: inputSchema as JsonValue, // checked as a JSON object above
      ...(annotations === undefined ? {} : { annotations: annotations as JsonValue }), // copied from JSON
    });
  }
  return locked.sort((left, right) => left.name.localeCompare(right.name));
}

/** Writes the lock atomically: a temp file in the same folder, then one rename. Names and tools stay sorted. */
export async function writeMcpLock(path: string, lock: McpLock): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const sorted: McpLock = { version: 1, servers: {} };
  for (const name of Object.keys(lock.servers).sort()) {
    const entry = lock.servers[name];
    if (entry !== undefined) sorted.servers[name] = { tools: [...entry.tools].sort((a, b) => a.name.localeCompare(b.name)) };
  }
  const temp = `${path}.tmp-${randomUUID()}`;
  try {
    await writeFile(temp, `${JSON.stringify(sorted, null, 2)}\n`, { mode: 0o600 });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** A locked tool's model-facing name, and whether it collides with another tool of this host. */
export function mcpToolNames(
  lock: McpLock,
  taken: ReadonlySet<string>,
): { names: Map<string, Map<string, string>>; problem?: string } {
  const names = new Map<string, Map<string, string>>();
  const used = new Set(taken);
  for (const [server, entry] of Object.entries(lock.servers)) {
    const perServer = new Map<string, string>();
    for (const tool of entry.tools) {
      const name = createMcpToolName(server, tool.name);
      if (used.has(name)) {
        return {
          names,
          problem: `MCP tool name "${name}" (${server}/${tool.name}) collides with another tool; rename one in the lock`,
        };
      }
      used.add(name);
      perServer.set(tool.name, name);
    }
    names.set(server, perServer);
  }
  return { names };
}

/** One tool's stable identity for comparing a server's list with the lock. */
export function lockedToolText(tool: McpLockedTool): string {
  return canonicalJson({
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations ?? null,
  });
}

/** Names used as object keys must not reach a prototype setter. */
export function isSafeServerName(name: string): boolean {
  return name !== "__proto__" && name !== "constructor" && name !== "prototype";
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "ENOENT";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
