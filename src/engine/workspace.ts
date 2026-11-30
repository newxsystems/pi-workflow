// Host code's handle on a session's environment, for steps that must move files or run commands there.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv, ShellExecOptions } from "@earendil-works/pi-durable/env";
import type {
  EnvironmentDefinition,
  EnvironmentReference,
  EnvironmentScope,
  WorkspaceCommandOptions,
  WorkspaceCommandResult,
  WorkspaceHandle,
} from "./environments.ts";

/** The most command output, file content and copied file tree a workspace handle moves in one call. */
export const MAX_WORKSPACE_BYTES = 256 * 1024 * 1024;
const MAX_EXEC_BYTES = 256 * 1024;
const MAX_READ_BYTES = 256 * 1024;
const MAX_COPY_ENTRIES = 10_000;
const STALE_PARTIAL_MS = 60 * 60 * 1000;

/** Opens a handle on the environment a reference names. A reference that kind refuses fails with its message. */
export async function openWorkspace(
  environments: ReadonlyMap<string, EnvironmentDefinition>,
  reference: EnvironmentReference,
  scope: EnvironmentScope,
  signal: AbortSignal,
): Promise<WorkspaceHandle> {
  const definition = environments.get(reference.kind);
  if (definition === undefined) throw new Error(`Environment kind "${reference.kind}" is not provided by this host`);
  const problem = await definition.check(reference, scope);
  if (problem !== undefined) throw new Error(`The workspace is refused: ${problem}`);
  const env = await definition.create(reference, scope);
  const commandEnv = definition.commandEnv?.(reference);
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  return {
    exec(argv, options) {
      return execIn(env, argv, context, commandEnv, options);
    },
    readFile(path) {
      return readRemoteText(env, path, context);
    },
    writeFile(path, content) {
      return writeRemote(env, path, content, context);
    },
    copyIn(hostPath, path) {
      return copyInto(env, hostPath, path, context);
    },
    copyOut(path, hostPath) {
      return copyOutOf(env, path, hostPath, context);
    },
  };
}

async function execIn(
  env: ExecutionEnv,
  argv: readonly string[],
  context: Context,
  commandEnv: Record<string, string> | undefined,
  options: WorkspaceCommandOptions | undefined,
): Promise<WorkspaceCommandResult> {
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== "string")) {
    throw new Error("A workspace command is an argv array of strings");
  }
  let output = "";
  let truncated = false;
  // A local environment starts from the host variables it lists; a step's own variables come on top of them.
  const vars = options?.env === undefined ? commandEnv : { ...(commandEnv ?? {}), ...options.env };
  const execOptions: ShellExecOptions = {
    ...(commandEnv === undefined ? {} : { inheritEnv: false }),
    ...(vars === undefined ? {} : { env: vars }),
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    onOutput(text) {
      if (truncated) return;
      const room = MAX_EXEC_BYTES - Buffer.byteLength(output, "utf8");
      if (room <= 0) {
        truncated = true;
        return;
      }
      const bytes = Buffer.from(text, "utf8");
      if (bytes.length <= room) {
        output += text;
        return;
      }
      output += bytes.subarray(0, room).toString("utf8");
      truncated = true;
    },
  };
  const result = await env.exec([...argv], execOptions, context);
  if (!result.ok) throw new Error(`Workspace command failed: ${result.error.message}`);
  return { exitCode: result.value.exitCode, output, truncated };
}

async function readRemoteText(env: ExecutionEnv, path: string, context: Context): Promise<string> {
  return (await readRemoteBytes(env, path, context, MAX_READ_BYTES)).toString("utf8");
}

async function writeRemote(
  env: ExecutionEnv,
  path: string,
  content: string | Uint8Array,
  context: Context,
): Promise<void> {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  if (bytes.length > MAX_WORKSPACE_BYTES) {
    throw new Error(`A workspace write is above ${MAX_WORKSPACE_BYTES} bytes (${bytes.length} bytes)`);
  }
  const result = await env.writeFile(path, bytes, context);
  if (!result.ok) throw new Error(`Could not write ${path}: ${result.error.message}`);
}

