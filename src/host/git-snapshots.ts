// The host side of directory snapshots: one bare repository per workspace, plus the git commands of capture and restore.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { errorText } from "../engine/bounds.ts";
import type { WorkspaceHandle } from "../engine/environments.ts";
import type {
  CreateSnapshotOptions,
  GitSnapshotConfig,
  GitSnapshotReference,
  GitSnapshotStore,
  RestoreSnapshotOptions,
} from "../engine/snapshots.ts";
import type { SnapshotLock } from "./snapshot-lock.ts";

/** The git store plus what retention needs: whether an execution has data, its removal, and the object sweep. */
export type GitSnapshotHost = GitSnapshotStore & {
  hasData(executionId: number, workspace: string): Promise<boolean>;
  removeData(executionId: number, workspace: string): Promise<void>;
  /** Deletes the execution's refs and everything unreachable, and the refs an interrupted export left. */
  sweep(workspace: string): Promise<void>;
};

const MAX_GIT_OUTPUT_BYTES = 256 * 1024;
const GIT_TIMEOUT_MS = 10 * 60 * 1000;
const EXPORT_REF = "refs/pi/export";
/** The host's environment without any GIT_* variable: an inherited GIT_DIR would name another repository. */
const HOST_ENV: Readonly<Record<string, string>> = fromProcessEnv();
/** Variables that could send a workspace command to another repository; no workspace git command inherits them. */
const UNSET_GIT = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_COMMON_DIR",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

/**
 * A fixed identity and date: the same tree, parent and key make the same commit, so a capture repeated after a crash
 * writes the same objects and the same reference (I3).
 */
const IDENTITY: Readonly<Record<string, string>> = {
  GIT_AUTHOR_NAME: "pi-workflows",
  GIT_AUTHOR_EMAIL: "pi-workflows@localhost",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "pi-workflows",
  GIT_COMMITTER_EMAIL: "pi-workflows@localhost",
  GIT_COMMITTER_DATE: "@0 +0000",
};

type GitResult = { code: number; output: string };

type RunOptions = { signal?: AbortSignal };

