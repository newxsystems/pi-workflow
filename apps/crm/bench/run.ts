// One benchmark run: bare leads, one model and effort on its own database, everything kept, then bare leads again.
// node apps/crm/bench/run.ts <name> <provider/model> <effort> [leads at once]; the same command continues a run that was cut off.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { DATA_DIR, RESEARCH_STAGES, TWENTY } from "../config.ts";
import { researchAttempts } from "../settings.ts";
import { loadChannels, loadCompany, loadPeople, loadRows, loadSignals } from "../twenty/load.ts";
import { listOpenLeads } from "../twenty/work-items.ts";

const run = promisify(execFile);
const ROOT = join(import.meta.dirname, "..", "..", "..");
const TWENTY_SCRIPTS = join(ROOT, "..", "twenty", "scripts");
const TWENTY_PROJECT = "twenty-test";
const BENCH_DIR = join(DATA_DIR, "bench");
const BASE_DIR = join(BENCH_DIR, "base");
const LEADS = 10;
const POLL_MS = 15_000;
const RUN_LIMIT_MS = 16 * 60 * 60_000;

const [name = "", model = "", effort = "", atOnce = "5"] = process.argv.slice(2);
if (!/^[a-z0-9.-]+$/.test(name) || model === "" || effort === "" || !/^[1-9]$/.test(atOnce)) {
  throw new Error("usage: run.ts <name> <provider/model> <effort> [leads at once, 1 to 9]");
}
// A reset replaces the whole CRM, so it may only ever reach the local copy.
if (!/^http:\/\/localhost:/.test(TWENTY.appUrl)) throw new Error(`Refusing to reset ${TWENTY.appUrl}: not a local Twenty`);
const dir = join(BENCH_DIR, name);
const database = join(dir, "crm.sqlite");
const index = `${database}.index.sqlite`;

function say(text: string): void {
  console.log(`${new Date().toISOString()} [${name}] ${text}`);
}

async function savedCrm(folder: string): Promise<string> {
  const found = (await readdir(folder).catch(() => [])).find((entry) => entry.startsWith("twenty-backup-"));
  if (found === undefined) throw new Error(`No Twenty backup in ${folder}`);
  return join(folder, found);
}

