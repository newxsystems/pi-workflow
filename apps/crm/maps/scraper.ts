// Runs the Google Maps scraper (gosom/google-maps-scraper) in Docker for one query and returns the places it wrote.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCsv, type CsvRow } from "./csv.ts";

/**
 * `blocked`: Google refused or stalled the scraper, so every lookup pauses.
 * `failed`: our own side failed (no Docker, no image, a bad flag). Nothing pauses; the agents read Google by hand.
 */
export type ScrapeResult =
  | { readonly kind: "ok"; readonly rows: CsvRow[] }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

type ContainerRun =
  | { readonly kind: "spawn-error"; readonly message: string }
  | { readonly kind: "exited"; readonly code: number | null; readonly timedOut: boolean; readonly output: string };

/**
 * The tool's own block signature ("unexpected page type", from gmap-crawler's notes) and Google's refusal pages. A
 * consent page is not here: the tool clicks through it.
 */
const BLOCK_SIGNS = /unexpected page type|captcha|unusual traffic|google\.com\/sorry/i;
/** The tool exits this long after its last result; one place page takes seconds. */
const INACTIVITY = "45s";
/** Enough of the tool's log to find a block sign in one query's run. */
const OUTPUT_LIMIT = 200_000;
const REASON_LIMIT = 400;

export async function scrape(image: string, query: string, timeoutMs: number): Promise<ScrapeResult> {
  return runScraper(image, query, ["-depth", "1"], timeoutMs);
}

/**
 * Fast mode: one keyword around one point, `depth` pages of about 20 places, with no place details. The measured way
 * to move Google's results is the point (`-geo`), not the zoom; `-radius` only stops the tool sorting places out.
 */
export async function scrapeFast(
  image: string,
  keyword: string,
  geo: { readonly lat: number; readonly lng: number },
  depth: number,
  timeoutMs: number,
): Promise<ScrapeResult> {
  const flags = ["-fast-mode", "-geo", `${geo.lat},${geo.lng}`, "-zoom", "16", "-radius", "50000", "-depth", String(depth)];
  return runScraper(image, keyword, flags, timeoutMs);
}

/** The container run every mode shares: one browser, one results file, the same block signs and timeout. */
async function runScraper(image: string, query: string, flags: readonly string[], timeoutMs: number): Promise<ScrapeResult> {
  const dir = await mkdtemp(join(tmpdir(), "crm-gmaps-"));
  try {
    // The container's user may not be the host's user, and it must write the results file here.
    await chmod(dir, 0o777);
    await writeFile(join(dir, "queries.txt"), `${query}\n`);
    const run = await runContainer(image, dir, timeoutMs, flags);
    if (run.kind === "spawn-error") return { kind: "failed", reason: `docker could not start: ${run.message}` };
    const sign = BLOCK_SIGNS.exec(run.output);
    if (sign !== null) return { kind: "blocked", reason: `the scraper's log shows "${sign[0]}"` };
    // A run that outlives its timeout is treated as a stall on Google's side, the cautious reading.
    if (run.timedOut) return { kind: "blocked", reason: `the scraper did not finish in ${String(timeoutMs / 1_000)} s` };
    if (run.code !== 0) return { kind: "failed", reason: `the scraper exited with ${String(run.code)}: ${tail(run.output)}` };
    return { kind: "ok", rows: await readRows(join(dir, "results.csv")) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** One browser (`-c 1`) and the given mode's page flags, as gmap-crawler runs it. */
function runContainer(image: string, dir: string, timeoutMs: number, flags: readonly string[]): Promise<ContainerRun> {
  const name = `crm-gmaps-${randomUUID()}`;
  const args = [
    "run", "--rm", "--pull", "never", "--name", name, "--shm-size", "1g", "-v", `${dir}:/work`, image,
    "-input", "/work/queries.txt", "-results", "/work/results.csv",
    "-c", "1", "-lang", "en", "-exit-on-inactivity", INACTIVITY,
    ...flags,
  ];
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_LIMIT);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      // Stopping the docker client would leave the container running; removing it by name ends both.
      execFile("docker", ["rm", "-f", name], () => undefined);
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ kind: "spawn-error", message: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ kind: "exited", code, timedOut, output });
    });
  });
}

/** No results file means the tool found no place. */
async function readRows(file: string): Promise<CsvRow[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  return parseCsv(text);
}

function tail(text: string): string {
  return text.trim().slice(-REASON_LIMIT).replace(/\s*\n\s*/g, " | ");
}
