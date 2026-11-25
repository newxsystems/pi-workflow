// The owner's MCP OAuth file: tokens by server name and URL, written atomically, with a cross-process refresh lock.
import { randomUUID } from "node:crypto";
import { chmod, link, lstat, mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import type { McpOAuthServerStore, McpOAuthState } from "@earendil-works/pi-mcp/oauth";
import { McpRefreshLockBusyError } from "@earendil-works/pi-mcp/oauth";

type AuthEntry = {
  url: string;
  state: McpOAuthState;
  updatedAt: number;
};

type AuthFile = {
  version: 1;
  servers: Record<string, AuthEntry>;
};

const LOCK_WAIT_MS = 10_000;
const LOCK_RETRY_MS = 100;
const LOCK_REFRESH_MS = 5_000;
/** A lock not refreshed for this long is stale, also when its pid was reused by another process. */
const LOCK_STALE_MS = 30_000;

export type OAuthStatus = "signed_in" | "expired" | "not_signed_in";

/** Refuses a file another user can read, and one that is pi's own auth.json. */
export async function checkAuthFile(path: string): Promise<void> {
  const absolute = resolve(path);
  const piAuth = resolve(homedir(), ".pi/agent/auth.json");
  if (absolute === piAuth || /[/\\]\.pi[/\\]agent[/\\]auth\.json$/.test(absolute)) {
    throw new Error(`The MCP auth file must not be pi's own auth.json: ${absolute}`);
  }
  const info = await lstat(absolute).catch((error: unknown) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
  const folder = await lstat(dirname(absolute)).catch((error: unknown) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
  if (folder !== undefined && (folder.mode & 0o077) !== 0) {
    throw new Error(`The MCP auth folder ${dirname(absolute)} is accessible by others; run: chmod 700 ${dirname(absolute)}`);
  }
  if (info === undefined) return;
  if (info.isSymbolicLink()) throw new Error(`The MCP auth file ${absolute} must not be a symbolic link`);
  if (!info.isFile()) throw new Error(`The MCP auth file ${absolute} is not a regular file`);
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`The MCP auth file ${absolute} is readable by others; run: chmod 600 ${absolute}`);
  }
}

/** One server's store in the owner's auth file. Reads happen at each use, so a login needs no restart. */
export class FileMcpAuthStore implements McpOAuthServerStore {
  readonly #file: string;
  readonly #server: string;
  readonly #url: string;
  /** The refresh lock this store holds now, so `save` can check that it still owns it. */
  #lock: Lock | undefined;

  constructor(file: string, server: string, url: string) {
    this.#file = file;
    this.#server = server;
    this.#url = url;
  }

  async load(): Promise<McpOAuthState | undefined> {
    const file = await readAuthFileOrMissing(this.#file);
    const entry = file?.servers[this.#server];
    if (entry === undefined || entry.url !== this.#url) return undefined;
    return entry.state;
  }

  async save(state: McpOAuthState): Promise<void> {
    if (state.serverUrl !== this.#url) {
      throw new Error(`The OAuth state for "${this.#server}" names another server URL`);
    }
    // Another process may have broken the lock as stale; then this refresh must not write.
    if (this.#lock !== undefined && !(await ownsLock(this.#lock))) throw new McpRefreshLockBusyError();
    await updateAuthFile(this.#file, (file) => {
      file.servers[this.#server] = { url: this.#url, state, updatedAt: Date.now() };
    });
  }

  async withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
    // The first sign-in runs before any save, so the folder (0700) must exist before the lock file.
    await mkdir(dirname(this.#file), { recursive: true, mode: 0o700 });
    const lock = await acquireLock(`${this.#file}.lock`);
    this.#lock = lock;
    try {
      return await fn();
    } finally {
      if (this.#lock === lock) this.#lock = undefined;
      await releaseLock(lock);
    }
  }
}

/** Removes one server's entry; a missing file is already logged out. */
export async function removeAuthEntry(file: string, server: string): Promise<boolean> {
  const existing = await readAuthFileOrMissing(file);
  if (existing === undefined || existing.servers[server] === undefined) return false;
  await updateAuthFile(file, (state) => {
    delete state.servers[server];
  });
  return true;
}

/** Signed in, expired, or not signed in, without reading a token out. */
export async function oauthStatus(file: string, server: string, url: string): Promise<OAuthStatus> {
  const entry = (await readAuthFileOrMissing(file))?.servers[server];
  if (entry === undefined || entry.url !== url || entry.state.tokens === undefined) return "not_signed_in";
  const expiresAt = entry.state.tokensExpireAt;
  if (expiresAt !== undefined && expiresAt <= Date.now()) return "expired";
  return "signed_in";
}

/** Access and refresh tokens of one server, for redaction only; a missing or broken file has none. */
export async function authTokenSecrets(file: string, server: string): Promise<string[]> {
  try {
    const entry = (await readAuthFileOrMissing(file))?.servers[server];
    const tokens = entry?.state.tokens;
    if (tokens === undefined) return [];
    return [tokens.access_token, tokens.refresh_token, tokens.id_token]
      .filter((token): token is string => typeof token === "string" && token.length >= 8);
  } catch {
    return [];
  }
}

type Lock = { path: string; token: string; timer: ReturnType<typeof setInterval> | undefined };

async function acquireLock(path: string): Promise<Lock> {
  const token = `${process.pid}:${randomUUID()}`;
  const started = Date.now();
  for (;;) {
    if (await createLock(path, token)) {
      const lock: Lock = { path, token, timer: undefined };
      lock.timer = setInterval(() => {
        // Never refresh a lock another process created after breaking this one as stale.
        void ownsLock(lock).then((owned) => {
          if (!owned) return;
          const now = new Date();
          return utimes(path, now, now);
        }).catch(() => {});
      }, LOCK_REFRESH_MS);
      lock.timer.unref();
      return lock;
    }
    const held = await lockText(path);
    if (held === undefined) continue;
    const info = await lstat(path).catch(() => undefined);
    const fresh = info !== undefined && Date.now() - info.mtimeMs <= LOCK_STALE_MS;
    if (fresh && lockProcessAlive(held)) {
      if (Date.now() - started >= LOCK_WAIT_MS) throw new McpRefreshLockBusyError();
      await new Promise((resolveWait) => setTimeout(resolveWait, LOCK_RETRY_MS));
      continue;
    }
    await breakStaleLock(path, held);
  }
}

/** Creates the lock only once its token is complete, so a waiter never reads a half-written fresh lock. */
async function createLock(path: string, token: string): Promise<boolean> {
  const temp = `${path}.new-${randomUUID()}`;
  await writeFile(temp, token, { mode: 0o600 });
  try {
    await link(temp, path);
    return true;
  } catch (error) {
    if (isExists(error)) return false;
    throw error;
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

/** A lock's text and the pid in it; undefined when the lock vanished. */
async function lockText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

function lockProcessAlive(text: string): boolean {
  const pid = Number(text.split(":", 1)[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(typeof error === "object" && error !== null && "code" in error &&
      (error as { code?: unknown }).code === "ESRCH");
  }
}

/** Moves a stale holder's lock aside; puts it back when what was moved was not the stale lock. */
async function breakStaleLock(path: string, expected: string): Promise<void> {
  const moved = `${path}.stale-${randomUUID()}`;
  try {
    await rename(path, moved);
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
  const actual = await readFile(moved, "utf8").catch(() => undefined);
  if (actual === expected) {
    await rm(moved, { force: true });
    return;
  }
  // Another waiter replaced the lock between the read and the rename. Link it back without overwriting a lock
  // another waiter may have created meanwhile; a failed put-back means this moved lock is lost, never a fresh one.
  await link(moved, path).catch(() => {});
  await rm(moved, { force: true }).catch(() => {});
}

/** Whether the lock file still carries this holder's token. */
async function ownsLock(lock: Lock): Promise<boolean> {
  try {
    return (await readFile(lock.path, "utf8")) === lock.token;
  } catch {
    return false;
  }
}

async function releaseLock(lock: Lock): Promise<void> {
  if (lock.timer !== undefined) clearInterval(lock.timer);
  try {
    const text = await readFile(lock.path, "utf8");
    if (text !== lock.token) return;
    await rm(lock.path, { force: true });
  } catch {
    // A lock broken as stale is already free.
  }
}

async function readAuthFileOrMissing(file: string): Promise<AuthFile | undefined> {
  try {
    return await readAuthFile(file);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function readAuthFile(file: string): Promise<AuthFile> {
  const info = await lstat(file);
  if (info.isSymbolicLink()) throw new Error(`The MCP auth file ${file} must not be a symbolic link`);
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`The MCP auth file ${file} is readable by others; run: chmod 600 ${file}`);
  }
  const text = await readFile(file, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown; // the auth file is JSON data
  } catch (error) {
    throw new Error(`The MCP auth file ${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`The MCP auth file ${file} is not an auth file`);
  }
  const record = parsed as Record<string, unknown>; // checked field by field below
  if (record["version"] !== 1) throw new Error(`The MCP auth file ${file} has an unknown version`);
  const servers = record["servers"];
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    throw new Error(`The MCP auth file ${file} has no servers`);
  }
  const result: AuthFile = { version: 1, servers: {} };
  for (const [name, entry] of Object.entries(servers)) {
    if (typeof entry !== "object" || entry === null) continue;
    const value = entry as Record<string, unknown>; // checked next
    const url = value["url"];
    const state = value["state"];
    const updatedAt = value["updatedAt"];
    if (typeof url !== "string" || typeof state !== "object" || state === null) continue;
    result.servers[name] = {
      url,
      state: state as McpOAuthState, // stored by pi-mcp and checked when used
      updatedAt: typeof updatedAt === "number" ? updatedAt : 0,
    };
  }
  return result;
}

async function updateAuthFile(file: string, change: (state: AuthFile) => void): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // A short write lock, separate from the refresh lock: login, logout and a refresh save cannot lose one another.
  const lock = await acquireLock(`${file}.write.lock`);
  try {
    const existing = await readAuthFileOrMissing(file);
    const state: AuthFile = existing ?? { version: 1, servers: {} };
    change(state);
    const temp = `${file}.tmp-${randomUUID()}`;
    try {
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  } finally {
    await releaseLock(lock);
  }
}

/** The name the default auth file has, for help text; never a token. */
export function defaultAuthFile(): string {
  return resolve(homedir(), ".pi-workflows", "mcp-auth.json");
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "ENOENT";
}

function isExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "EEXIST";
}