async function saveCrm(folder: string): Promise<void> {
  await run(join(TWENTY_SCRIPTS, "backup.sh"), [], {
    env: { ...process.env, PROJECT: TWENTY_PROJECT, BACKUP_DIR: folder, RETENTION_DAYS: "3650" },
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function resetCrm(): Promise<void> {
  await run(join(TWENTY_SCRIPTS, "import-server.sh"), [await savedCrm(BASE_DIR), "--project", TWENTY_PROJECT, "--yes"], { maxBuffer: 16 * 1024 * 1024 });
  await checkBare();
}

/** Exactly the ten leads, all open, with nothing researched. */
async function checkBare(): Promise<void> {
  const leads = await listOpenLeads(TWENTY, { stages: RESEARCH_STAGES, maxAttempts: researchAttempts.default }, AbortSignal.timeout(120_000));
  const ids = leads.map((lead) => lead.companyId);
  const all = await TWENTY.listAll("companies", "Company", "id");
  const [rows, signals, channels, people] = await Promise.all(
    ["researchSteps ResearchStep", "researchSignals ResearchSignal", "contactChannels ContactChannel", "people Person"].map((pair) => {
      const [plural = "", type = ""] = pair.split(" ");
      return TWENTY.listAll(plural, type, "id");
    }),
  );
  const extra = [rows, signals, channels, people].reduce((sum, list) => sum + (list?.length ?? 0), 0);
  if (ids.length !== LEADS || all.length !== LEADS || extra !== 0) {
    throw new Error(`Twenty is not bare: ${all.length} companies, ${ids.length} open leads, ${extra} research records`);
  }
  say(`Twenty holds the ${LEADS} bare leads`);
}

type Counts = { readonly total: number; readonly running: number; readonly cost: number; readonly sessions: number };

function counts(): Counts {
  if (!existsSync(index)) return { total: 0, running: 0, cost: 0, sessions: 0 };
  const db = new DatabaseSync(index, { readOnly: true });
  try {
    const row = db.prepare(
      "SELECT count(*) total, coalesce(sum(ended IS NULL), 0) running, coalesce(sum(cost), 0) cost, coalesce(sum(session_count), 0) sessions FROM executions",
    ).get();
    return { total: Number(row?.["total"]), running: Number(row?.["running"]), cost: Number(row?.["cost"]), sessions: Number(row?.["sessions"]) };
  } finally {
    db.close();
  }
}

function serve(): ChildProcess {
  const log = openSync(join(dir, "host.log"), "a");
  return spawn(process.execPath, ["src/cli.ts", "serve", "apps/crm/bench/app.ts"], {
    cwd: ROOT,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      CRM_DATABASE: database,
      BENCH_INPUTS_DIR: join(BENCH_DIR, "inputs"),
      RESEARCH_MODEL: model,
      RESEARCH_THINKING: effort,
      RESEARCH_MAX_ACTIVE: atOnce,
      TWENTY_RATE_PER_MINUTE: "300",
    },
  });
}

async function untilDone(host: ChildProcess): Promise<void> {
  const deadline = Date.now() + RUN_LIMIT_MS;
  let last = "";
  while (Date.now() < deadline) {
    if (host.exitCode !== null || host.signalCode !== null) throw new Error(`The host stopped by itself; see ${join(dir, "host.log")}`);
    const now = counts();
    const text = `${now.total - now.running}/${LEADS} leads ended, ${now.running} running, ${now.sessions} sessions, $${now.cost.toFixed(3)}`;
    if (text !== last) say(text);
    last = text;
    if (now.total === LEADS && now.running === 0) return;
    await sleep(POLL_MS);
  }
  throw new Error("The run took longer than its limit");
}

async function stop(host: ChildProcess): Promise<void> {
  if (host.exitCode !== null || host.signalCode !== null) return;
  const ended = new Promise<void>((resolve) => host.once("exit", () => resolve()));
  host.kill("SIGTERM");
  await ended;
}

/** The final CRM records of every lead as plain JSON, so a report needs no Twenty. */
async function saveLeads(): Promise<void> {
  const ids = (await TWENTY.listAll("companies", "Company", "id")).map((row) => String(row["id"]));
  const leads = [];
  for (const id of ids) {
    leads.push({
      company: await loadCompany(TWENTY, id),
      channels: await loadChannels(TWENTY, id),
      people: await loadPeople(TWENTY, id),
      research: await loadRows(TWENTY, [id]),
      signals: await loadSignals(TWENTY, [id]),
    });
  }
  await writeFile(join(dir, "leads.json"), JSON.stringify(leads, null, 1));
}

if (existsSync(join(dir, "run.json"))) throw new Error(`${name} is already finished; use another name`);
await mkdir(dir, { recursive: true });
if (!existsSync(BASE_DIR)) {
  await checkBare();
  await mkdir(BASE_DIR);
  await saveCrm(BASE_DIR);
}
if (existsSync(database)) say("continuing the run that was cut off");
else await resetCrm();

const started = Date.now();
const host = serve();
const forward = (): void => void host.kill("SIGTERM");
process.once("SIGINT", forward);
process.once("SIGTERM", forward);
try {
  await untilDone(host);
} finally {
  await stop(host);
}
const minutes = (Date.now() - started) / 60_000;
// The keeper reacts to the last writes in the background; its fields belong to the record.
await sleep(60_000);
await saveLeads();
await saveCrm(dir);
const end = counts();
await writeFile(join(dir, "run.json"), JSON.stringify({ name, model, effort, leadsAtOnce: Number(atOnce), started: new Date(started).toISOString(), minutes, ...end }, null, 1));
say(`saved in ${dir} after ${minutes.toFixed(1)} min, $${end.cost.toFixed(3)}`);
await resetCrm();
process.exit(0);
