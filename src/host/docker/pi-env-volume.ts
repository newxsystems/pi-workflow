// The pi-env program in a named Docker volume, one per binary content, so the daemon needs no host folder.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runDocker } from "./docker-cli.ts";

const LABEL_PREFIX = "pi-workflows";
export const PI_ENV_VOLUME_PREFIX = `${LABEL_PREFIX}-pi-env-`;
export const PI_ENV_HASH_LABEL = `${LABEL_PREFIX}.pi-env-hash`;
const MANAGED = `${LABEL_PREFIX}.managed`;
const DATABASE = `${LABEL_PREFIX}.database`;
const MANAGED_VALUE = "1";
/** The program inside the volume; the exec commands name this path, unchanged. */
const PROGRAM = "/opt/pi-env/pi-env";
const MOUNT = "/opt/pi-env";
/** Written last, so a crash leaves an incomplete volume that the next use refills. */
const MARKER = `${MOUNT}/.complete`;

/** The SHA-256 of one pi-env binary; it names and versions the volume and the container's config hash. */
export function piEnvDigest(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Reads and hashes one pi-env binary; the caller caches it per path. */
export async function piEnvDigestOf(binary: string): Promise<string> {
  return piEnvDigest(await readFile(binary));
}

/** One volume per program content: the same binary always lands in the same volume. */
export function piEnvVolumeName(hash: string): string {
  return `${PI_ENV_VOLUME_PREFIX}${hash.slice(0, 16)}`;
}

export type PiEnvVolume = {
  /** The host path of the binary, read by the docker CLI itself and streamed to the daemon. */
  binary: string;
  /** The full SHA-256 of that binary. */
  hash: string;
  /** The workspace's own image, present already: never pulled, and filled without network. */
  image: string;
  databaseId: string;
};

type VolumeInfo = { name: string; labels: Record<string, string> };

/** Inspects one volume, or nothing when it does not exist. */
export async function inspectPiEnvVolume(name: string): Promise<VolumeInfo | undefined> {
  const result = await runDocker(["volume", "inspect", name]);
  if (result.code !== 0) {
    if (/no such|not found/i.test(result.stderr)) return undefined;
    throw new Error(`Could not inspect volume ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
  }
  const parsed = JSON.parse(result.stdout) as unknown; // docker inspect emits JSON
  const first = Array.isArray(parsed) ? parsed[0] : undefined;
  if (typeof first !== "object" || first === null) return undefined;
  const labels = (first as { Labels?: unknown }).Labels;
  const record: Record<string, string> = {};
  if (typeof labels === "object" && labels !== null) {
    for (const [key, value] of Object.entries(labels)) if (typeof value === "string") record[key] = value;
  }
  return { name, labels: record };
}

/**
 * Ensures the volume for one binary exists and is complete, then returns its name. The caller serializes this (two
 * fills of one volume would copy the same bytes); another process racing is tolerated by the idempotent steps.
 */
export async function ensurePiEnvVolume(volume: PiEnvVolume): Promise<string> {
  const name = piEnvVolumeName(volume.hash);
  const existing = await inspectPiEnvVolume(name);
  if (existing !== undefined) {
    if (existing.labels[MANAGED] !== MANAGED_VALUE) {
      throw new Error(`volume ${name} exists and is not managed by pi-workflows`);
    }
    if (existing.labels[PI_ENV_HASH_LABEL] === volume.hash && (await isComplete(volume, name))) return name;
  } else {
    const result = await runDocker([
      "volume", "create",
      "--label", `${MANAGED}=${MANAGED_VALUE}`,
      "--label", `${DATABASE}=${volume.databaseId}`,
      "--label", `${PI_ENV_HASH_LABEL}=${volume.hash}`,
      name,
    ]);
    if (result.code !== 0) {
      // Another process may have created it between the inspect and the create.
      const raced = await inspectPiEnvVolume(name);
      if (raced === undefined) {
        throw new Error(`Could not create volume ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
      }
      if (raced.labels[MANAGED] !== MANAGED_VALUE) {
        throw new Error(`volume ${name} exists and is not managed by pi-workflows`);
      }
      if (raced.labels[PI_ENV_HASH_LABEL] === volume.hash && (await isComplete(volume, name))) return name;
    }
  }
  await fill(volume, name);
  return name;
}

/** Copies the binary in through a created (never started) helper, then marks the volume complete. */
async function fill(volume: PiEnvVolume, name: string): Promise<void> {
  const helper = `${name}-fill-${String(process.pid)}`;
  // A helper a crash left behind blocks the name; it holds nothing but this volume.
  await runDocker(["rm", "-f", helper]);
  const created = await runDocker([
    "create",
    "--name", helper,
    "--label", `${MANAGED}=${MANAGED_VALUE}`,
    "--label", `${DATABASE}=${volume.databaseId}`,
    "--pull", "never",
    "--network", "none",
    "-v", `${name}:${MOUNT}`,
    "--entrypoint", "/bin/sh",
    volume.image,
  ]);
  if (created.code !== 0) {
    throw new Error(`Could not create the pi-env helper for ${name}: ${created.stderr.trim() || `exit code ${created.code}`}`);
  }
  try {
    // The CLI reads the host file and streams it; the daemon never resolves the path.
    const copied = await runDocker(["cp", volume.binary, `${helper}:${PROGRAM}`]);
    if (copied.code !== 0) {
      throw new Error(`Could not copy pi-env into ${name}: ${copied.stderr.trim() || `exit code ${copied.code}`}`);
    }
  } finally {
    await runDocker(["rm", "-f", helper]);
  }
  // docker cp keeps the host mode and root ownership; the container user needs to execute it, and only then does the
  // marker make the volume complete.
  const marked = await runDocker([
    "run", "--rm", "--pull", "never", "--network", "none", "--user", "0:0",
    "--label", `${MANAGED}=${MANAGED_VALUE}`,
    "--label", `${DATABASE}=${volume.databaseId}`,
    "-v", `${name}:${MOUNT}`,
    "--entrypoint", "/bin/sh",
    volume.image,
    "-c", `chmod 0755 ${MOUNT} ${PROGRAM} && test -x ${PROGRAM} && : > ${MARKER}`,
  ]);
  if (marked.code !== 0) {
    throw new Error(`Could not finish the pi-env volume ${name}: ${marked.stderr.trim() || `exit code ${marked.code}`}`);
  }
}

/** Runs a container that reads the marker and the program's mode; one start per volume per process. */
async function isComplete(volume: PiEnvVolume, name: string): Promise<boolean> {
  const result = await runDocker([
    "run", "--rm", "--pull", "never", "--network", "none",
    "-v", `${name}:${MOUNT}:ro`,
    "--entrypoint", "/bin/sh",
    volume.image,
    "-c", `test -x ${PROGRAM} && test -f ${MARKER}`,
  ]);
  return result.code === 0;
}
