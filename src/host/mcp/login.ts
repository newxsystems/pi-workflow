// `mcp login`, `mcp logout` and `mcp status`: the owner's loopback sign-in, with no database and no server restart.
import { createInterface } from "node:readline";
import type { App } from "../app.ts";
import { definitionSecrets, type McpHttpDefinition } from "./definitions.ts";
import {
  completeMcpSignIn,
  listenForLoopbackSignIn,
  McpSignInCancelledError,
  startMcpSignIn,
  waitForLoopbackSignIn,
  type McpOAuthSettings,
} from "@earendil-works/pi-mcp/oauth";
import { authTokenSecrets, checkAuthFile, FileMcpAuthStore, oauthStatus, removeAuthEntry } from "./oauth-store.ts";
import { errorText } from "../../engine/bounds.ts";

const CLIENT_NAME = "pi-workflows";
const LOGIN_TIMEOUT_MS = 5 * 60_000;

type Write = (line: string) => void;

/** The HTTP OAuth server named by the command, or a clear refusal. */
function oauthServer(app: App, server: string): { definition: McpHttpDefinition; authFile: string } {
  if (app.mcp === undefined) throw new Error("This app has no mcp configuration");
  const definition = app.mcp.servers[server];
  if (definition === undefined) throw new Error(`No MCP server is named "${server}"`);
  if (definition.transport !== "http" || definition.oauth === undefined) {
    throw new Error(`MCP server "${server}" is not an HTTP server with oauth`);
  }
  if (app.mcp.authFile === undefined || app.mcp.authFile === "") {
    throw new Error("This app needs mcp.authFile before a server can sign in");
  }
  return { definition, authFile: app.mcp.authFile };
}

/** Signs in on loopback: prints the link, takes the callback or a pasted redirect URL, stores tokens at 0600. */
export async function loginMcp(
  app: App,
  server: string,
  write: Write = (line) => process.stdout.write(`${line}\n`),
): Promise<void> {
  const chosen = oauthServer(app, server);
  await checkAuthFile(chosen.authFile);
  const settings = oauthSettings(chosen.definition);
  const store = new FileMcpAuthStore(chosen.authFile, server, chosen.definition.url);
  const callback = await listenForLoopbackSignIn({
    serverUrl: chosen.definition.url,
    store,
    settings,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGIN_TIMEOUT_MS);
  try {
    const signIn = {
      serverUrl: chosen.definition.url,
      store,
      settings,
      redirectUrl: callback.redirectUrl,
      clientName: CLIENT_NAME,
      signal: controller.signal,
    };
    const started = await startMcpSignIn(signIn);
    if (started.kind === "authorized") {
      write(`Signed in to ${server}`);
      return;
    }
    write(`Open this link to sign in to ${server}:`);
    write(started.authorizationUrl);
    const response = await waitForLoopbackSignIn({
      callback: callback.callback,
      authorization: started,
      promptForRedirectUrl: promptForRedirect,
      signal: controller.signal,
    });
    await completeMcpSignIn({ ...signIn, authorization: started, response });
    write(`Signed in to ${server}`);
  } catch (error) {
    if (error instanceof McpSignInCancelledError) {
      throw new Error("Sign-in was cancelled or took longer than 5 minutes");
    }
    const secrets = [...definitionSecrets(chosen.definition), ...await authTokenSecrets(chosen.authFile, server)];
    throw new Error(redact(errorText(error), secrets));
  } finally {
    clearTimeout(timer);
    await callback.callback.close().catch(() => {});
  }
}

/** Removes one server's tokens; nothing else in the file changes. */
export async function logoutMcp(
  app: App,
  server: string,
  write: Write = (line) => process.stdout.write(`${line}\n`),
): Promise<void> {
  if (app.mcp === undefined) throw new Error("This app has no mcp configuration");
  if (app.mcp.servers[server] === undefined) throw new Error(`No MCP server is named "${server}"`);
  if (app.mcp.authFile === undefined) throw new Error("This app has no mcp.authFile");
  const removed = await removeAuthEntry(app.mcp.authFile, server);
  write(removed ? `Signed out of ${server}` : `${server} was not signed in`);
}

/** Signed in, expired or not signed in for every OAuth server; never prints a token. */
export async function statusMcp(
  app: App,
  write: Write = (line) => process.stdout.write(`${line}\n`),
): Promise<void> {
  if (app.mcp === undefined) throw new Error("This app has no mcp configuration");
  const file = app.mcp.authFile;
  for (const [server, definition] of Object.entries(app.mcp.servers).sort(([left], [right]) => left.localeCompare(right))) {
    if (definition.transport !== "http" || definition.oauth === undefined) {
      write(`${server}: no oauth`);
      continue;
    }
    if (file === undefined) {
      write(`${server}: not signed in`);
      continue;
    }
    await checkAuthFile(file);
    write(`${server}: ${await oauthStatus(file, server, definition.url)}`);
  }
}

function oauthSettings(definition: McpHttpDefinition): McpOAuthSettings {
  const oauth = definition.oauth;
  if (oauth === undefined) return {};
  return {
    ...(oauth.clientId === undefined ? {} : { clientId: oauth.clientId }),
    ...(oauth.clientSecret === undefined ? {} : { clientSecret: oauth.clientSecret() }),
    ...(oauth.scope === undefined ? {} : { scope: oauth.scope }),
    ...(oauth.callbackPort === undefined ? {} : { callbackPort: oauth.callbackPort }),
    ...(oauth.callbackUrl === undefined ? {} : { callbackUrl: oauth.callbackUrl }),
  };
}

function redact(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length < 8) continue;
    result = result.split(secret).join("[redacted]");
  }
  return result;
}

/** A pasted redirect URL from the browser, or undefined when the callback arrived first. */
function promptForRedirect(signal: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    let settled = false;
    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      lines.close();
      resolve(value);
    };
    const onAbort = (): void => finish(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    lines.question("Paste the redirect URL if the browser cannot reach this machine: ", (answer) => {
      const text = answer.trim();
      finish(text === "" ? undefined : text);
    });
  });
}