async function readRemoteBytes(
  env: ExecutionEnv,
  path: string,
  context: Context,
  limit: number,
): Promise<Buffer> {
  const reader = await env.openBinaryReader(path, { noFollow: true }, context);
  if (!reader.ok) throw new Error(`Could not open ${path}: ${reader.error.message}`);
  const bound = reader.value;
  try {
    const info = await bound.info(context);
    if (!info.ok) throw new Error(`Could not read ${path}: ${info.error.message}`);
    if (info.value.size > limit) {
      throw new Error(`${path} is above ${limit} bytes (${info.value.size} bytes)`);
    }
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset < info.value.size) {
      const chunk = await bound.read(offset, Math.min(64 * 1024, info.value.size - offset), context);
      if (!chunk.ok) throw new Error(`Could not read ${path}: ${chunk.error.message}`);
      if (chunk.value.length === 0) break;
      chunks.push(Buffer.from(chunk.value));
      offset += chunk.value.length;
    }
    return Buffer.concat(chunks);
  } finally {
    await bound.close(context);
  }
}

/** Copies a host tree or file into the environment; a symbolic link is refused, never followed. */
async function copyInto(env: ExecutionEnv, hostPath: string, path: string, context: Context): Promise<void> {
  if (!isAbsolute(hostPath)) throw new Error(`copyIn needs an absolute host path, not "${hostPath}"`);
  await copyEntry(env, hostPath, path, context);
}

async function copyEntry(env: ExecutionEnv, hostPath: string, path: string, context: Context): Promise<void> {
  const info = await lstat(hostPath);
  if (info.isSymbolicLink()) throw new Error(`copyIn does not follow the symbolic link ${hostPath}`);
  if (info.isDirectory()) {
    const created = await env.createDir(path, { recursive: true }, context);
    if (!created.ok) throw new Error(`Could not create ${path}: ${created.error.message}`);
    for (const name of await readdir(hostPath)) {
      await copyEntry(env, join(hostPath, name), `${path.replace(/\/+$/, "")}/${name}`, context);
    }
    return;
  }
  if (!info.isFile()) throw new Error(`copyIn copies regular files and directories only: ${hostPath}`);
  await writeRemote(env, path, await readFile(hostPath), context);
}

/**
 * Copies one remote file or directory out, written against a hostile source: regular files and directories only,
 * no link followed, nothing outside the target, an existing target refused, and a temp name until the very end.
 */
