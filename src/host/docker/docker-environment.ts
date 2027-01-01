// The docker environment kind: one container per execution and workspace, each in its own kept volume; the pi-env
// program travels in a named volume per binary, so the daemon needs no folder shared with this host.
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Connection } from "@earendil-works/pi-env";
import { Connection as PiEnvConnection } from "@earendil-works/pi-env";
import { RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { canonicalJson } from "../../engine/canonical-json.ts";
import type {
  EnvironmentDefinition,
  EnvironmentReference,
  EnvironmentScope,
  EnvironmentView,
  WorkspaceInfo,
  WorkspaceRemoval,
} from "../../engine/environments.ts";
import { dockerAvailable, dockerText, imagePresent, runDocker } from "./docker-cli.ts";
import {
  PI_ENV_HASH_LABEL,
  PI_ENV_VOLUME_PREFIX,
  ensurePiEnvVolume,
  inspectPiEnvVolume,
  piEnvDigestOf,
  piEnvVolumeName,
} from "./pi-env-volume.ts";

const LABEL_PREFIX = "pi-workflows";
const MANAGED = `${LABEL_PREFIX}.managed`;
const DATABASE = `${LABEL_PREFIX}.database`;
const EXECUTION = `${LABEL_PREFIX}.execution`;
const WORKSPACE = `${LABEL_PREFIX}.workspace`;
const IMAGE = `${LABEL_PREFIX}.image`;
const CONFIG = `${LABEL_PREFIX}.config`;
const MANAGED_VALUE = "1";
const PULL = `${LABEL_PREFIX}.pull`;
const PULL_PID = `${LABEL_PREFIX}.pull-pid`;
const PULL_DB_PREFIX = "mcp-pull-";
const PULL_STALE_MS = 10 * 60 * 1000;
const PI_ENV_PATH = "/opt/pi-env/pi-env";
const PI_ENV_MOUNT = "/opt/pi-env";
const WORKSPACE_PATH = "/workspace";
const KEEP_MS_PER_DAY = 24 * 60 * 60 * 1000;

export type DockerEnvironmentOptions = {
  /** Images a workflow may name; they are never pulled while a run works. */
  images: readonly string[];
  /** `internet` by default; `none` gives the container no network at all. */
  network?: "internet" | "none";
  memoryMb?: number;
  cpus?: number;
  pids?: number;
  /** A numeric `uid[:gid]`; the workspace volume is chowned to it before the first use. */
  user?: string;
  maxContainers?: number;
  keepDays?: number;
};

type ResolvedOptions = {
  images: readonly string[];
  network: "internet" | "none";
  memoryMb: number;
  cpus: number;
  pids: number;
  user: string;
  uid: string;
  gid: string;
  maxContainers: number;
  keepDays: number;
};

type ContainerInfo = {
  name: string;
  running: boolean;
  status: string;
  labels: Record<string, string>;
  created: number;
};

type VolumeInfo = {
  name: string;
  labels: Record<string, string>;
  created: number;
};

type Wanted = {
  name: string;
  image: string;
  workspace: string;
  executionId: number;
  volume: string;
  network: string | undefined;
  hash: string;
  binary: string;
  piEnvHash: string;
  piEnvVolume: string;
};

/** `dockerEnvironment({ images: ["node:24"] })`: the Docker kind of a session's shell and file tools. */
export function dockerEnvironment(options: DockerEnvironmentOptions): EnvironmentDefinition {
  const resolved = resolveOptions(options);
  const connections = new Map<string, Connection>();
  const connectionExecutions = new Map<string, number>();
  const ensuring = new Map<string, Promise<void>>();
  const workspaceImages = new Map<string, string>();
  const piEnvHashes = new Map<string, Promise<string>>();
  let view: EnvironmentView | undefined;
  let databaseId = "";
  let closed = false;
  let createTail: Promise<void> = Promise.resolve();

  const report = (error: unknown): void => {
    view?.report(error instanceof Error ? error : new Error(String(error)));
  };

  const withCreateLock = <T>(work: () => Promise<T>): Promise<T> => {
    const next = createTail.then(work, work);
    createTail = next.then(() => undefined, () => undefined);
    return next;
  };

  const ensureKey = (scope: EnvironmentScope, workspace: string): string =>
    `${scope.databaseId}:${scope.executionId}:${workspace}`;

  /** Everything one reference decides, including the image architecture's pi-env program and the config hash. */
  const describe = async (reference: EnvironmentReference, scope: EnvironmentScope): Promise<Wanted> => {
    const fields = basicFields(reference, scope, resolved.images);
    const name = containerName(scope, fields.workspace);
    const binary = await piEnvBinary(fields.image);
    const piEnvHash = await digestOf(binary);
    const hash = createHash("sha256")
      .update(canonicalJson({
        image: fields.image,
        network: resolved.network,
        memoryMb: resolved.memoryMb,
        cpus: resolved.cpus,
        pids: resolved.pids,
        user: resolved.user,
        piEnv: piEnvHash,
      }), "utf8")
      .digest("hex")
      .slice(0, 32);
    return {
      name,
      image: fields.image,
      workspace: fields.workspace,
      executionId: scope.executionId,
      volume: `${name}-vol`,
      network: resolved.network === "internet" ? `${name}-net` : undefined,
      hash,
      binary,
      piEnvHash,
      piEnvVolume: piEnvVolumeName(piEnvHash),
    };
  };

  /** The binary's content hash, computed once per path: a moved installation keeps its containers. */
  const digestOf = (binary: string): Promise<string> => {
    const known = piEnvHashes.get(binary);
    if (known !== undefined) return known;
    const digest = piEnvDigestOf(binary);
    piEnvHashes.set(binary, digest);
    return digest;
  };

  const check = async (reference: EnvironmentReference, scope: EnvironmentScope): Promise<string | undefined> => {
    let fields: Fields;
    try {
      fields = basicFields(reference, scope, resolved.images);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (reference["onUse"] === true) return undefined;
    const known = workspaceImages.get(ensureKey(scope, fields.workspace));
    if (known !== undefined && known !== fields.image) {
      return `workspace "${fields.workspace}" already uses image "${known}"; this step names "${fields.image}"`;
    }
    const availability = await dockerAvailable();
    if (!availability.ok) return availability.message;
    if (!(await imagePresent(fields.image))) {
      return `image "${fields.image}" is not present; run: docker pull ${fields.image}`;
    }
    try {
      await piEnvBinary(fields.image);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    try {
      const existing = await inspectContainer(containerName(scope, fields.workspace));
      if (existing !== undefined) {
        const ours = ownsContainer(existing, scope, fields.workspace);
        if (typeof ours === "string") return ours;
        const image = existing.labels[IMAGE];
        if (image !== undefined && image !== fields.image) {
          return `workspace "${fields.workspace}" already uses image "${image}"; this step names "${fields.image}"`;
        }
      }
      const running = await runningContainers(scope.databaseId);
      if ((existing === undefined || !existing.running) && running.length >= resolved.maxContainers) {
        return `this database already runs ${running.length} containers (maxContainers ${resolved.maxContainers})`;
      }
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    // Reserve the workspace here too, so two steps naming another image at once cannot both pass this check.
    const reserved = workspaceImages.get(ensureKey(scope, fields.workspace));
    if (reserved !== undefined && reserved !== fields.image) {
      return `workspace "${fields.workspace}" already uses image "${reserved}"; this step names "${fields.image}"`;
    }
    workspaceImages.set(ensureKey(scope, fields.workspace), fields.image);
    return undefined;
  };

  /** Asks Docker nothing: a tool that needs no container works without one, and the first command starts it. */
  const create = (reference: EnvironmentReference, scope: EnvironmentScope): ExecutionEnv => {
    const { workspace } = basicFields(reference, scope, resolved.images);
    return new RemoteExecutionEnv({
      connection: connectionByReference(reference, scope),
      id: `docker:${containerName(scope, workspace)}`,
      cwd: WORKSPACE_PATH,
    });
  };

  /** The connection of a workspace. Its start validates the reference, because not every use has a check first. */
  const connectionByReference = (reference: EnvironmentReference, scope: EnvironmentScope): Connection => {
    const fields = basicFields(reference, scope, resolved.images);
    const name = containerName(scope, fields.workspace);
    const existing = connections.get(name);
    if (existing !== undefined) return existing;
    const connection = new PiEnvConnection({
      command: async () => {
        if (closed) throw new Error("The docker environment is closed");
        const wanted = await describe(reference, scope);
        await ensureRunning(wanted, scope);
        return ["docker", "exec", "-i", wanted.name, PI_ENV_PATH];
      },
    });
    connections.set(name, connection);
    connectionExecutions.set(name, scope.executionId);
    return connection;
  };

  /** Closes the connections of one execution; the next use makes a new one. */
  const closeConnections = (executionId: number): void => {
    for (const [name, execution] of [...connectionExecutions]) {
      if (execution !== executionId) continue;
      connections.get(name)?.close();
      connections.delete(name);
      connectionExecutions.delete(name);
    }
  };

  /** Drops the in-memory state of one execution: its image reservations and its connections, closed. */
  const dropExecution = (executionId: number): void => {
    const prefix = `${databaseId}:${executionId}:`;
    for (const key of [...workspaceImages.keys()]) {
      if (key.startsWith(prefix)) workspaceImages.delete(key);
    }
    closeConnections(executionId);
  };

  const ensureRunning = async (wanted: Wanted, scope: EnvironmentScope): Promise<void> => {
    const key = ensureKey(scope, wanted.workspace);
    const previous = ensuring.get(key);
    if (previous !== undefined) return previous;
    const next = withCreateLock(() => ensureNow(wanted, scope))
      .then(() => ensureOwnership(wanted, scope))
      .finally(() => {
        ensuring.delete(key);
      });
    ensuring.set(key, next);
    return next;
  };

  const ensureNow = async (wanted: Wanted, scope: EnvironmentScope): Promise<void> => {
    const known = workspaceImages.get(ensureKey(scope, wanted.workspace));
    if (known !== undefined && known !== wanted.image) {
      throw new Error(`workspace "${wanted.workspace}" already uses image "${known}"; this step names "${wanted.image}"`);
    }
    const existing = await inspectContainer(wanted.name);
    if (existing !== undefined) {
      const ours = ownsContainer(existing, scope, wanted.workspace);
      if (typeof ours === "string") throw new Error(ours);
      const image = existing.labels[IMAGE];
      if (image !== undefined && image !== wanted.image) {
        throw new Error(`workspace "${wanted.workspace}" already uses image "${image}"; this step names "${wanted.image}"`);
      }
      if (existing.labels[CONFIG] === wanted.hash) {
        workspaceImages.set(ensureKey(scope, wanted.workspace), wanted.image);
        if (!existing.running) await startContainer(wanted.name, scope);
        return;
      }
      // A changed host definition replaces the container; the volume with the files stays.
      await removeContainerIfOurs(wanted.name, scope);
      if (wanted.network !== undefined) await removeNetworkIfOurs(wanted.network);
    }
    const running = await runningContainers(scope.databaseId);
    if (running.length >= resolved.maxContainers) {
      throw new Error(
        `this database already runs ${running.length} containers (maxContainers ${resolved.maxContainers})`,
      );
    }
    await ensureVolume(wanted, scope);
    if (wanted.network !== undefined) await ensureNetwork(wanted, scope);
    // Checked before every create, not once: a volume removed while the host runs is refilled here, and `docker run
    // -v` then never gets to auto-create an unlabelled one.
    await ensurePiEnvVolume({
      binary: wanted.binary,
      hash: wanted.piEnvHash,
      image: wanted.image,
      databaseId: scope.databaseId,
    });
    await runContainer(wanted, scope);
    workspaceImages.set(ensureKey(scope, wanted.workspace), wanted.image);
  };

  const startContainer = async (name: string, scope: EnvironmentScope): Promise<void> => {
    const result = await runDocker(["start", name]);
    if (result.code !== 0) {
      throw new Error(`Could not start container ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
    }
  };

  /** One cheap stat in the container; only a workspace root owned by someone else needs the recursive chown. */
  const ensureOwnership = async (wanted: Wanted, scope: EnvironmentScope): Promise<void> => {
    if (resolved.uid === "0" && resolved.gid === "0") return;
    const statResult = await runDocker(
      ["exec", wanted.name, "stat", "-c", "%u:%g", WORKSPACE_PATH],
      { timeoutMs: 30_000 },
    );
    if (statResult.code === 0 && statResult.stdout.trim() === `${resolved.uid}:${resolved.gid}`) return;
    if (statResult.code !== 0 && /not running|no such container/i.test(statResult.stderr)) {
      throw new Error(`Could not check the workspace owner: ${statResult.stderr.trim()}`);
    }
    await chownVolume(wanted, scope);
  };

  const ensureVolume = async (wanted: Wanted, scope: EnvironmentScope): Promise<void> => {
    const existing = await inspectVolume(wanted.volume);
    if (existing !== undefined) {
      const ours = ownsVolume(existing, scope, wanted.workspace);
      if (typeof ours === "string") throw new Error(ours);
      return;
    }
    const result = await runDocker([
      "volume", "create",
      "--label", `${MANAGED}=${MANAGED_VALUE}`,
      "--label", `${DATABASE}=${scope.databaseId}`,
      "--label", `${EXECUTION}=${String(scope.executionId)}`,
      "--label", `${WORKSPACE}=${wanted.workspace}`,
      "--label", `${IMAGE}=${wanted.image}`,
      ...pullLabelArgs(scope),
      wanted.volume,
    ]);
    if (result.code !== 0) {
      throw new Error(`Could not create volume ${wanted.volume}: ${result.stderr.trim() || `exit code ${result.code}`}`);
    }
  };

  /** After the container first mounts the volume: Docker fills an empty volume from the image, so chown then. */
  const chownVolume = async (wanted: Wanted, scope: EnvironmentScope): Promise<void> => {
    if (resolved.uid === "0" && resolved.gid === "0") return;
    const result = await runDocker([
      "run", "--rm", "--pull", "never", "--network", "none", "--user", "0:0",
      "--label", `${MANAGED}=${MANAGED_VALUE}`,
      "--label", `${DATABASE}=${scope.databaseId}`,
      "--label", `${EXECUTION}=${String(scope.executionId)}`,
      "--label", `${WORKSPACE}=${wanted.workspace}`,
      ...pullLabelArgs(scope),
      "-v", `${wanted.volume}:/workspace`,
      "--entrypoint", "/bin/sh",
      wanted.image,
      "-c", `chown -R ${resolved.uid}:${resolved.gid} /workspace`,
    ]);
    if (result.code !== 0) {
      throw new Error(`Could not give the workspace to ${resolved.user}: ${result.stderr.trim() || `exit code ${result.code}`}`);
    }
  };

  const ensureNetwork = async (wanted: Wanted, scope: EnvironmentScope): Promise<void> => {
    if (wanted.network === undefined) return;
    const existing = await inspectNetwork(wanted.network);
    if (existing !== undefined) {
      const ours = ownsNetwork(existing.labels, scope);
      if (typeof ours === "string") throw new Error(ours);
      return;
    }
    const result = await runDocker([
      "network", "create", "--driver", "bridge",
      "--label", `${MANAGED}=${MANAGED_VALUE}`,
      "--label", `${DATABASE}=${scope.databaseId}`,
      "--label", `${EXECUTION}=${String(scope.executionId)}`,
      ...pullLabelArgs(scope),
      wanted.network,
    ]);
    if (result.code !== 0) {
      // Another process may have created it between the inspect and the create.
      const raced = await inspectNetwork(wanted.network);
      if (raced === undefined) {
        throw new Error(`Could not create network ${wanted.network}: ${result.stderr.trim() || `exit code ${result.code}`}`);
      }
      const ours = ownsNetwork(raced.labels, scope);
      if (typeof ours === "string") throw new Error(ours);
    }
  };

  const runContainer = async (wanted: Wanted, scope: EnvironmentScope): Promise<void> => {
    const args = [
      "run", "-d", "--name", wanted.name,
      "--label", `${MANAGED}=${MANAGED_VALUE}`,
      "--label", `${DATABASE}=${scope.databaseId}`,
      "--label", `${EXECUTION}=${String(scope.executionId)}`,
      "--label", `${WORKSPACE}=${wanted.workspace}`,
      "--label", `${IMAGE}=${wanted.image}`,
      "--label", `${CONFIG}=${wanted.hash}`,
      ...pullLabelArgs(scope),
      "--pull", "never",
      "--init",
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges",
      "--read-only",
      "--tmpfs", "/tmp:rw,size=256m,mode=1777",
      "--tmpfs", "/home/pi:rw,size=16m,mode=1777",
      // Chrome's default /dev/shm is 64m, and a real (headed) browser crashes on ordinary pages at that size.
      "--shm-size", "512m",
      "--memory", `${resolved.memoryMb}m`,
      "--memory-swap", `${resolved.memoryMb}m`,
      "--cpus", String(resolved.cpus),
      "--pids-limit", String(resolved.pids),
      "--user", resolved.user,
      "-v", `${wanted.volume}:${WORKSPACE_PATH}:rw`,
      "-v", `${wanted.piEnvVolume}:${PI_ENV_MOUNT}:ro`,
      "--workdir", WORKSPACE_PATH,
      "--env", "HOME=/home/pi",
      "--env", "TMPDIR=/tmp",
      "--network", wanted.network ?? "none",
      "--entrypoint", "/bin/sh",
      wanted.image,
      "-c", "trap 'exit 0' TERM INT; while :; do sleep 3600; done",
    ];
    const result = await runDocker(args, { timeoutMs: 120_000 });
    if (result.code !== 0) {
      throw new Error(`Could not start container ${wanted.name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
    }
    const started = await inspectContainer(wanted.name);
    if (started === undefined || !started.running) {
      throw new Error(
        `Container ${wanted.name} exited at start; the image needs /bin/sh and sleep to keep a workspace alive`,
      );
    }
  };

  const removeContainerIfOurs = async (name: string, scope: EnvironmentScope): Promise<void> => {
    const info = await inspectContainer(name);
    if (info === undefined) return;
    const ours = ownsContainer(info, scope, info.labels[WORKSPACE] ?? "");
    if (typeof ours === "string") return;
    const result = await runDocker(["rm", "-f", name]);
    if (result.code !== 0) {
      throw new Error(`Could not remove container ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
    }
  };

  const removeNetworkIfOurs = async (name: string): Promise<void> => {
    const network = await inspectNetwork(name);
    if (network === undefined) return;
    if (network.labels[MANAGED] !== MANAGED_VALUE || !network.labels[DATABASE]) return;
    await runDocker(["network", "rm", name]);
  };

  const removeExecutionResources = async (executionId: number): Promise<boolean> => {
    let removed = false;
    for (const name of await listNames(
      ["ps", "-a", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`,
        "--filter", `label=${EXECUTION}=${String(executionId)}`, "--format", "{{.Names}}"],
    )) {
      const info = await inspectContainer(name);
      if (info === undefined) continue;
      if (!ownsExecution(info.labels, executionId)) continue;
      const result = await runDocker(["rm", "-f", name]);
      if (result.code === 0) removed = true;
      else report(new Error(`Could not remove container ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`));
    }
    for (const name of await listNames(
      ["network", "ls", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`,
        "--filter", `label=${EXECUTION}=${String(executionId)}`, "--format", "{{.Name}}"],
    )) {
      const network = await inspectNetwork(name);
      if (network === undefined || !ownsExecution(network.labels, executionId)) continue;
      const result = await runDocker(["network", "rm", name]);
      if (result.code === 0) removed = true;
      else report(new Error(`Could not remove network ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`));
    }
    return removed;
  };

  /**
   * Stops the containers of an execution that rests. Under the lock of ensureRunning(): a command that comes meanwhile gets a
   * new connection, whose start waits here and then starts the container again.
   */
  const stopResting = (executionId: number): Promise<void> => withCreateLock(async () => {
    if (closed || view === undefined || !await view.executionRests(executionId)) return;
    closeConnections(executionId);
    for (const name of await runningContainers(databaseId, executionId)) {
      const result = await runDocker(["stop", "--time", "2", name]);
      if (result.code !== 0) throw new Error(`Could not stop container ${name}: ${result.stderr.trim()}`);
    }
  });

  /** Removes the workspaces of runs that ended more than `keepDays` ago. */
  const removeOldVolumes = async (host: EnvironmentView): Promise<void> => {
    const now = Date.now();
    for (const name of await listNames(
      ["volume", "ls", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`, "--format", "{{.Name}}"],
    )) {
      const volume = await inspectVolume(name);
      if (volume === undefined) continue;
      // The pi-env volumes are not workspace data: the cleanup at open decides about them.
      if (volume.labels[PI_ENV_HASH_LABEL] !== undefined) continue;
      const executionId = executionIdOf(volume.labels);
      if (executionId !== undefined && await host.executionLive(executionId)) continue;
      const endedAt = executionId === undefined ? undefined : await host.executionEndedAt(executionId);
      if (endedAt !== undefined && now - endedAt < resolved.keepDays * KEEP_MS_PER_DAY) continue;
      const result = await runDocker(["volume", "rm", name]);
      if (result.code !== 0) report(new Error(`Could not remove volume ${name}: ${result.stderr.trim()}`));
    }
  };

  let cleaner: NodeJS.Timeout | undefined;

  const cleanupAtOpen = async (): Promise<void> => {
    if (view === undefined) return;
    try {
      for (const name of await listNames(
        ["ps", "-a", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`, "--format", "{{.Names}}"],
      )) {
        const info = await inspectContainer(name);
        if (info === undefined) continue;
        const executionId = executionIdOf(info.labels);
        if (executionId !== undefined && await view.executionLive(executionId)) {
          // The host ended before it could stop this one.
          if (info.running) await stopResting(executionId);
          continue;
        }
        const result = await runDocker(["rm", "-f", name]);
        if (result.code !== 0) report(new Error(`Could not remove container ${name}: ${result.stderr.trim()}`));
      }
      for (const name of await listNames(
        ["network", "ls", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`, "--format", "{{.Name}}"],
      )) {
        const network = await inspectNetwork(name);
        if (network === undefined) continue;
        const executionId = executionIdOf(network.labels);
        if (executionId !== undefined && await view.executionLive(executionId)) continue;
        const result = await runDocker(["network", "rm", name]);
        if (result.code !== 0) report(new Error(`Could not remove network ${name}: ${result.stderr.trim()}`));
      }
      await removeOldVolumes(view);
      // A pi-env volume of a binary this host no longer has, used by no container, only wastes space.
      const current = await currentPiEnvVolumes();
      for (const name of await listNames(
        ["volume", "ls", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`, "--format", "{{.Name}}"],
      )) {
        if (!name.startsWith(PI_ENV_VOLUME_PREFIX) || current.has(name)) continue;
        const volume = await inspectPiEnvVolume(name);
        if (volume === undefined || volume.labels[MANAGED] !== MANAGED_VALUE) continue;
        if ((await listNames(["ps", "-a", "--filter", `volume=${name}`, "--format", "{{.Names}}"])).length > 0) continue;
        const result = await runDocker(["volume", "rm", name]);
        if (result.code !== 0) report(new Error(`Could not remove volume ${name}: ${result.stderr.trim()}`));
      }
    } catch (error) {
      report(error);
    }
  };

  /** The pi-env volumes of the binaries the configured images use now; each is kept, complete or not. */
  const currentPiEnvVolumes = async (): Promise<Set<string>> => {
    const current = new Set<string>();
    for (const image of resolved.images) {
      try {
        if (!(await imagePresent(image))) continue;
        current.add(piEnvVolumeName(await digestOf(await piEnvBinary(image))));
      } catch (error) {
        report(error);
      }
    }
    return current;
  };

  const listWorkspaces = async (): Promise<WorkspaceInfo[]> => {
    const found = new Map<string, WorkspaceInfo>();
    for (const name of await listNames(
      ["volume", "ls", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`, "--format", "{{.Name}}"],
    )) {
      const volume = await inspectVolume(name);
      if (volume === undefined) continue;
      const executionId = executionIdOf(volume.labels);
      const workspace = volume.labels[WORKSPACE];
      const image = volume.labels[IMAGE];
      if (executionId === undefined || workspace === undefined || image === undefined) continue;
      found.set(`${executionId}:${workspace}`, {
        executionId,
        workspace,
        image,
        state: "kept",
        ageMs: Math.max(0, Date.now() - volume.created),
        kept: true,
      });
    }
    for (const name of await listNames(
      ["ps", "-a", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`, "--format", "{{.Names}}"],
    )) {
      const info = await inspectContainer(name);
      if (info === undefined) continue;
      const executionId = executionIdOf(info.labels);
      const workspace = info.labels[WORKSPACE];
      const image = info.labels[IMAGE];
      if (executionId === undefined || workspace === undefined || image === undefined) continue;
      const key = `${executionId}:${workspace}`;
      const kept = found.get(key);
      found.set(key, {
        executionId,
        workspace,
        image,
        state: info.running ? "running" : "stopped",
        ageMs: Math.max(0, Date.now() - info.created),
        kept: kept?.kept ?? false,
      });
    }
    return [...found.values()].sort(
      (left, right) => left.executionId - right.executionId || left.workspace.localeCompare(right.workspace),
    );
  };

  const removeWorkspace = async (executionId: number): Promise<WorkspaceRemoval> => {
    dropExecution(executionId);
    let removed = await removeExecutionResources(executionId);
    for (const name of await listNames(
      ["volume", "ls", "--filter", `label=${MANAGED}=${MANAGED_VALUE}`, "--filter", `label=${DATABASE}=${databaseId}`,
        "--filter", `label=${EXECUTION}=${String(executionId)}`, "--format", "{{.Name}}"],
    )) {
      const volume = await inspectVolume(name);
      if (volume === undefined || !ownsExecution(volume.labels, executionId)) continue;
      const result = await runDocker(["volume", "rm", name]);
      if (result.code === 0) removed = true;
      else report(new Error(`Could not remove volume ${name}: ${result.stderr.trim()}`));
    }
    return removed ? { result: "removed" } : { result: "not_found" };
  };

  const definition: EnvironmentDefinition = {
    kind: "docker",
    // Each execution gets its own container and volume, empty when it starts: a checkpoint can snapshot it,
    // and a branch restores into the same workspace name of its own execution.
    freshWorkspace: true,
    check,
    create,
    connection(reference, scope) {
      return connectionByReference(reference, scope);
    },
    async open(openView) {
      view = openView;
      databaseId = openView.databaseId;
      await cleanupAtOpen();
      cleaner = setInterval(() => void removeOldVolumes(openView).catch(report), KEEP_MS_PER_DAY);
      cleaner.unref();
    },
    released(executionId) {
      dropExecution(executionId);
      void removeExecutionResources(executionId).catch(report);
    },
    rest: stopResting,
    async close() {
      closed = true;
      clearInterval(cleaner);
      for (const connection of connections.values()) connection.close();
      connections.clear();
      connectionExecutions.clear();
    },
    listWorkspaces,
    removeWorkspace,
  };
  return definition;
}

/** Removes pull containers and their workspace objects older than ten minutes whose pull process is gone. */
export async function sweepStalePullWorkspaces(now: number = Date.now()): Promise<void> {
  const cutoff = now - PULL_STALE_MS;
  for (const name of await listNames(
    ["ps", "-a", "--filter", `label=${PULL}=${MANAGED_VALUE}`, "--format", "{{.Names}}"],
  )) {
    const info = await inspectContainer(name);
    if (info === undefined || info.created > cutoff || info.labels[PULL] !== MANAGED_VALUE) continue;
    const pid = Number(info.labels[PULL_PID]);
    if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) continue;
    const result = await runDocker(["rm", "-f", name]);
    if (result.code !== 0) continue;
  }
  for (const name of await listNames(
    ["network", "ls", "--filter", `label=${PULL}=${MANAGED_VALUE}`, "--format", "{{.Name}}"],
  )) {
    const network = await inspectNetwork(name);
    if (network === undefined || network.labels[PULL] !== MANAGED_VALUE) continue;
    const networkPid = Number(network.labels[PULL_PID]);
    if (Number.isInteger(networkPid) && networkPid > 0 && processAlive(networkPid)) continue;
    if (network.created > cutoff || network.attached > 0) continue;
    await runDocker(["network", "rm", name]);
  }
  // A volume still expected by a labelled container (running or killed but young) is left alone.
  const expectedVolumes = new Set(
    (await listNames(["ps", "-a", "--filter", `label=${PULL}=${MANAGED_VALUE}`, "--format", "{{.Names}}"]))
      .map((name) => `${name}-vol`),
  );
  for (const name of await listNames(
    ["volume", "ls", "--filter", `label=${PULL}=${MANAGED_VALUE}`, "--format", "{{.Name}}"],
  )) {
    const volume = await inspectVolume(name);
    if (volume === undefined || volume.labels[PULL] !== MANAGED_VALUE) continue;
    const volumePid = Number(volume.labels[PULL_PID]);
    if (Number.isInteger(volumePid) && volumePid > 0 && processAlive(volumePid)) continue;
    if (volume.created > cutoff || expectedVolumes.has(name)) continue;
    await runDocker(["volume", "rm", name]);
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(typeof error === "object" && error !== null && "code" in error &&
      (error as { code?: unknown }).code === "ESRCH");
  }
}

/** A connection and a scope for a docker reference, for `mcp pull` and other host code without a session. */
export function dockerPullScope(databaseId: string, executionId: number): EnvironmentScope {
  // Conversation 0 names no real conversation; a pull has no session document.
  return { databaseId, executionId, conversationId: 0 as EnvironmentScope["conversationId"] };
}

function resolveOptions(options: DockerEnvironmentOptions): ResolvedOptions {
  const images = [...options.images];
  if (images.length === 0 || images.some((image) => typeof image !== "string" || image === "")) {
    throw new Error("dockerEnvironment() needs at least one non-empty image");
  }
  const network = options.network ?? "internet";
  if (network !== "internet" && network !== "none") throw new Error(`Unknown docker network "${String(network)}"`);
  const memoryMb = positive(options.memoryMb ?? 2048, "memoryMb");
  const cpus = positive(options.cpus ?? 2, "cpus");
  const pids = positive(options.pids ?? 512, "pids");
  const user = options.user ?? "1000:1000";
  const parts = user.split(":");
  if (!/^\d+$/.test(parts[0] ?? "") || (parts[1] !== undefined && !/^\d+$/.test(parts[1]))) {
    throw new Error(`dockerEnvironment() needs user as numeric uid[:gid], not "${user}"`);
  }
  const maxContainers = positive(options.maxContainers ?? 10, "maxContainers");
  const keepDays = options.keepDays ?? 7;
  if (!Number.isFinite(keepDays) || keepDays < 0) throw new Error("dockerEnvironment() needs keepDays of 0 or more");
  return {
    images,
    network,
    memoryMb,
    cpus,
    pids,
    user,
    uid: parts[0] ?? "1000",
    gid: parts[1] ?? parts[0] ?? "1000",
    maxContainers,
    keepDays,
  };
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`dockerEnvironment() needs ${name} above 0`);
  return value;
}

type Fields = { image: string; workspace: string };

/** The fields of a reference that need no Docker call; throws with a message a step can show. */
function basicFields(
  reference: EnvironmentReference,
  scope: EnvironmentScope,
  images: readonly string[],
): Fields {
  if (reference.kind !== "docker") throw new Error(`a docker environment has kind "docker", not "${reference.kind}"`);
  const image = reference["image"];
  const workspace = reference["workspace"];
  if (typeof image !== "string" || image === "") throw new Error("a docker environment needs an image");
  if (typeof workspace !== "string") throw new Error("a docker environment needs a workspace name");
  if (!images.includes(image)) {
    throw new Error(`image "${image}" is not listed by this host (available: ${images.join(", ")})`);
  }
  if (!/^[a-z0-9-]{1,32}$/.test(workspace)) {
    throw new Error(`workspace "${workspace}" must match [a-z0-9-]{1,32}`);
  }
  if (scope.databaseId === "") throw new Error("the host has no database id yet");
  return { image, workspace };
}

function isPullDatabase(databaseId: string): boolean {
  return databaseId.startsWith(PULL_DB_PREFIX);
}

function pullLabelArgs(scope: EnvironmentScope): string[] {
  return isPullDatabase(scope.databaseId)
    ? ["--label", `${PULL}=${MANAGED_VALUE}`, "--label", `${PULL_PID}=${String(process.pid)}`]
    : [];
}

function containerName(scope: EnvironmentScope, workspace: string): string {
  const database = createHash("sha256").update(scope.databaseId, "utf8").digest("hex").slice(0, 12);
  return `pi-workflows-${database}-${scope.executionId}-${workspace}`;
}

function executionIdOf(labels: Record<string, string>): number | undefined {
  const text = labels[EXECUTION];
  if (text === undefined || !/^\d+$/.test(text)) return undefined;
  return Number(text);
}

function ownsExecution(labels: Record<string, string>, executionId: number): boolean {
  return labels[MANAGED] === MANAGED_VALUE && labels[DATABASE] !== undefined &&
    labels[EXECUTION] === String(executionId);
}

function ownsContainer(
  info: ContainerInfo,
  scope: EnvironmentScope,
  workspace: string,
): string | undefined {
  if (info.labels[MANAGED] !== MANAGED_VALUE) {
    return `container ${info.name} exists and is not managed by pi-workflows`;
  }
  if (info.labels[DATABASE] !== scope.databaseId ||
      info.labels[EXECUTION] !== String(scope.executionId) ||
      info.labels[WORKSPACE] !== workspace) {
    return `container ${info.name} belongs to another execution or workspace`;
  }
  return undefined;
}

function ownsVolume(info: VolumeInfo, scope: EnvironmentScope, workspace: string): string | undefined {
  if (info.labels[MANAGED] !== MANAGED_VALUE) {
    return `volume ${info.name} exists and is not managed by pi-workflows`;
  }
  if (info.labels[DATABASE] !== scope.databaseId ||
      info.labels[EXECUTION] !== String(scope.executionId) ||
      info.labels[WORKSPACE] !== workspace) {
    return `volume ${info.name} belongs to another execution or workspace`;
  }
  return undefined;
}

function ownsNetwork(labels: Record<string, string>, scope: EnvironmentScope): string | undefined {
  if (labels[MANAGED] !== MANAGED_VALUE) return "network exists and is not managed by pi-workflows";
  if (labels[DATABASE] !== scope.databaseId || labels[EXECUTION] !== String(scope.executionId)) {
    return "network belongs to another execution";
  }
  return undefined;
}

async function listNames(args: readonly string[]): Promise<string[]> {
  const text = await dockerText(args);
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

async function inspectContainer(name: string): Promise<ContainerInfo | undefined> {
  const result = await runDocker(["container", "inspect", name]);
  if (result.code !== 0) {
    if (/no such|not found/i.test(result.stderr)) return undefined;
    throw new Error(`Could not inspect container ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
  }
  const parsed = parseJson(result.stdout);
  if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
  const first = parsed[0];
  if (typeof first !== "object" || first === null) return undefined;
  const record = first as Record<string, unknown>; // docker inspect JSON is untyped
  const state = jsonObject(record["State"]);
  const config = jsonObject(record["Config"]);
  const labels = jsonObject(config?.["Labels"]);
  const labelRecord: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels ?? {})) {
    if (typeof value === "string") labelRecord[key] = value;
  }
  return {
    name: typeof record["Name"] === "string" ? record["Name"].replace(/^\//, "") : name,
    running: state?.["Running"] === true,
    status: typeof state?.["Status"] === "string" ? state["Status"] : "unknown",
    labels: labelRecord,
    created: parseDate(record["Created"]),
  };
}

async function inspectVolume(name: string): Promise<VolumeInfo | undefined> {
  const result = await runDocker(["volume", "inspect", name]);
  if (result.code !== 0) {
    if (/no such|not found/i.test(result.stderr)) return undefined;
    throw new Error(`Could not inspect volume ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
  }
  const parsed = parseJson(result.stdout);
  if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
  const first = parsed[0];
  if (typeof first !== "object" || first === null) return undefined;
  const record = first as Record<string, unknown>; // docker inspect JSON is untyped
  const labels = jsonObject(record["Labels"]) ?? {};
  const labelRecord: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (typeof value === "string") labelRecord[key] = value;
  }
  return {
    name,
    labels: labelRecord,
    created: parseDate(record["CreatedAt"]),
  };
}

async function inspectNetwork(name: string): Promise<{ labels: Record<string, string>; created: number; attached: number } | undefined> {
  const result = await runDocker(["network", "inspect", name]);
  if (result.code !== 0) {
    if (/no such|not found/i.test(result.stderr)) return undefined;
    throw new Error(`Could not inspect network ${name}: ${result.stderr.trim() || `exit code ${result.code}`}`);
  }
  const parsed = parseJson(result.stdout);
  if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
  const first = parsed[0];
  if (typeof first !== "object" || first === null) return undefined;
  const record = first as Record<string, unknown>; // docker inspect JSON is untyped
  const labels = jsonObject(record["Labels"]) ?? {};
  const labelRecord: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (typeof value === "string") labelRecord[key] = value;
  }
  const containers = jsonObject(record["Containers"]) ?? {};
  return { labels: labelRecord, created: parseDate(record["Created"]), attached: Object.keys(containers).length };
}

function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> // checked as a JSON object
    : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown; // docker inspect emits JSON
  } catch {
    return undefined;
  }
}

function parseDate(value: unknown): number {
  if (typeof value !== "string") return 0;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : 0;
}

async function runningContainers(databaseId: string, executionId?: number): Promise<string[]> {
  return listNames([
    "ps",
    "--filter", `label=${MANAGED}=${MANAGED_VALUE}`,
    "--filter", `label=${DATABASE}=${databaseId}`,
    ...(executionId === undefined ? [] : ["--filter", `label=${EXECUTION}=${String(executionId)}`]),
    "--filter", "status=running",
    "--format", "{{.Names}}",
  ]);
}

async function piEnvBinary(image: string): Promise<string> {
  const platform = (await dockerText(["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image])).trim();
  const [os, arch = ""] = platform.split("/");
  if (os !== "linux") throw new Error(`image "${image}" runs ${platform}; this host needs a Linux container for pi-env`);
  let name: string;
  if (arch === "amd64" || arch === "x86_64") name = "pi-env-linux-x64";
  else if (arch === "arm64" || arch === "aarch64" || arch === "arm64/v8") name = "pi-env-linux-arm64";
  else throw new Error(`image "${image}" has architecture ${arch}; pi-env has no Linux binary for it`);
  const root = new URL("../", import.meta.resolve("@earendil-works/pi-env"));
  const path = fileURLToPath(new URL(`bin/${name}/pi-env`, root));
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`The pi-env program ${path} is missing; run pnpm install`);
  // The real file, not a symlink: `docker cp` follows the path on this host, and a link would be copied dangling.
  return realpath(path);
}
