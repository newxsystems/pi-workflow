// The only way this framework talks to Docker: the `docker` command with argument arrays, never a shell string.
import { spawn } from "node:child_process";

/** The output bound of one docker command; enough for listings, never a whole image pull. */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 120_000;

export type DockerResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export type DockerRunOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

/** Runs one docker command and returns its exit code and bounded output. A missing docker binary is an error. */
export function runDocker(args: readonly string[], options?: DockerRunOptions): Promise<DockerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let truncated = false;
    const append = (current: string, chunk: Buffer): string => {
      if (truncated) return current;
      const room = MAX_OUTPUT_BYTES - Buffer.byteLength(current, "utf8");
      if (room <= 0) {
        truncated = true;
        return current;
      }
      if (chunk.length > room) {
        truncated = true;
        return current + chunk.subarray(0, room).toString("utf8");
      }
      return current + chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill("SIGKILL");
      settled = true;
      reject(new Error(`docker ${args[0] ?? ""} did not finish within ${options?.timeoutMs ?? COMMAND_TIMEOUT_MS} ms`));
    }, options?.timeoutMs ?? COMMAND_TIMEOUT_MS);
    const onAbort = (): void => {
      if (settled) return;
      child.kill("SIGKILL");
      settled = true;
      clearTimeout(timer);
      reject(new Error("The docker command was aborted"));
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (): void => {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
    };
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      finish();
      reject(
        error.code === "ENOENT"
          ? new Error("Docker is not installed or not on PATH")
          : new Error(`Could not run docker: ${error.message}`),
      );
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      finish();
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** One docker command whose success is required; a failure names the command and its stderr. */
export async function dockerText(args: readonly string[], options?: DockerRunOptions): Promise<string> {
  const result = await runDocker(args, options);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`;
    throw new Error(`docker ${args[0] ?? ""} failed: ${detail}`);
  }
  return result.stdout;
}

/** Whether Docker answers at all. A failure is a false answer with the reason, never a host failure. */
export async function dockerAvailable(): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const result = await runDocker(["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 15_000 });
    if (result.code === 0) return { ok: true };
    const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`;
    return { ok: false, message: `Docker is not running: ${detail}` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Whether an image is already present; images are never pulled while a run works. */
export async function imagePresent(image: string): Promise<boolean> {
  const result = await runDocker(["image", "inspect", image], { timeoutMs: 30_000 });
  return result.code === 0;
}
