// The host side of chunk workspace snapshots: content-addressed chunks and manifests, and the commands of a capture.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { WorkspaceCommandResult, WorkspaceHandle } from "../engine/environments.ts";
import { errorText } from "../engine/bounds.ts";
import {
  SNAPSHOT_CHUNK_BYTES,
  type ChunkSnapshotConfig,
  type ChunkSnapshotReference,
  type ChunkSnapshotStore,
  type CreateSnapshotOptions,
  type RestoreSnapshotOptions,
} from "../engine/snapshots.ts";
import type { SnapshotLock } from "./snapshot-lock.ts";

const MANIFEST_VERSION = 1;
/** Paths removed by one command when a restore empties the workspace. */
const REMOVE_BATCH = 200;
/** Where chunk and restore files are made inside the workspace, outside the snapshotted folder. */
const WORK_ROOT = "/tmp";
/** A checkpoint key names the manifest file, so it is a plain file name and nothing else. */
const SAFE_KEY = /^[A-Za-z0-9._-]{1,128}$/;
const CHUNK_BLOCK = SNAPSHOT_CHUNK_BYTES / (1024 * 1024);

type FileEntry = {
  path: string;
  kind: "file";
  size: number;
  /** The SHA-256 of the whole file, checked again after a restore. */
  hash: string;
  /** The executable bit is the only mode a restore keeps. */
  exec: boolean;
  /** The SHA-256 of each chunk, in file order. */
  chunks: string[];
};
type DirEntry = { path: string; kind: "dir" };
type LinkEntry = { path: string; kind: "link"; target: string };
type Entry = FileEntry | DirEntry | LinkEntry;
/** One workspace's tree, as the store keeps it: entries in path order, plus nothing else. */
type Manifest = { version: 1; workspace: string; entries: Entry[] };
type Hasher = { name: string; argv: (file: string) => string[] };
type Result = { code: number; output: string; truncated: boolean };
type FoundFile = { path: string; size: number; exec: boolean };

/** The chunk store plus what retention needs: whether an execution has data, its removal, and the object sweep. */
export type ChunkSnapshotHost = ChunkSnapshotStore & {
  hasData(executionId: number, workspace: string): Promise<boolean>;
  removeData(executionId: number, workspace: string): Promise<void>;
  /** Removes every chunk object no remaining manifest names, and what a crashed capture left in the store. */
  sweep(workspace: string): Promise<void>;
};