/** The git method's store: `<database>.snapshots/git/<workspace>.git` and its temporary bundles. */
export function gitSnapshots(options: { database: string; lock: SnapshotLock }): GitSnapshotHost {
  const root = `${options.database}.snapshots`;
  const storeOf = (workspace: string): string => join(root, "git", `${workspace}.git`);
  const lock = options.lock;

  const tempBundle = async (workspace: string): Promise<string> => {
    const dir = join(root, "tmp");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return join(dir, `${workspace}-${randomUUID()}.bundle`);
  };

  /** Initializes the workspace's bare repository when it is missing and fetches one bundle into it. */
  const fetchIntoStore = async (workspace: string, bundle: string, signal: AbortSignal): Promise<void> => {
      const store = storeOf(workspace);
      await mkdir(store, { recursive: true, mode: 0o700 });
      // The store has one writer (I14), so a lock file here is from a killed command of an earlier attempt.
      await clearStoreLocks(store);
      const created = await hostGit(["init", "--bare", "-q", store], { signal });
      if (created.code !== 0) throw new Error(`The snapshot store of "${workspace}" could not be created: ${detail(created)}`);
      const fetched = await hostGit([
        "--git-dir", store, "fetch", "-q", "--no-tags", bundle,
        "+refs/pi/checkpoints/*:refs/pi/checkpoints/*",
        "+refs/pi/indexes/*:refs/pi/indexes/*",
      ], { signal });
      if (fetched.code !== 0) {
        throw new Error(`The snapshot of workspace "${workspace}" could not be stored: ${detail(fetched)}`);
      }
  };

  /** Writes a bundle of the checkpoint's commit and index commit out of the store, as temporary refs serve them. */
  const exportFromStore = async (
    workspace: string,
    reference: GitSnapshotReference,
    target: string,
    signal: AbortSignal,
  ): Promise<void> => {
      const store = storeOf(workspace);
      const refs = [`${EXPORT_REF}/${reference.commit}`, `${EXPORT_REF}/${reference.indexCommit}`];
      const commits = [reference.commit, reference.indexCommit];
      await clearStoreLocks(store);
      for (let index = 0; index < refs.length; index++) {
        const created = await hostGit(
          ["--git-dir", store, "update-ref", refs[index] ?? "", commits[index] ?? ""],
          { signal },
        );
        if (created.code !== 0) {
          throw new Error(
            `The snapshot of workspace "${workspace}" has no stored commit ${String(commits[index])}: ` +
              `snapshot data missing (${detail(created)})`,
          );
        }
      }
      try {
        const bundled = await hostGit(["--git-dir", store, "bundle", "create", target, ...refs], { signal });
        if (bundled.code !== 0) {
          throw new Error(`The snapshot of workspace "${workspace}" could not be bundled: ${detail(bundled)}`);
        }
      } finally {
        for (const ref of refs) await hostGit(["--git-dir", store, "update-ref", "-d", ref], { signal });
      }
  };

  /** Whether the workspace's store holds a checkpoint ref of this execution. */
  const hasData = async (executionId: number, workspace: string): Promise<boolean> => {
    const store = storeOf(workspace);
    if ((await stat(store).catch(() => undefined)) === undefined) return false;
    const listed = await hostGit([
      "--git-dir", store, "for-each-ref", "--count=1", "--format=%(refname)", `refs/pi/checkpoints/${executionId}`,
    ]);
    return listed.code === 0 && listed.output !== "";
  };

  /** Deletes every ref of one execution (checkpoints, index commits, a leftover export) and then the objects. */
  const removeData = async (executionId: number, workspace: string): Promise<void> => {
    const store = storeOf(workspace);
    if ((await stat(store).catch(() => undefined)) === undefined) return;
    const prefixes = [`refs/pi/checkpoints/${executionId}`, `refs/pi/indexes/${executionId}`, EXPORT_REF];
    for (const prefix of prefixes) {
      const listed = await hostGit(["--git-dir", store, "for-each-ref", "--format=%(refname)", prefix]);
      if (listed.code !== 0) {
        throw new Error(`The refs of workspace "${workspace}" could not be listed: ${detail(listed)}`);
      }
      for (const ref of listed.output.split("\n").filter((name) => name !== "")) {
        const deleted = await hostGit(["--git-dir", store, "update-ref", "-d", ref]);
        if (deleted.code !== 0) {
          throw new Error(`The ref ${ref} of workspace "${workspace}" could not be deleted: ${detail(deleted)}`);
        }
      }
    }
    await sweep(workspace);
  };

  /** Collects every object no kept ref reaches, plus the refs an interrupted export may have left. */
  const sweep = async (workspace: string): Promise<void> => {
    const store = storeOf(workspace);
    if ((await stat(store).catch(() => undefined)) === undefined) return;
    const exports = await hostGit(["--git-dir", store, "for-each-ref", "--format=%(refname)", EXPORT_REF]);
    for (const ref of exports.output.split("\n").filter((name) => name !== "")) {
      await hostGit(["--git-dir", store, "update-ref", "-d", ref]);
    }
    const collected = await hostGit(["--git-dir", store, "gc", "--prune=now", "--quiet"]);
    if (collected.code !== 0) {
      throw new Error(`The snapshot store of "${workspace}" could not be collected: ${detail(collected)}`);
    }
  };

  const createLocked = async (options_: CreateSnapshotOptions & { config: GitSnapshotConfig }): Promise<GitSnapshotReference> => {
      const { workspace, config, executionId, key, previous, handle, signal } = options_;
      const path = config.path;
      // The key becomes a ref name, so git's own rule checks it before any file of the workspace is touched.
      await checkKey(handle, executionId, key);
      await probeRepository(handle, path, workspace);
      // A killed capture of an earlier attempt can leave a lock in the repository; only this run writes it.
      await clearWorkspaceLocks(handle, path);
      const head = await optional(gitIn(handle, path, ["rev-parse", "--verify", "--quiet", "HEAD"]));
      const branch = await optional(gitIn(handle, path, ["symbolic-ref", "-q", "--short", "HEAD"]));
      const origin = await optional(gitIn(handle, path, ["remote", "get-url", "origin"]));
      const index = await requiredIn(handle, path, ["write-tree"]);
      // One name per key: a capture repeated after a crash writes the same two files instead of new ones.
      const token = createHash("sha256").update(key, "utf8").digest("hex").slice(0, 16);
      const indexFile = `${path}/.git/pi-index-${token}`;
      const bundleFile = `${path}/.git/pi-bundle-${token}.bundle`;
      let tree: string;
      try {
        const base = head === null ? ["--empty"] : [head];
        await requiredIn(handle, path, ["read-tree", ...base], { GIT_INDEX_FILE: indexFile });
        await requiredIn(handle, path, ["add", "-A"], { GIT_INDEX_FILE: indexFile });
        if (config.forceInclude.length > 0) {
          await requiredIn(
            handle,
            path,
            ["add", "-f", "--ignore-missing", "--", ...config.forceInclude],
            { GIT_INDEX_FILE: indexFile },
          );
        }
        tree = await requiredIn(handle, path, ["write-tree"], { GIT_INDEX_FILE: indexFile });
      } finally {
        await removeIn(handle, indexFile);
      }
      const message = `pi checkpoint ${key}`;
      const commit = await requiredIn(
        handle,
        path,
        ["commit-tree", tree, ...(head === null ? [] : ["-p", head]), "-m", message],
        IDENTITY,
      );
      const indexCommit = await requiredIn(handle, path, ["commit-tree", index, "-m", `pi index ${key}`], IDENTITY);
      await requiredIn(
        handle, path, ["update-ref", `refs/pi/checkpoints/${executionId}/${key}`, commit],
      );
      await requiredIn(handle, path, ["update-ref", `refs/pi/indexes/${executionId}/${key}`, indexCommit]);
      try {
        // The base must be this execution's own earlier checkpoint and be in both the workspace and the store;
        // otherwise a branch's first bundle would depend on a prerequisite the store may not have.
        const inWorkspace = previous !== undefined && await hasCommit(handle, path, previous);
        const inStore = inWorkspace && previous !== undefined && await hasStoreCommit(storeOf(workspace), previous);
        const base = inStore ? previous : undefined;
        await requiredIn(
          handle,
          path,
          [
            "bundle", "create", bundleFile,
            `refs/pi/checkpoints/${executionId}/${key}`,
            `refs/pi/indexes/${executionId}/${key}`,
            ...(base === undefined ? [] : [`^${base}`]),
          ],
        );
        const hostBundle = await tempBundle(workspace);
        try {
          await handle.copyOut(bundleFile, hostBundle);
          const bytes = (await stat(hostBundle)).size;
          if (bytes > config.maxBytes) {
            throw new Error(
              `The checkpoint of workspace "${workspace}" is ${bytes} bytes, above its maxBytes of ${config.maxBytes}`,
            );
          }
          await fetchIntoStore(workspace, hostBundle, signal);
          return {
            method: "git",
            workspace,
            commit,
            tree,
            indexCommit,
            index,
            head,
            branch,
            origin: stripCredentials(origin),
            bytes,
          };
        } finally {
          await rm(hostBundle, { force: true });
        }
      } finally {
        await removeIn(handle, bundleFile);
      }
  };

  const restoreLocked = async (
    options_: RestoreSnapshotOptions & { config: GitSnapshotConfig; reference: GitSnapshotReference },
  ): Promise<void> => {
      const { workspace, config, reference, sourceRun, key, handle, signal } = options_;
      if (reference.workspace !== workspace) {
        throw new Error(`The snapshot of "${reference.workspace}" cannot restore workspace "${workspace}"`);
      }
      const path = config.path;
      const hostBundle = await tempBundle(workspace);
      // A repeat empties the path and cleans this file away, so one name serves every attempt.
      const envBundle = `${path}/pi-restore.bundle`;
      try {
        await exportFromStore(workspace, reference, hostBundle, signal);
        await requiredCommand(handle, ["mkdir", "-p", path], `Could not create ${path}`);
        // A killed restore of an earlier attempt can leave a lock in the workspace's repository; the run repeats it.
        await clearWorkspaceLocks(handle, path);
        // Emptying the path: a fresh repository and an empty index leave every file untracked, and clean removes it.
        await probeOrInit(handle, path, workspace);
        await requiredIn(handle, path, ["read-tree", "--empty"]);
        await requiredIn(handle, path, ["clean", "-xdff"]);
        await handle.copyIn(hostBundle, envBundle);
        // A bundle of hidden refs cannot be cloned (git sees an empty repository), so the repository is made in place
        // and the bundle fetched into it: the same objects, refs and files the clone would leave.
        await requiredIn(handle, path, ["fetch", "-q", envBundle, "+refs/*:refs/*"]);
        await removeIn(handle, envBundle);
        await requiredIn(handle, path, ["update-ref", `refs/pi/checkpoints/${sourceRun}/${key}`, reference.commit]);
        await requiredIn(handle, path, ["update-ref", `refs/pi/indexes/${sourceRun}/${key}`, reference.indexCommit]);
        await optionalIn(handle, path, ["update-ref", "-d", `${EXPORT_REF}/${reference.commit}`]);
        await optionalIn(handle, path, ["update-ref", "-d", `${EXPORT_REF}/${reference.indexCommit}`]);
        // HEAD and its branch, set without a checkout: a checkout would write the HEAD commit's files into the work
        // tree, and the read-tree below cannot remove the ones the checkpoint deleted.
        if (reference.head === null) {
          await requiredIn(handle, path, ["symbolic-ref", "HEAD", `refs/heads/${reference.branch ?? "main"}`]);
        } else if (reference.branch !== null) {
          await requiredIn(handle, path, ["update-ref", `refs/heads/${reference.branch}`, reference.head]);
          await requiredIn(handle, path, ["symbolic-ref", "HEAD", `refs/heads/${reference.branch}`]);
        } else {
          await requiredIn(handle, path, ["update-ref", "--no-deref", "HEAD", reference.head]);
        }
        await requiredIn(handle, path, ["read-tree", reference.tree]);
        await requiredIn(handle, path, ["checkout-index", "-a", "-f"]);
        await requiredIn(handle, path, ["read-tree", reference.index]);
        // origin as recorded, in a form a repeated restore accepts: remove whatever a crash left, then add it back.
        await optionalIn(handle, path, ["remote", "remove", "origin"]);
        if (reference.origin !== null) {
          // The URL comes from the workspace, so -- ends the options before it.
          await requiredIn(handle, path, ["remote", "add", "--", "origin", reference.origin]);
        }
    } finally {
      await rm(hostBundle, { force: true });
    }
  };

  /** The app's own restore command: it runs in `path` after the store work, outside the lock a slow command would hold. */
  const onRestore = async (
    options_: RestoreSnapshotOptions & { config: GitSnapshotConfig; reference: GitSnapshotReference },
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
    create: (options_: CreateSnapshotOptions & { config: GitSnapshotConfig }) => lock(() => createLocked(options_)),
    async restore(
      options_: RestoreSnapshotOptions & { config: GitSnapshotConfig; reference: GitSnapshotReference },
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

/** `env -u GIT_DIR …`: a workspace command runs without the variables that name another repository. */
const ENV_UNSET: readonly string[] = UNSET_GIT.flatMap((name) => ["-u", name]);

/**
 * One git command pinned to the workspace's own repository: an explicit git directory and work tree, the ceilings of
 * that work tree, and no inherited GIT_* variable, so no surrounding repository can be reached.
 */
function workspaceGit(path: string, argv: readonly string[], extraEnv?: Readonly<Record<string, string>>): string[] {
  return [
    "env",
    ...ENV_UNSET,
    // This command's own values come after the removals, so an inherited variable of the same name cannot win.
    ...Object.entries(extraEnv ?? {}).map(([name, value]) => `${name}=${value}`),
    `GIT_CEILING_DIRECTORIES=${posix.dirname(path)}`,
    "git",
    "-C", path,
    "--git-dir", `${path}/.git`,
    "--work-tree", path,
    ...argv,
  ];
}

/** Runs one git command in the workspace; a command that cannot start at all names git as the problem. */
async function gitIn(
  handle: WorkspaceHandle,
  path: string,
  argv: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
): Promise<GitResult> {
  let result;
  try {
    result = await handle.exec(workspaceGit(path, argv, extraEnv));
  } catch (error) {
    throw new Error(`The workspace could not run git: ${errorText(error)}`);
  }
  return { code: result.exitCode, output: result.output.trim() };
}

/** The checkpoint key must be a ref name git can store: checked before any file of the workspace is touched. */
async function checkKey(handle: WorkspaceHandle, executionId: number, key: string): Promise<void> {
  const ref = `refs/pi/checkpoints/${executionId}/${key}`;
  let result;
  try {
    result = await handle.exec(["env", ...ENV_UNSET, "git", "check-ref-format", ref]);
  } catch (error) {
    throw new Error(`Checkpoint key "${key}" could not be checked: ${errorText(error)}`);
  }
  if (result.exitCode !== 0) {
    throw new Error(
      `Checkpoint key "${key}" is not a git ref name: a key may not hold "..", "~", "^", ":", "?", "*", "[", a ` +
        `backslash, a space or a control character, end with ".lock" or start a segment with "."`,
    );
  }
}

/** The checkpoint needs a git repository at the configured path; this is the refusal that says so. */
async function probeRepository(handle: WorkspaceHandle, path: string, workspace: string): Promise<void> {
  // The command pins --git-dir to <path>/.git, so this succeeds only for the path's own repository and never walks up.
  const probe = await gitIn(handle, path, ["rev-parse", "--git-dir"]);
  if (probe.code !== 0) {
    throw new Error(
      `Workspace "${workspace}" has no git repository at ${path}: the git method needs the root of the workspace's ` +
        `own repository, a directory holding .git${probe.output === "" ? "" : ` (${probe.output})`}`,
    );
  }
}

async function probeOrInit(handle: WorkspaceHandle, path: string, workspace: string): Promise<void> {
  // The path must be a repository root of its own: a path inside another repository would be emptied together with
  // that repository's work tree, so a repository is made in place instead.
  const prefix = await gitIn(handle, path, ["rev-parse", "--show-prefix"]);
  if (prefix.code === 0 && prefix.output === "") return;
  let created;
  try {
    // The directory is named explicitly and no GIT_* variable is inherited, so init cannot reach another repository.
    created = await handle.exec(["env", ...ENV_UNSET, "git", "init", "-q", path]);
  } catch (error) {
    throw new Error(`Workspace "${workspace}" could not get a git repository at ${path}: ${errorText(error)}`);
  }
  if (created.exitCode !== 0) {
    throw new Error(`Workspace "${workspace}" could not get a git repository at ${path}: ${created.output.trim()}`);
  }
}

/** The stdout of a git command that must succeed, or the failure with the command named. */
async function requiredIn(
  handle: WorkspaceHandle,
  path: string,
  argv: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
): Promise<string> {
  const result = await gitIn(handle, path, argv, extraEnv);
  if (result.code !== 0) throw new Error(`git ${argv[0] ?? ""} failed in ${path}: ${result.output || `exit code ${result.code}`}`);
  return result.output;
}

async function optionalIn(handle: WorkspaceHandle, path: string, argv: readonly string[]): Promise<void> {
  await gitIn(handle, path, argv);
}

async function requiredCommand(handle: WorkspaceHandle, argv: readonly string[], what: string): Promise<void> {
  let result;
  try {
    result = await handle.exec(argv);
  } catch (error) {
    throw new Error(`${what}: ${errorText(error)}`);
  }
  if (result.exitCode !== 0) throw new Error(`${what}: ${result.output.trim() || `exit code ${result.exitCode}`}`);
}

async function removeIn(handle: WorkspaceHandle, path: string): Promise<void> {
  await handle.exec(["rm", "-f", path]).catch(() => undefined);
}

/** Whether the workspace's store holds one commit. */
async function hasStoreCommit(store: string, commit: string): Promise<boolean> {
  if ((await stat(store).catch(() => undefined)) === undefined) return false;
  const result = await hostGit(["--git-dir", store, "cat-file", "-e", `${commit}^{commit}`]);
  return result.code === 0;
}

async function hasCommit(handle: WorkspaceHandle, path: string, commit: string): Promise<boolean> {
  const result = await gitIn(handle, path, ["cat-file", "-e", `${commit}^{commit}`]);
  return result.code === 0;
}

/** The stdout of a git command, or null when it exits non-zero (a missing HEAD, branch or origin). */
async function optional(result: Promise<GitResult>): Promise<string | null> {
  const settled = await result;
  return settled.code === 0 && settled.output !== "" ? settled.output : null;
}

/** One git command on the host: argv only, bounded output, a timeout, and the caller's abort. */
function hostGit(argv: readonly string[], options?: RunOptions): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...argv], { env: { ...HOST_ENV }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "";
    let settled = false;
    const append = (chunk: Buffer): void => {
      const room = MAX_GIT_OUTPUT_BYTES - Buffer.byteLength(output, "utf8");
      if (room <= 0) return;
      output += chunk.subarray(0, room).toString("utf8");
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`git ${argv[0] ?? ""} did not finish within ${GIT_TIMEOUT_MS} ms`));
    }, GIT_TIMEOUT_MS);
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(new Error("The git command was aborted"));
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
      reject(
        error.code === "ENOENT"
          ? new Error("git is not installed on this host or not on PATH")
          : new Error(`Could not run git: ${error.message}`),
      );
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
      resolve({ code: code ?? -1, output: output.trim() });
    });
  });
}

