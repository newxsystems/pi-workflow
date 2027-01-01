// Files that an agent's answer names: whether they can be sent, and the copies on the host that a connection sends.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { WorkspaceHandle } from "./environments.ts";
import type { OutgoingFile } from "./sent-messages.ts";

const MAX_FILES = 20;
/** What a bot may upload to Telegram. */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Why the files in this field of an answer cannot be sent, or undefined when they can. */
export async function answerFilesProblem(
  answer: JsonValue,
  field: string,
  env: ExecutionEnv | undefined,
  context: Context,
): Promise<string | undefined> {
  const paths = typeof answer === "object" && answer !== null && !Array.isArray(answer) ? answer[field] : undefined;
  if (paths === undefined || paths === null) return undefined;
  if (!Array.isArray(paths)) return `${field} must be a list of paths`;
  if (paths.length === 0) return undefined;
  if (paths.length > MAX_FILES) return `${field} names ${paths.length} files; at most ${MAX_FILES} can be sent`;
  if (env === undefined) return `${field} names files, but this step has no workspace`;
  const root = await env.canonicalPath(env.cwd, context);
  if (!root.ok) return `the workspace cannot be read: ${root.error.message}`;
  const problems: string[] = [];
  for (const path of paths) {
    const problem = typeof path === "string" ? await fileProblem(path, root.value, env, context, MAX_FILE_BYTES) : "is not a path";
    if (problem !== undefined) problems.push(`${JSON.stringify(path)} ${problem}`);
  }
  return problems.length === 0 ? undefined : `${field}: ${problems.join("; ")}`;
}

/** Why a path of an answer cannot be used: it has to be a file inside the workspace, and not too large. */
export async function fileProblem(
  path: string,
  root: string,
  env: ExecutionEnv,
  context: Context,
  maxBytes: number,
): Promise<string | undefined> {
  const info = await env.fileInfo(path, context);
  if (!info.ok) return `cannot be read: ${info.error.message}`;
  if (info.value.kind !== "file") return `is a ${info.value.kind}, not a file`;
  if (info.value.size === 0) return "is empty";
  if (info.value.size > maxBytes) return `has ${info.value.size} bytes; at most ${maxBytes} can be sent`;
  const real = await env.canonicalPath(path, context);
  if (!real.ok) return `cannot be read: ${real.error.message}`;
  return real.value.startsWith(root.endsWith("/") ? root : `${root}/`) ? undefined : `is not inside ${root}`;
}

/** Copies the files to the host for as long as `use` takes. Each has a folder of its own, so equal names stay apart. */
export async function withCopies<T>(
  workspace: WorkspaceHandle,
  paths: readonly string[],
  use: (files: readonly OutgoingFile[]) => Promise<T>,
): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "pi-workflows-files-"));
  try {
    const files: OutgoingFile[] = [];
    for (const [index, path] of paths.entries()) {
      const name = basename(path);
      await mkdir(join(folder, String(index)));
      const copy = join(folder, String(index), name);
      await workspace.copyOut(path, copy);
      files.push({ name, path: copy });
    }
    return await use(files);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