/** The chunk store: one content-addressed object per 4 MiB piece, and one manifest per checkpoint. */
export function chunkSnapshots(options: { database: string; lock: SnapshotLock }): ChunkSnapshotHost {
  const root = `${options.database}.snapshots/chunks`;
  const objects = join(root, "objects");
  const manifests = join(root, "manifests");
  const temp = join(root, "tmp");
  const lock = options.lock;

  const objectOf = (hash: string): string => join(objects, hash.slice(0, 2), hash);

  const objectExists = async (hash: string): Promise<boolean> =>
    (await stat(objectOf(hash)).catch(() => undefined)) !== undefined;

  /** Copies one chunk out of the workspace into the store, unless the store already has it. */
  const storeChunk = async (handle: WorkspaceHandle, piece: string, hash: string): Promise<void> => {
    if (await objectExists(hash)) return;
    await mkdir(temp, { recursive: true, mode: 0o700 });
    const copied = join(temp, `${randomUUID()}.chunk`);
    await handle.copyOut(piece, copied);
    // The workspace may have changed since it was hashed, so the copy proves itself before it gets the name.
    const actual = createHash("sha256").update(await readFile(copied)).digest("hex");
    if (actual !== hash) {
      await rm(copied, { force: true });
      throw new Error(
        `A chunk of the workspace does not hash to its name: the file changed during the checkpoint`,
      );
    }
    const target = objectOf(hash);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await rename(copied, target);
  };

  const writeManifest = async (executionId: number, workspace: string, key: string, bytes: Buffer): Promise<void> => {
    const target = join(manifests, String(executionId), workspace, `${key}.json`);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await mkdir(temp, { recursive: true, mode: 0o700 });
    const staged = join(temp, `${randomUUID()}.json`);
    await writeFile(staged, bytes, { mode: 0o600 });
    // Renamed into place, so a crash never leaves a partial manifest under its name.
    await rename(staged, target);
  };

  /** Whether the store holds any manifest of this execution in this workspace. */
  const hasData = async (executionId: number, workspace: string): Promise<boolean> => {
    const entries = await readdir(join(manifests, String(executionId), workspace)).catch(() => [] as string[]);
    return entries.some((name) => name.endsWith(".json"));
  };

  /** Removes the execution's manifests in the workspace, then every chunk object no remaining manifest names. */
  const removeData = async (executionId: number, workspace: string): Promise<void> => {
    await rm(join(manifests, String(executionId), workspace), { recursive: true, force: true });
    await sweep(workspace);
  };

  /** The chunk hashes every remaining manifest names, from the whole store (objects are shared across workspaces). */
  const referencedChunks = async (): Promise<Set<string>> => {
    const referenced = new Set<string>();
    const files = await readdir(manifests, { recursive: true }).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const text = await readFile(join(manifests, file), "utf8").catch(() => undefined);
      if (text === undefined) continue;
      try {
        const manifest = JSON.parse(text) as { entries?: { chunks?: unknown }[] }; // a manifest this store wrote
        for (const entry of manifest.entries ?? []) {
          if (!Array.isArray(entry.chunks)) continue;
          for (const chunk of entry.chunks) if (typeof chunk === "string") referenced.add(chunk);
        }
      } catch {
        // A manifest that cannot be read names no chunks; its data would be useless to a restore anyway.
      }
    }
    return referenced;
  };

  const sweep = async (workspace: string): Promise<void> => {
    void workspace;
    const referenced = await referencedChunks();
    const prefixes = await readdir(objects).catch(() => [] as string[]);
    for (const prefix of prefixes) {
      const dir = join(objects, prefix);
      const names = await readdir(dir).catch(() => [] as string[]);
      for (const name of names) {
        if (!isHash(name) || referenced.has(name)) continue;
        await rm(join(dir, name), { force: true });
      }
    }
    // Copies a crashed capture left behind, and partial writes of a crashed drop.
    await rm(temp, { recursive: true, force: true });
  };

  const createLocked = async (options_: CreateSnapshotOptions & { config: ChunkSnapshotConfig }): Promise<ChunkSnapshotReference> => {
      const { workspace, config, executionId, key, handle } = options_;
      const path = config.path;
      checkKey(key);
      const hasher = await probeHasher(handle);
      await required(handle, ["mkdir", "-p", path], `Could not create ${path} in workspace "${workspace}"`);
      const files = await listFiles(handle, path, config.exclude);
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (total > config.maxBytes) {
        throw new Error(
          `The checkpoint of workspace "${workspace}" is ${total} bytes, above its maxBytes of ${config.maxBytes}`,
        );
      }
      const dirs = await listDirs(handle, path, config.exclude);
      const links = await listLinks(handle, path, config.exclude);
      const entries: Entry[] = [];
      for (const dir of dirs) entries.push({ path: dir, kind: "dir" });
      const empty = createHash("sha256").update("").digest("hex");
      // Stale work folders of this workspace are from an aborted attempt: one capture runs at a time.
      await clearStaleWork(handle, workspace);
      // One piece at a time under /tmp, removed as soon as it is stored, so the peak is one chunk.
      const work = workDir("chunks", workspace);
      let madeWork = false;
      try {
        for (const [index, file] of files.entries()) {
          const absolute = `${path}/${file.path}`;
          let hash: string;
          let chunks: string[];
          if (file.size === 0) {
            hash = empty;
            chunks = [];
          } else if (file.size <= SNAPSHOT_CHUNK_BYTES) {
            // The file is one chunk, so it is copied out as it is; an unchanged one is skipped below.
            hash = await hashOne(handle, hasher, absolute);
            chunks = [hash];
            await storeChunk(handle, absolute, hash);
          } else {
            if (!madeWork) {
              await required(handle, ["mkdir", "-p", work], `Could not make ${work} in workspace "${workspace}"`);
              madeWork = true;
            }
            // The whole file first, then each chunk made from it on its own: /tmp holds one piece at most.
            hash = await hashOne(handle, hasher, absolute);
            chunks = [];
            const count = Math.ceil(file.size / SNAPSHOT_CHUNK_BYTES);
            for (let chunk = 0; chunk < count; chunk++) {
              const piece = `${work}/${index}-${chunk}`;
              await required(
                handle,
                [
                  "dd", `if=${absolute}`, `of=${piece}`, `bs=${SNAPSHOT_CHUNK_BYTES}`, `skip=${chunk}`, "count=1",
                ],
                `Could not cut chunk ${chunk} of ${file.path} in workspace "${workspace}"`,
              );
              const pieceHash = await hashOne(handle, hasher, piece);
              await storeChunk(handle, piece, pieceHash);
              await optional(handle, ["rm", "-f", piece]);
              chunks.push(pieceHash);
            }
          }
          // The pieces are what a restore writes: their hash must be the file's hash, and its size must still hold.
          if ((await sizeOf(handle, absolute)) !== file.size) {
            throw new Error(`The file "${file.path}" of workspace "${workspace}" changed during the checkpoint`);
          }
          if (file.size > SNAPSHOT_CHUNK_BYTES) {
            const derived = await derivedFile(objectOf, chunks);
            if (derived.hash !== hash || derived.size !== file.size) {
              throw new Error(`The file "${file.path}" of workspace "${workspace}" changed during the checkpoint`);
            }
          }
          entries.push({ path: file.path, kind: "file", size: file.size, hash, exec: file.exec, chunks });
        }
      } finally {
        if (madeWork) await optional(handle, ["rm", "-rf", work]);
      }
      for (const link of links) entries.push({ path: link.path, kind: "link", target: link.target });
      entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
      const manifest: Manifest = { version: MANIFEST_VERSION, workspace, entries };
      const bytes = Buffer.from(`${JSON.stringify(manifest)}\n`, "utf8");
      const hash = createHash("sha256").update(bytes).digest("hex");
      await writeManifest(executionId, workspace, key, bytes);
    return { method: "chunks", workspace, manifest: hash, files: files.length, bytes: total };
  };

  const restoreLocked = async (
    options_: RestoreSnapshotOptions & { config: ChunkSnapshotConfig; reference: ChunkSnapshotReference },
  ): Promise<void> => {
      const { workspace, config, reference, sourceRun, key, handle } = options_;
      const path = config.path;
      checkKey(key);
      const manifest = await loadManifest(manifests, sourceRun, workspace, key, reference.manifest);
      // Every chunk is checked before anything is emptied, so a restore that cannot finish leaves the path as it was.
      for (const entry of manifest.entries) {
        if (entry.kind !== "file") continue;
        for (const chunk of entry.chunks) {
          if (await objectExists(chunk)) continue;
          throw new Error(`The snapshot of workspace "${workspace}" has no chunk ${chunk}: snapshot data missing`);
        }
      }
      const hasher = await probeHasher(handle);
      // Stale work folders of this workspace are from an aborted attempt: one restore runs at a time.
      await clearStaleWork(handle, workspace);
      await required(handle, ["mkdir", "-p", path], `Could not create ${path} in workspace "${workspace}"`);
      // An earlier version put its restore pieces inside the path; the emptying below removes one, and so does this.
      await optional(handle, ["rm", "-rf", `${path}/.pi-restore`]);
      await emptyPath(handle, path);
      for (const entry of manifest.entries) {
        if (entry.kind !== "dir") continue;
        await required(handle, ["mkdir", "-p", `${path}/${entry.path}`], `Could not rebuild the folder ${entry.path}`);
      }
      const work = workDir("restore", workspace);
      const chunksDir = `${work}/chunks`;
      let madeWork = false;
      try {
        for (const [index, entry] of manifest.entries.entries()) {
          if (entry.kind !== "file") continue;
          const target = `${path}/${entry.path}`;
          if (entry.size === 0) {
            await handle.writeFile(target, "");
          } else if (entry.chunks.length === 1) {
            await handle.copyIn(objectOf(entry.chunks[0] ?? ""), target);
          } else {
            if (!madeWork) {
              await required(handle, ["mkdir", "-p", chunksDir], `Could not make ${chunksDir} in workspace "${workspace}"`);
              madeWork = true;
            }
            for (let chunk = 0; chunk < entry.chunks.length; chunk++) {
              const piece = `${chunksDir}/${index}-${chunk}`;
              await handle.copyIn(objectOf(entry.chunks[chunk] ?? ""), piece);
              // dd writes each chunk at its offset in the file; the first one may truncate an older file away.
              await required(
                handle,
                [
                  "dd", `if=${piece}`, `of=${target}`, "bs=1048576", `seek=${chunk * CHUNK_BLOCK}`,
                  ...(chunk === 0 ? [] : ["conv=notrunc"]),
                ],
                `Could not rebuild the file ${entry.path} of workspace "${workspace}"`,
              );
              // The copy is in the file now, so the chunk file goes at once: /tmp holds one chunk at most.
              await optional(handle, ["rm", "-f", piece]);
            }
          }
          const hash = await hashOne(handle, hasher, target);
          if (hash !== entry.hash) {
            throw new Error(`The restored file "${entry.path}" does not match its manifest: snapshot data missing`);
          }
          if (entry.exec) await required(handle, ["chmod", "u+x", target], `Could not mark ${entry.path} executable`);
        }
        for (const entry of manifest.entries) {
          if (entry.kind !== "link") continue;
          // The target is workspace data: -- keeps a target that starts with "-" a link, not an option.
          await required(
            handle,
            ["ln", "-s", "--", entry.target, `${path}/${entry.path}`],
            `Could not rebuild the link ${entry.path}`,
          );
        }
      } finally {
        if (madeWork) await optional(handle, ["rm", "-rf", work]);
      }
  };

  /** The app's own restore command: it runs in `path` after the store work, outside the lock a slow command would hold. */
  const onRestore = async (
    options_: RestoreSnapshotOptions & { config: ChunkSnapshotConfig; reference: ChunkSnapshotReference },
  ): Promise<void> => {
    const { workspace, config, handle } = options_;
    if (config.onRestore.length === 0) return;
    const restored = await handle.exec(config.onRestore, { cwd: config.path });
    if (restored.exitCode !== 0) {
      throw new Error(
        `onRestore of workspace "${workspace}" failed with exit code ${restored.exitCode}: ${restored.output.trim()}`,
      );
    }
  };

  return {
    create: (options_: CreateSnapshotOptions & { config: ChunkSnapshotConfig }) => lock(() => createLocked(options_)),
    async restore(
      options_: RestoreSnapshotOptions & { config: ChunkSnapshotConfig; reference: ChunkSnapshotReference },
    ): Promise<void> {
      // The store work is serialized; the app's own command is not, so a slow install holds no store lock.
      await lock(() => restoreLocked(options_));
      await onRestore(options_);
    },
    hasData,
    removeData,
    sweep,
  };
}

