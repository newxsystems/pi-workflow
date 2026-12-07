// Shared helpers for container research scripts: URL keys, index lines, bounded processes, Playwright calls and view copies.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";

export const SHARED_DIR = "/workspace/shared";
export const PAGES_DIR = `${SHARED_DIR}/pages`;
export const SHOTS_DIR = `${SHARED_DIR}/shots`;
export const INDEX_FILE = `${SHARED_DIR}/index.md`;
export const MOBILE_CONFIG = "/opt/crm/playwright-cli.mobile.config.json";
export const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const HELPER_TIMEOUT_MS = 300_000;
export const OUTPUT_LIMIT = 1_500;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;

let deadlineAt = Number.POSITIVE_INFINITY;

/** Bounds the whole helper so it always finishes well under the agent's 600 s bash limit. */
export function startDeadline(ms: number = HELPER_TIMEOUT_MS): void {
  deadlineAt = Date.now() + ms;
  const timer = setTimeout(() => {
    process.stderr.write(`helper timed out after ${String(Math.round(ms / 1000))}s\n`);
    process.exit(124);
  }, ms);
  timer.unref();
}

function remainingMs(requestedMs: number): number {
  const left = deadlineAt - Date.now();
  if (left <= 0) return 1_000;
  return Math.min(requestedMs, left);
}

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") throw new Error("URL is empty.");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return new URL(withScheme).href;
}

/** Deterministic file key: sanitized host+path (max 80 chars) plus 8 hex digits of SHA-1 of the full URL. */
export function urlKey(url: string): string {
  const parsed = new URL(url);
  const slug = `${parsed.host}${parsed.pathname}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80);
  const hash = createHash("sha1").update(url).digest("hex").slice(0, 8);
  return `${slug}-${hash}`;
}

export function isoNow(): string {
  return new Date().toISOString();
}

export function todayUtc(): string {
  return isoNow().slice(0, 10);
}

export async function ensureSharedDirs(): Promise<void> {
  await mkdir(PAGES_DIR, { recursive: true });
  await mkdir(SHOTS_DIR, { recursive: true });
}

export type IndexEntry = {
  readonly time: string;
  readonly kind: string;
  readonly url: string;
  readonly files: readonly string[];
  readonly status: string;
};

function cleanCell(value: string): string {
  return value.replace(/[\r\n|]+/g, " ").trim();
}

export async function appendIndex(entry: IndexEntry): Promise<void> {
  await mkdir(SHARED_DIR, { recursive: true });
  const line = [
    cleanCell(entry.time),
    cleanCell(entry.kind),
    cleanCell(entry.url),
    entry.files.map(cleanCell).join(","),
    cleanCell(entry.status),
  ].join(" | ");
  await appendFile(INDEX_FILE, `${line}\n`, "utf8");
}

export async function findIndexed(kind: string, url: string): Promise<IndexEntry | null> {
  let content: string;
  try {
    content = await readFile(INDEX_FILE, "utf8");
  } catch {
    return null;
  }
  const normalizedTarget = safeNormalize(url);
  for (const line of content.split("\n")) {
    if (line.trim() === "") continue;
    const parts = line.split(" | ");
    if (parts.length < 5) continue;
    const entryKind = parts[1]?.trim() ?? "";
    const entryUrl = parts[2]?.trim() ?? "";
    if (entryKind !== kind) continue;
    if (entryUrl === url || safeNormalize(entryUrl) === normalizedTarget) {
      return {
        time: parts[0]?.trim() ?? "",
        kind: entryKind,
        url: entryUrl,
        files: (parts[3] ?? "").split(",").map((file) => file.trim()).filter(Boolean),
        status: parts.slice(4).join(" | ").trim(),
      };
    }
  }
  return null;
}

function safeNormalize(url: string): string {
  try {
    return normalizeUrl(url);
  } catch {
    return url;
  }
}

export type ExecResult = {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
};

export function runProcess(cmd: string, args: readonly string[], timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    const boundMs = remainingMs(timeoutMs);
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let settled = false;

    const killTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
    }, boundMs);
    killTimer.unref();

    child.stdout.on("data", (chunk: Buffer) => {
      if (outBytes >= MAX_CAPTURE_BYTES) return;
      outChunks.push(chunk.subarray(0, MAX_CAPTURE_BYTES - outBytes));
      outBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errBytes >= MAX_CAPTURE_BYTES) return;
      errChunks.push(chunk.subarray(0, MAX_CAPTURE_BYTES - errBytes));
      errBytes += chunk.length;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve({ ok: false, exitCode: 127, stdout: "", stderr: error.message, timedOut });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      const exitCode = code ?? (timedOut ? 124 : 1);
      resolve({
        ok: exitCode === 0 && !timedOut,
        exitCode,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        timedOut,
      });
    });
  });
}

/** Runs one playwright-cli command bounded by `timeout 120` as required. */
export function pw(args: readonly string[]): Promise<ExecResult> {
  return runProcess("timeout", ["120", "playwright-cli", ...args], 125_000);
}

/** Closes any open Playwright session sharing `/tmp/pw-profile`, ignoring errors. */
export async function closeBrowser(): Promise<void> {
  await runProcess("timeout", ["30", "playwright-cli", "close"], 35_000);
}

export type EvalResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/**
 * Evaluates JS in the open browser page and recovers UTF-8 JSON via base64 markers so playwright-cli's
 * formatting, snapshot lines and string escaping never corrupt the payload.
 */
export async function pwEval<T>(bodyJs: string): Promise<EvalResult<T>> {
  const expr = [
    "(() => {",
    `const __data = (() => { ${bodyJs} })();`,
    "const __bytes = new TextEncoder().encode(JSON.stringify(__data));",
    'let __bin = "";',
    "for (let i = 0; i < __bytes.length; i += 8192) __bin += String.fromCharCode(...__bytes.subarray(i, i + 8192));",
    'const __p = ["__CRM", "B64__"].join("_");',
    'const __s = ["__CRM", "END__"].join("_");',
    "return __p + btoa(__bin) + __s;",
    "})()",
  ].join("\n");
  const result = await pw(["eval", expr]);
  if (!result.ok) {
    return { ok: false, error: result.timedOut ? "eval timed out" : `eval exit ${String(result.exitCode)}` };
  }
  const match = /__CRM_B64__([A-Za-z0-9+/=]+)__CRM_END__/.exec(result.stdout);
  if (match === null || match[1] === undefined) {
    return { ok: false, error: "eval returned no payload" };
  }
  try {
    const json = Buffer.from(match[1], "base64").toString("utf8");
    // Caller defines the exact shape emitted by its own browser expression.
    const parsed = JSON.parse(json) as T;
    return { ok: true, value: parsed };
  } catch (error) {
    return { ok: false, error: `eval decode failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export type ViewCopyResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly error: string };

