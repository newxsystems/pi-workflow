// Host-side SSH tools for allowlisted servers; the private key stays on the host and never enters /workspace.
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { defineTool } from "../../../src/index.ts";
import { SSH_KEY_PATH, SSH_KNOWN_HOSTS } from "../config.ts";
import { sshServers, type SshServer } from "../settings.ts";

const DEFAULT_TIMEOUT_S = 60;
const MAX_TIMEOUT_S = 600;
/** Cap per stream in memory so a noisy command cannot exhaust host RAM. */
const MAX_CAPTURE_BYTES = 128 * 1024;
/** Cap returned text per stream to keep conversation context reasonable. */
const MAX_OUTPUT_CHARS = 12_000;
const KILL_GRACE_MS = 2_000;

function textResult(text: string, isError = false) {
  return { output: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) };
}

async function keyReadable(): Promise<boolean> {
  try {
    await access(SSH_KEY_PATH, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function findServer(name: string): { server: SshServer } | { available: string[] } {
  const list = sshServers.get();
  const match = list.find((entry) => entry.name === name);
  return match === undefined ? { available: list.map((entry) => entry.name) } : { server: match };
}

type Captured = { text: string; truncatedBytes: number };

function capture(stream: NodeJS.ReadableStream): { finish: () => Captured } {
  const chunks: Buffer[] = [];
  let kept = 0;
  let truncatedBytes = 0;
  stream.on("data", (chunk: Buffer) => {
    if (kept >= MAX_CAPTURE_BYTES) {
      truncatedBytes += chunk.length;
      return;
    }
    const room = MAX_CAPTURE_BYTES - kept;
    if (chunk.length <= room) {
      chunks.push(chunk);
      kept += chunk.length;
    } else {
      chunks.push(chunk.subarray(0, room));
      kept += room;
      truncatedBytes += chunk.length - room;
    }
  });
  return {
    finish: () => {
      let text = Buffer.concat(chunks).toString("utf8");
      if (text.length > MAX_OUTPUT_CHARS) {
        const omitted = text.length - MAX_OUTPUT_CHARS;
        text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (${omitted} more characters omitted)`;
      }
      if (truncatedBytes > 0) text += `\n… (${truncatedBytes} more bytes dropped)`;
      return { text, truncatedBytes };
    },
  };
}

type ExecOutcome = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr: string;
  spawnError?: string;
};

async function runSsh(
  target: SshServer,
  command: string,
  stdin: string | undefined,
  timeoutMs: number,
  abortSignal: AbortSignal | undefined,
): Promise<ExecOutcome> {
  await mkdir(dirname(SSH_KNOWN_HOSTS), { recursive: true, mode: 0o700 });
  const args = [
    "-i", SSH_KEY_PATH,
    "-p", String(target.port ?? 22),
    "-o", "BatchMode=yes",
    "-o", "IdentitiesOnly=yes",
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=3",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", `UserKnownHostsFile=${SSH_KNOWN_HOSTS}`,
    "-T",
    "--",
    `${target.user}@${target.host}`,
    command,
  ];
  return await new Promise<ExecOutcome>((resolve) => {
    const child = spawn("ssh", args, { stdio: ["pipe", "pipe", "pipe"] });
    const out = capture(child.stdout);
    const err = capture(child.stderr);
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let terminating = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = (): void => {
      if (terminating || settled) return;
      terminating = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (!settled) child.kill("SIGKILL");
      }, KILL_GRACE_MS);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      terminate();
    };
    if (abortSignal?.aborted) onAbort();
    else abortSignal?.addEventListener("abort", onAbort, { once: true });

    const done = (outcome: ExecOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      abortSignal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    child.on("error", (error) => {
      done({
        exitCode: null,
        signal: null,
        timedOut,
        aborted,
        stdout: out.finish().text,
        stderr: err.finish().text,
        spawnError: error.message,
      });
    });

    child.on("close", (exitCode, signal) => {
      done({
        exitCode,
        signal,
        timedOut,
        aborted,
        stdout: out.finish().text,
        stderr: err.finish().text,
      });
    });

    child.stdin.on("error", () => {
      // Remote command may exit before reading all stdin; close/error events report the real status.
    });
    if (stdin !== undefined) child.stdin.write(stdin);
    child.stdin.end();
  });
}

/** Lists allowlisted SSH servers from the live `ssh.servers` setting. */
export const sshListServers = defineTool({
  name: "ssh_list_servers",
  description: "List the allowlisted servers available to ssh_exec (alias, host, user, port, description) and whether the SSH key is present.",
  parameters: obj({}),
  replay: "safe",
  async execute() {
    const servers = sshServers.get().map((server) => ({
      name: server.name,
      host: server.host,
      user: server.user,
      port: server.port ?? 22,
      ...(server.description === undefined ? {} : { description: server.description }),
    }));
    const keyReady = await keyReadable();
    return textResult(JSON.stringify({
      keyReady,
      servers,
      ...(servers.length === 0 ? { note: "No servers configured yet; the owner can add them with `pi-workflows settings set ssh.servers '[...]'`." } : {}),
    }));
  },
});

/** Runs a command over SSH on one allowlisted server. Not replay-safe because remote commands can mutate state. */
export const sshExec = defineTool({
  name: "ssh_exec",
  description:
    "Run a shell command over SSH on an allowlisted server (check ssh_list_servers for names). " +
    "Pass optional stdin text to pipe content into the remote command (for example writing a file cleanly with `cat > /path`).",
  parameters: obj({
    server: str({ minLength: 1, description: "Server name from ssh_list_servers" }),
    command: str({ minLength: 1, maxLength: 20_000, description: "Command to execute on the remote server" }),
    stdin: opt(str({ maxLength: 100_000, description: "Optional UTF-8 text piped to the remote command's standard input" })),
    timeoutSeconds: opt(int({ minimum: 1, maximum: MAX_TIMEOUT_S, description: `Timeout in seconds (default ${DEFAULT_TIMEOUT_S}, max ${MAX_TIMEOUT_S})` })),
  }),
  async execute({ server, command, stdin, timeoutSeconds }, _api, context) {
    const found = findServer(server);
    if ("available" in found) {
      const names = found.available.length === 0 ? "none configured yet" : found.available.join(", ");
      return textResult(`Unknown SSH server "${server}". Allowed servers: ${names}.`, true);
    }
    if (!(await keyReadable())) {
      return textResult("The SSH key is not installed on the host yet (expected at SSH_KEY_PATH / /app/data/ssh/id_air).", true);
    }
    const seconds = timeoutSeconds ?? DEFAULT_TIMEOUT_S;
    const result = await runSsh(found.server, command, stdin, seconds * 1_000, context.abortSignal);
    if (result.spawnError !== undefined) {
      return textResult(`Could not launch ssh: ${result.spawnError}`, true);
    }
    const header = result.timedOut
      ? `timed out after ${seconds}s`
      : result.aborted
        ? "aborted"
        : `exit=${String(result.exitCode)}${result.signal === null ? "" : ` signal=${result.signal}`}`;
    const parts = [`[${found.server.name}] ${header}`];
    if (result.stdout !== "") parts.push(`stdout:\n${result.stdout}`);
    if (result.stderr !== "") parts.push(`stderr:\n${result.stderr}`);
    if (result.stdout === "" && result.stderr === "") parts.push("(no output)");
    const failed = result.timedOut || result.aborted || result.exitCode !== 0;
    return textResult(parts.join("\n\n"), failed);
  },
});