/** The manifest file of one checkpoint, hash-checked, or the "snapshot data missing" failure. */
async function loadManifest(
  manifests: string,
  executionId: number,
  workspace: string,
  key: string,
  expected: string,
): Promise<Manifest> {
  const file = join(manifests, String(executionId), workspace, `${key}.json`);
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    throw new Error(`The snapshot of workspace "${workspace}" has no manifest: snapshot data missing`);
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== expected) {
    throw new Error(`The manifest of workspace "${workspace}" does not match its reference: snapshot data missing`);
  }
  return parseManifest(bytes, workspace);
}

/** Parses a manifest file, refusing anything that is not the shape this store writes. */
function parseManifest(bytes: Buffer, workspace: string): Manifest {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error(`The manifest of workspace "${workspace}" is not JSON: snapshot data missing`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`The manifest of workspace "${workspace}" is not an object: snapshot data missing`);
  }
  const record = value as Record<string, unknown>; // a JSON document this store wrote
  if (record["version"] !== MANIFEST_VERSION || record["workspace"] !== workspace) {
    throw new Error(`The manifest of workspace "${workspace}" is another version or workspace: snapshot data missing`);
  }
  if (!Array.isArray(record["entries"])) {
    throw new Error(`The manifest of workspace "${workspace}" has no entries: snapshot data missing`);
  }
  const entries: Entry[] = [];
  for (const raw of record["entries"]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw broken(workspace);
    const entry = raw as Record<string, unknown>;
    const path = entry["path"];
    if (typeof path !== "string" || !isSafePath(path)) throw broken(workspace);
    if (entry["kind"] === "dir") {
      entries.push({ path, kind: "dir" });
      continue;
    }
    if (entry["kind"] === "link") {
      if (typeof entry["target"] !== "string") throw broken(workspace);
      entries.push({ path, kind: "link", target: entry["target"] });
      continue;
    }
    if (entry["kind"] !== "file") throw broken(workspace);
    const size = entry["size"];
    const hash = entry["hash"];
    const chunks = entry["chunks"];
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0) throw broken(workspace);
    if (typeof hash !== "string" || !isHash(hash)) throw broken(workspace);
    if (!Array.isArray(chunks) || !chunks.every((chunk) => typeof chunk === "string" && isHash(chunk))) {
      throw broken(workspace);
    }
    entries.push({ path, kind: "file", size, hash, exec: entry["exec"] === true, chunks: [...chunks] });
  }
  return { version: MANIFEST_VERSION, workspace, entries };
}