export async function makeViewCopy(pngPath: string): Promise<ViewCopyResult> {
  const viewPath = `${pngPath.replace(/\.png$/i, "")}.view.jpg`;
  const result = await runProcess("convert", [pngPath, "-resize", "1400x1400>", "-quality", "75", viewPath], 30_000);
  if (!result.ok) {
    return { ok: false, error: result.timedOut ? "convert timed out" : `convert exit ${String(result.exitCode)}` };
  }
  return { ok: true, path: viewPath };
}

/**
 * A challenge or block page has little text of its own. On a longer page the same words belong to the page itself,
 * for example a quote form's "protected by reCAPTCHA" line or a "verify you are human" field.
 */
const CHALLENGE_TEXT_LIMIT = 1_500;

/** `textLength` is the page's whole visible text length, for callers that pass only a sample of it. */
export function detectBlocked(text: string, title: string, finalUrl: string, textLength: number = text.length): string | null {
  if (/google\.com\/sorry\b/i.test(finalUrl)) return "Google sorry page";
  if (/consent\.google\.com\b/i.test(finalUrl)) return "Google consent wall";
  if (textLength > CHALLENGE_TEXT_LIMIT) return null;
  const sample = `${title}\n${text.slice(0, CHALLENGE_TEXT_LIMIT)}`;
  if (/just a moment|checking your browser|enable javascript and cookies to continue/i.test(sample)) {
    return "Cloudflare / browser challenge";
  }
  if (/attention required!.*cloudflare|sorry, you have been blocked/i.test(sample)) {
    return "Cloudflare block page";
  }
  if (/unusual traffic from your computer|i'm not a robot|verify you are human|complete the security check/i.test(sample)) {
    return "Captcha / human verification";
  }
  if (/access denied/i.test(title)) {
    return "Access denied page";
  }
  return null;
}

export function capOutput(text: string, limit: number = OUTPUT_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

export function printResult(text: string): void {
  const trimmed = capOutput(text.trimEnd(), OUTPUT_LIMIT);
  process.stdout.write(`${trimmed}\n`);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