async function copyOutOf(env: ExecutionEnv, path: string, hostPath: string, context: Context): Promise<void> {
  if (!isAbsolute(hostPath)) throw new Error(`copyOut needs an absolute host path, not "${hostPath}"`);
  const parent = resolve(hostPath, "..");
  const parentInfo = await stat(parent);
  if (!parentInfo.isDirectory()) throw new Error(`The target's folder ${parent} is not a directory`);
  const name = basename(hostPath);
  await removeStalePartials(parent, name);
  const root = await env.fileInfo(path, context);
  if (!root.ok) throw new Error(`Could not read ${path}: ${root.error.message}`);
  if (root.value.kind === "symlink") throw new Error(`copyOut does not follow the symbolic link ${path}`);
  if (root.value.kind !== "file" && root.value.kind !== "directory") {
    throw new Error(`copyOut copies regular files and directories only: ${path}`);
  }
  if (await targetExists(hostPath)) {
    if (await sameTree(env, path, hostPath, context)) return;
    throw new Error(`copyOut refuses the existing target ${hostPath}`);
  }
  const temp = join(parent, `.${name}.partial-${randomUUID()}`);
  try {
    if (root.value.kind === "file") {
      checkCopyBounds(1, root.value.size);
      await copyRemoteFile(env, path, temp, context, root.value.size);
      await renameInto(temp, hostPath);
      return;
    }
    await mkdir(temp, { mode: 0o700 });
    await copyRemoteDirectory(env, path, temp, context, { entries: 0, bytes: 0 });
    await renameInto(temp, hostPath);
  } catch (error) {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

type CopyCounts = { entries: number; bytes: number };

/** Copies one remote directory tree, including dot entries such as `.git`; links are refused. */
async function copyRemoteDirectory(
  env: ExecutionEnv,
  remote: string,
  target: string,
  context: Context,
  counts: CopyCounts,
): Promise<void> {
  const entries = await env.listDir(remote, context);
  if (!entries.ok) throw new Error(`Could not list ${remote}: ${entries.error.message}`);
  if (entries.value.length > MAX_COPY_ENTRIES) {
    throw new Error(`copyOut found more than ${MAX_COPY_ENTRIES} entries in ${remote}`);
  }
  for (const entry of entries.value) {
    const child = childName(entry.name);
    const nextRemote = remoteJoin(remote, child);
    const nextTarget = join(target, child);
    // Directories count too, and the bound is checked before anything is created.
    counts.entries++;
    checkCopyBounds(counts.entries, counts.bytes);
    if (entry.kind === "directory") {
      await mkdir(nextTarget, { recursive: true, mode: 0o700 });
      await copyRemoteDirectory(env, nextRemote, nextTarget, context, counts);
      continue;
    }
    if (entry.kind !== "file") throw new Error(`copyOut does not follow links: ${child}`);
    const size = await copyRemoteFile(env, nextRemote, nextTarget, context);
    counts.bytes += size;
    checkCopyBounds(counts.entries, counts.bytes);
  }
}

/** Whether the target already holds exactly the remote tree: names, kinds, sizes and SHA-256. */
async function sameTree(env: ExecutionEnv, remote: string, target: string, context: Context): Promise<boolean> {
  try {
    return await sameEntry(env, remote, target, context, { entries: 0, bytes: 0 });
  } catch {
    // An unreadable or changing target is not the same tree; an abort still stops the step.
    if (context.abortSignal?.aborted) throw new Error("The copy was aborted");
    return false;
  }
}

async function sameEntry(
  env: ExecutionEnv,
  remote: string,
  target: string,
  context: Context,
  counts: CopyCounts,
): Promise<boolean> {
  const remoteInfo = await env.fileInfo(remote, context);
  if (!remoteInfo.ok) return false;
  const hostInfo = await lstat(target).catch(() => undefined);
  if (hostInfo === undefined) return false;
  if (remoteInfo.value.kind === "file") {
    if (!hostInfo.isFile() || hostInfo.size !== remoteInfo.value.size) return false;
    counts.entries++;
    counts.bytes += remoteInfo.value.size;
    try {
      checkCopyBounds(counts.entries, counts.bytes);
    } catch {
      return false;
    }
    const remoteHash = await hashRemoteFile(env, remote, remoteInfo.value.size, context);
    const hostHash = await hashLocalFile(target);
    return remoteHash !== undefined && hostHash !== undefined && remoteHash === hostHash;
  }
  if (remoteInfo.value.kind !== "directory" || !hostInfo.isDirectory()) return false;
  const [remoteEntries, hostNames] = await Promise.all([
    env.listDir(remote, context),
    readdir(target),
  ]);
  if (!remoteEntries.ok) return false;
  const remoteNames = remoteEntries.value.map((entry) => entry.name).sort();
  const sortedHost = [...hostNames].sort();
  if (remoteNames.length !== sortedHost.length) return false;
  for (let index = 0; index < remoteNames.length; index++) {
    if (remoteNames[index] !== sortedHost[index]) return false;
  }
  for (const entry of remoteEntries.value) {
    const child = childName(entry.name);
    counts.entries++;
    try {
      checkCopyBounds(counts.entries, counts.bytes);
    } catch {
      return false;
    }
    if (!(await sameEntry(env, remoteJoin(remote, child), join(target, child), context, counts))) return false;
  }
  return true;
}

function childName(name: string): string {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw new Error(`copyOut refused the path outside its target: ${name}`);
  }
  return name;
}

async function hashRemoteFile(
  env: ExecutionEnv,
  path: string,
  size: number,
  context: Context,
): Promise<string | undefined> {
  const reader = await env.openBinaryReader(path, { noFollow: true }, context);
  if (!reader.ok) return undefined;
  const bound = reader.value;
  try {
    const info = await bound.info(context);
    if (!info.ok || info.value.size !== size) return undefined;
    const hash = createHash("sha256");
    let offset = 0;
    while (offset < size) {
      const chunk = await bound.read(offset, Math.min(64 * 1024, size - offset), context);
      if (!chunk.ok) return undefined;
      if (chunk.value.length === 0) break;
      hash.update(chunk.value);
      offset += chunk.value.length;
    }
    return offset === size ? hash.digest("hex") : undefined;
  } finally {
    await bound.close(context);
  }
}

function hashLocalFile(path: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", () => resolve(undefined));
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

async function targetExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

/** Removes incomplete copies of this target left by a killed copyOut more than an hour ago. */
async function removeStalePartials(parent: string, name: string): Promise<void> {
  const prefix = `.${name}.partial-`;
  const cutoff = Date.now() - STALE_PARTIAL_MS;
  const names = await readdir(parent).catch(() => [] as string[]);
  for (const entry of names) {
    if (!entry.startsWith(prefix)) continue;
    const path = join(parent, entry);
    const info = await lstat(path).catch(() => undefined);
    if (info === undefined || info.mtimeMs > cutoff) continue;
    await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

/** Reads one remote regular file without following its final link into `target`, and returns its size. */
async function copyRemoteFile(
  env: ExecutionEnv,
  path: string,
  target: string,
  context: Context,
  knownSize?: number,
): Promise<number> {
  const reader = await env.openBinaryReader(path, { noFollow: true }, context);
  if (!reader.ok) throw new Error(`Could not open ${path}: ${reader.error.message}`);
  const bound = reader.value;
  try {
    const info = await bound.info(context);
    if (!info.ok) throw new Error(`Could not read ${path}: ${info.error.message}`);
    const size = info.value.size;
    if (knownSize === undefined) checkCopyBounds(1, size);
    const file = await open(target, "wx", 0o600);
    try {
      let offset = 0;
      while (offset < size) {
        const chunk = await bound.read(offset, Math.min(64 * 1024, size - offset), context);
        if (!chunk.ok) throw new Error(`Could not read ${path}: ${chunk.error.message}`);
        if (chunk.value.length === 0) break;
        await file.write(chunk.value);
        offset += chunk.value.length;
      }
    } finally {
      await file.close();
    }
    return size;
  } finally {
    await bound.close(context);
  }
}

function checkCopyBounds(entries: number, bytes: number): void {
  if (entries > MAX_COPY_ENTRIES) throw new Error(`copyOut found more than ${MAX_COPY_ENTRIES} entries`);
  if (bytes > MAX_WORKSPACE_BYTES) {
    throw new Error(`copyOut found more than ${MAX_WORKSPACE_BYTES} bytes (${bytes} bytes)`);
  }
}

function relativeParts(relative: string): string[] {
  if (relative === "" || relative.startsWith("/") || relative.includes("\\")) {
    throw new Error(`copyOut refused the path outside its target: ${relative}`);
  }
  const parts = relative.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`copyOut refused the path outside its target: ${relative}`);
  }
  return parts;
}

function remoteJoin(base: string, relative: string): string {
  return `${base.replace(/\/+$/, "")}/${relative}`;
}

async function refuseExisting(hostPath: string): Promise<void> {
  try {
    await lstat(hostPath);
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
  throw new Error(`copyOut refuses the existing target ${hostPath}`);
}

async function renameInto(source: string, target: string): Promise<void> {
  // Node has no no-clobber rename; the second check fails for an ordinary existing target, not for a race.
  await refuseExisting(target);
  await rename(source, target);
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "ENOENT";
}