function broken(workspace: string): Error {
  return new Error(`The manifest of workspace "${workspace}" is not readable: snapshot data missing`);
}

function isHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

/** A manifest path is relative, normalized and stays inside the workspace; a backslash is a normal name character. */
function isSafePath(path: string): boolean {
  return (
    path !== "" &&
    !path.startsWith("/") &&
    !path.includes("\u0000") &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/** The checkpoint key names the manifest file, so it must be a plain file name. */
function checkKey(key: string): void {
  if (!SAFE_KEY.test(key) || key === "." || key === "..") {
    throw new Error(
      `Checkpoint key "${key}" cannot name a chunks manifest: a chunks key takes letters, digits, ".", "_" and "-"`,
    );
  }
}

/** Runs one command in the workspace; a command that cannot start at all names the command as the problem. */
async function command(handle: WorkspaceHandle, argv: readonly string[]): Promise<Result> {
  let result: WorkspaceCommandResult;
  try {
    result = await handle.exec(argv);
  } catch (error) {
    throw new Error(`The workspace could not run ${argv[0] ?? "a command"}: ${errorText(error)}`);
  }
  return { code: result.exitCode, output: result.output, truncated: result.truncated };
}

async function required(handle: WorkspaceHandle, argv: readonly string[], what: string): Promise<string> {
  const result = await command(handle, argv);
  if (result.code !== 0) throw new Error(`${what}: ${result.output.trim() || `exit code ${result.code}`}`);
  return result.output;
}

async function optional(handle: WorkspaceHandle, argv: readonly string[]): Promise<void> {
  await command(handle, argv).catch(() => undefined);
}

/** A find pattern for one path: glob characters of the path are escaped, so the pattern matches it literally. */
function literal(path: string): string {
  return path.replace(/[\\*?[]/g, "\\$&");
}

/** One work folder of this workspace under /tmp; its name carries the workspace so a cleanup never crosses to another. */
function workDir(kind: "chunks" | "restore", workspace: string): string {
  return `${WORK_ROOT}/pi-workflows-${kind}-${workspace}-${randomUUID()}`;
}

/**
 * Removes this workspace's work folders left by an aborted attempt. The workspace belongs to one execution and one
 * capture or restore runs at a time, so any folder found here is stale; only its own workspace's names are touched.
 */
async function clearStaleWork(handle: WorkspaceHandle, workspace: string): Promise<void> {
  try {
    // -H follows /tmp itself, which is a symbolic link on some hosts.
    const result = await command(handle, [
      "find", "-H", WORK_ROOT, "-mindepth", "1", "-maxdepth", "1",
      "(", "-name", `pi-workflows-chunks-${workspace}-*`, "-o", "-name", `pi-workflows-restore-${workspace}-*`, ")",
      "-print0",
    ]);
    if (result.code !== 0) return;
    const found = result.output.split("\u0000").filter((entry) => entry !== "");
    for (let start = 0; start < found.length; start += REMOVE_BATCH) {
      await command(handle, ["rm", "-rf", ...found.slice(start, start + REMOVE_BATCH)]);
    }
  } catch {
    // Housekeeping only: a listing that fails cannot be removed, and the real work below reports its own failure.
  }
}

/**
 * The paths find reports below one folder, split on the NUL separator so spaces and newlines survive. Excluded
 * subtrees are pruned inside find itself, so they are never listed and never walk into the output bound.
 */
async function findPaths(
  handle: WorkspaceHandle,
  path: string,
  tests: readonly string[],
  exclude: readonly string[],
): Promise<string[]> {
  const expression: string[] = [];
  for (const entry of exclude) {
    if (expression.length > 0) expression.push("-o");
    const below = entry.endsWith("/**");
    const base = `${literal(path)}/${literal(below ? entry.slice(0, -3) : entry)}`;
    expression.push("(", "-path", below ? `${base}/*` : base, "-prune", ")");
  }
  if (expression.length > 0) expression.push("-o");
  // -H follows a symbolic link named on the command line, so a workspace mounted through a link is walked.
  const result = await command(handle, ["find", "-H", path, "-mindepth", "1", ...expression, ...tests, "-print0"]);
  if (result.code !== 0) {
    throw new Error(`The workspace could not list ${path}: ${result.output.trim() || `exit code ${result.code}`}`);
  }
  if (result.truncated) {
    throw new Error(
      `The workspace below ${path} holds more paths than one command can list; narrow the checkpoint with "exclude"`,
    );
  }
  return result.output.split("\u0000").filter((entry) => entry !== "");
}

/** The size of one workspace file, in one command so a name with a newline cannot confuse it. */
async function sizeOf(handle: WorkspaceHandle, file: string): Promise<number> {
  const output = await required(handle, ["wc", "-c", file], `Could not measure ${file}`);
  const match = /^\s*(\d+)/.exec(output);
  if (match === null) throw new Error(`The workspace's wc printed no size for ${file}`);
  return Number(match[1]);
}

/** The hash and size of a file's stored chunks in order: exactly the bytes a restore writes back. */
async function derivedFile(objects: (hash: string) => string, chunks: readonly string[]): Promise<{ hash: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for (const chunk of chunks) {
    const bytes = await readFile(objects(chunk));
    hash.update(bytes);
    size += bytes.length;
  }
  return { hash: hash.digest("hex"), size };
}

/** One path relative to the configured folder. */
const relative = (path: string, absolute: string): string =>
  absolute.startsWith(`${path}/`) ? absolute.slice(path.length + 1) : absolute;

/** The folders the checkpoint keeps; excluded subtrees are pruned by find. */
async function listDirs(handle: WorkspaceHandle, path: string, exclude: readonly string[]): Promise<string[]> {
  const dirs = await findPaths(handle, path, ["-type", "d"], exclude);
  return dirs.map((dir) => relative(path, dir)).sort();
}

/** The symbolic links the checkpoint keeps, with their targets as readlink prints them less one newline. */
async function listLinks(
  handle: WorkspaceHandle,
  path: string,
  exclude: readonly string[],
): Promise<{ path: string; target: string }[]> {
  const links = (await findPaths(handle, path, ["-type", "l"], exclude)).map((link) => relative(path, link)).sort();
  const keptLinks: { path: string; target: string }[] = [];
  for (const link of links) {
    const output = await required(handle, ["readlink", `${path}/${link}`], `Could not read the link ${link}`);
    // readlink ends its line with one newline; a target may itself end with whitespace, so only that newline goes.
    keptLinks.push({ path: link, target: output.endsWith("\n") ? output.slice(0, -1) : output });
  }
  return keptLinks;
}

/** The regular files of one workspace with their sizes and executable bit; any other kind fails the capture. */
async function listFiles(handle: WorkspaceHandle, path: string, exclude: readonly string[]): Promise<FoundFile[]> {
  const other = await findPaths(handle, path, ["!", "-type", "d", "!", "-type", "f", "!", "-type", "l"], exclude);
  const refused = other.map((entry) => relative(path, entry)).sort()[0];
  if (refused !== undefined) {
    throw new Error(
      `Workspace path "${refused}" is neither a regular file, a directory nor a symbolic link; a chunks checkpoint keeps those three`,
    );
  }
  const files = (await findPaths(handle, path, ["-type", "f"], exclude))
    .map((file) => relative(path, file))
    .sort();
  const executable = new Set(
    (await findPaths(handle, path, ["-type", "f", "-perm", "-u+x"], exclude)).map((file) => relative(path, file)),
  );
  const found: FoundFile[] = [];
  for (const file of files) {
    found.push({ path: file, size: await sizeOf(handle, `${path}/${file}`), exec: executable.has(file) });
  }
  return found;
}

/** Empties the configured folder: its top-level entries are listed and removed, each removal taking its subtree. */
async function emptyPath(handle: WorkspaceHandle, path: string): Promise<void> {
  const result = await command(handle, ["find", "-H", path, "-mindepth", "1", "-maxdepth", "1", "-print0"]);
  if (result.code !== 0) throw new Error(`The workspace could not list ${path}: ${result.output.trim()}`);
  if (result.truncated) {
    throw new Error(
      `The workspace holds more entries in ${path} than one command can list; "exclude" in the snapshot settings ` +
        "keeps the tree smaller",
    );
  }
  const found = result.output.split("\u0000").filter((entry) => entry !== "");
  for (let start = 0; start < found.length; start += REMOVE_BATCH) {
    await required(handle, ["rm", "-rf", ...found.slice(start, start + REMOVE_BATCH)], `Could not empty ${path}`);
  }
}

/** The tool that hashes files in the workspace: sha256sum, shasum or openssl, whichever the workspace has. */
async function probeHasher(handle: WorkspaceHandle): Promise<Hasher> {
  const candidates: { probe: readonly string[]; hasher: Hasher }[] = [
    { probe: ["sha256sum", "--version"], hasher: { name: "sha256sum", argv: (file) => ["sha256sum", file] } },
    { probe: ["shasum", "--version"], hasher: { name: "shasum", argv: (file) => ["shasum", "-a", "256", file] } },
    { probe: ["openssl", "version"], hasher: { name: "openssl", argv: (file) => ["openssl", "dgst", "-sha256", "-r", file] } },
  ];
  for (const candidate of candidates) {
    if ((await command(handle, candidate.probe)).code === 0) return candidate.hasher;
  }
  throw new Error("A chunks checkpoint needs sha256sum, shasum or openssl in the workspace");
}

/**
 * The SHA-256 of one workspace file. One file per command and the first 64-hex sequence of the output, so a file name
 * (which may hold a backslash or a newline) never takes part in reading the hash.
 */
async function hashOne(handle: WorkspaceHandle, hasher: Hasher, file: string): Promise<string> {
  const output = await required(handle, hasher.argv(file), `Could not hash ${file}`);
  const match = /[0-9a-f]{64}/.exec(output);
  if (match === null) throw new Error(`The workspace's ${hasher.name} printed no SHA-256 for ${file}`);
  return match[0];
}
