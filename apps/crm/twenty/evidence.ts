// Moving evidence screenshots out of the agent's container and validating their names.
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceHandle } from "../../../src/index.ts";
import { EVIDENCE_DIR } from "../config.ts";

const NAME = /^[A-Za-z0-9._-]{1,120}$/;

/** A name that cannot leave its folder: the pattern allows dots, so `.` and `..` are refused by name. */
function evidenceName(name: string): boolean {
  return name !== "." && name !== ".." && NAME.test(name);
}

/** Copies the named files from the session's workspace into a fresh host folder. Missing files are skipped. */
export async function copyEvidence(workspace: WorkspaceHandle, names: readonly string[]): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "crm-evidence-"));
  for (const name of names) {
    if (!evidenceName(name)) continue;
    try {
      await workspace.copyOut(`${EVIDENCE_DIR}/${name}`, join(folder, name));
    } catch {
      // Missing evidence is not a failed research row.
    }
  }
  return folder;
}

export async function removeEvidence(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true });
}

/** Keeps only well-formed file names that really exist inside the evidence folder. */
export async function evidenceNames(folder: string, files: readonly string[]): Promise<string[]> {
  const realFolder = await realpath(folder).catch(() => undefined);
  if (realFolder === undefined) return [];
  const names: string[] = [];
  for (const name of files) {
    if (!evidenceName(name)) continue;
    try {
      const real = await realpath(join(folder, name));
      if (real !== join(realFolder, name) || !(await lstat(real)).isFile()) continue;
      names.push(name);
    } catch {
      // A missing file is not evidence.
    }
  }
  return names;
}
