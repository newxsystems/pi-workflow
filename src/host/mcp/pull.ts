// `mcp pull`: connect each server once, read its tools, and write the lock file that openHost reads.
import { listMcpTools } from "./tools-list.ts";
import type { App } from "../app.ts";
import { errorText } from "../../engine/bounds.ts";
import { definitionSecrets, type McpServerDefinition } from "./definitions.ts";
import { boundedServerText, readMcpLockOptional, writeMcpLock, lockedToolText, type McpLock, type McpLockedTool } from "./lock.ts";
import type { EnvironmentDefinition, EnvironmentReference, EnvironmentScope, EnvironmentView } from "../../engine/environments.ts";
import { dockerPullScope } from "../docker/docker-environment.ts";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { authTokenSecrets } from "./oauth-store.ts";
import { randomUUID } from "node:crypto";
import { sweepStalePullWorkspaces } from "../docker/docker-environment.ts";

export type PullResult = { failed: number; pulled: number };

/** Pulls every configured server. A failed server keeps the tools it already had in the lock. */
export async function pullMcp(
  app: App,
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Promise<PullResult> {
  if (app.mcp === undefined) throw new Error("This app has no mcp configuration");
  const old = await readMcpLockOptional(app.mcp.lock);
  const next: McpLock = { version: 1, servers: {} };
  let failed = 0;
  let pulled = 0;
  const docker = app.environments["docker"];
  // A random id per pull, so two pulls never remove each other's container.
  const databaseId = `mcp-pull-${randomUUID()}`;
  const scope = dockerPullScope(databaseId, 0);
  let openedDocker = false;
  try {
    if (docker !== undefined && Object.values(app.mcp.servers).some(isDockerServer)) {
      // A killed pull leaves labelled objects; only old ones whose pull process is gone are removed.
      await sweepStalePullWorkspaces().catch((error: unknown) => {
        write(`cleanup: ${boundedServerText(errorText(error))}`);
      });
      await docker.open?.(pullView(databaseId));
      openedDocker = true;
    }
    for (const [server, definition] of Object.entries(app.mcp.servers).sort(([left], [right]) => left.localeCompare(right))) {
      try {
        if (definition.transport === "http" && definition.oauth !== undefined && app.mcp.authFile === undefined) {
          throw new Error("this server uses oauth, so the app needs mcp.authFile");
        }
        const tools = await listMcpTools({
          server,
          definition,
          ...(definition.transport === "stdio" && definition.environment === "docker"
            ? dockerPull(server, definition, docker, scope)
            : {}),
          ...(app.mcp.authFile === undefined ? {} : { authFile: app.mcp.authFile }),
        });
        next.servers[server] = { tools };
        pulled++;
        printChanges(write, server, old.servers[server]?.tools ?? [], tools);
      } catch (error) {
        failed++;
        const tokenSecrets = app.mcp.authFile === undefined ? [] : await authTokenSecrets(app.mcp.authFile, server);
        const message = redact(errorText(error), [...definitionSecrets(definition), ...tokenSecrets]);
        if (error instanceof McpOAuthAuthorizationRequiredError) {
          write(`${server}: not signed in; run: pi-workflows mcp login <app file> ${server}; keeping its locked tools`);
        } else {
          write(`${server}: ${boundedServerText(message)}; keeping its locked tools`);
        }
        const previous = old.servers[server];
        if (previous !== undefined) next.servers[server] = previous;
      }
    }
    await writeMcpLock(app.mcp.lock, next);
    removedServers(write, old, next);
  } finally {
    if (openedDocker && docker !== undefined) {
      await docker.removeWorkspace?.(0).catch(() => {});
      await docker.close?.();
    }
  }
  return { failed, pulled };
}

function isDockerServer(definition: McpServerDefinition): boolean {
  return definition.transport === "stdio" && definition.environment === "docker";
}

function dockerPull(
  server: string,
  definition: McpServerDefinition,
  docker: EnvironmentDefinition | undefined,
  scope: EnvironmentScope,
): { environment: EnvironmentDefinition; reference: EnvironmentReference; scope: EnvironmentScope } {
  if (docker === undefined) throw new Error('this host has no environment kind "docker"');
  if (definition.transport !== "stdio" || definition.environment !== "docker") {
    throw new Error("not a docker server");
  }
  const workspace = `mcp-pull-${server.replace(/_/g, "-")}`.slice(0, 32);
  return {
    environment: docker,
    reference: { kind: "docker", image: definition.image ?? "", workspace },
    scope,
  };
}

function pullView(databaseId: string): EnvironmentView {
  return {
    databaseId,
    executionEndedAt: async () => 0,
    executionLive: async () => false,
    executionRests: async () => false,
    report: () => {
      // Pull reports its own failures; a cleanup error must not hide its result.
    },
  };
}

function printChanges(write: (line: string) => void, server: string, before: readonly McpLockedTool[], after: readonly McpLockedTool[]): void {
  const oldTools = new Map(before.map((tool) => [tool.name, tool]));
  const newTools = new Map(after.map((tool) => [tool.name, tool]));
  for (const tool of after) {
    const previous = oldTools.get(tool.name);
    if (previous === undefined) write(`${server}: + ${boundedServerText(tool.name)}`);
    else if (lockedToolText(previous) !== lockedToolText(tool)) write(`${server}: ~ ${boundedServerText(tool.name)}`);
  }
  for (const tool of before) {
    if (!newTools.has(tool.name)) write(`${server}: - ${boundedServerText(tool.name)}`);
  }
  if (before.length === 0 && after.length === 0) write(`${server}: no tools`);
}

function removedServers(write: (line: string) => void, before: McpLock, after: McpLock): void {
  for (const server of Object.keys(before.servers)) {
    if (after.servers[server] === undefined) write(`${server}: - server`);
  }
}

function redact(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length < 8) continue;
    result = result.split(secret).join("[redacted]");
  }
  return result;
}