function detail(result: GitResult): string {
  return result.output === "" ? `exit code ${result.code}` : result.output;
}

/** The host's environment with every GIT_* variable removed, so a store command cannot name another repository. */
function fromProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || name.startsWith("GIT_")) continue;
    env[name] = value;
  }
  return env;
}

/** Removes the lock files a killed command of an earlier attempt left in the store; this host is its only writer. */
async function clearStoreLocks(store: string): Promise<void> {
  for (const name of ["FETCH_HEAD.lock", "config.lock", "packed-refs.lock", "HEAD.lock"]) {
    await rm(join(store, name), { force: true });
  }
  await removeLockFiles(join(store, "refs"));
}

/** Removes `*.lock` below one directory of git's own storage, never naming it from a caller's key. */
async function removeLockFiles(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await removeLockFiles(full);
      continue;
    }
    if (entry.name.endsWith(".lock")) await rm(full, { force: true });
  }
}

/** Removes the lock files a killed command left in the workspace's repository, by the paths git itself stores. */
async function clearWorkspaceLocks(handle: WorkspaceHandle, path: string): Promise<void> {
  const found = await handle.exec(["find", `${path}/.git`, "-name", "*.lock", "-print"]).catch(() => undefined);
  if (found === undefined || found.exitCode !== 0) return;
  const files = found.output.split("\n").filter((line) => line !== "");
  if (files.length === 0) return;
  await handle.exec(["rm", "-f", ...files]).catch(() => undefined);
}

/**
 * The origin with nothing that can carry a credential: a real URL keeps only protocol, host, port and path, an scp-like
 * `[user@]host:path` only host and path, and anything else becomes null rather than being stored as it came (I17).
 */
function stripCredentials(url: string | null): string | null {
  if (url === null) return null;
  if (url.includes("://")) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      // A URL the platform rejects is not understood well enough to strip, so nothing of it is kept.
      return null;
    }
    // An opaque URL (`x:secret@host:/a://b`) parses with no host; it is not trusted and nothing of it is kept.
    if (parsed.host === "") return null;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  }
  // No scheme: only a clean scp-like `[user@]host:path` is understood, and its user part is dropped.
  const at = url.lastIndexOf("@");
  const rest = at === -1 ? url : url.slice(at + 1);
  const colon = rest.indexOf(":");
  if (colon > 0 && !rest.slice(0, colon).includes("/")) return rest;
  return null;
}
