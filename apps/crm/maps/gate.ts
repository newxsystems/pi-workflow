// One Google Maps job at a time for the whole host, paced by a random gap, an hourly page budget and a pause after a block.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Inside gmap-crawler's 80–120 page loads an hour, which ran without a block. It was 60 to leave room for the research,
 * which uses the same address; owner decision 2026-12-07: 100, since 60 ran with no block and held every lead's
 * lookup for up to 20 minutes.
 */
const LOADS_PER_HOUR = 100;
const HOUR_MS = 60 * 60_000;
/** A random gap between jobs, so requests do not arrive on a beat. */
const GAP_MIN_MS = 20_000;
const GAP_MAX_MS = 60_000;
/**
 * A lookup that would wait longer in all, its time in the queue included, gives up: its research type runs without
 * Google instead of holding the lead.
 */
const MAX_WAIT_MS = 20 * 60_000;
/**
 * The longest a lookup waits for the hourly budget. It waits at the head of the queue, so every lookup behind it waits
 * too; owner decision 2026-12-08: one minute, since waiting up to the 20 minutes above held every lead at once.
 */
const MAX_BUDGET_WAIT_MS = 60_000;
/** gmap-crawler's backoff after a block: 6 hours, then 24, then 72, and no retry in between. */
const BACKOFF_HOURS = [6, 24, 72] as const;

type PauseState = { readonly until: number; readonly strikes: number; readonly reason: string };

/** What a job reports: its value, the Google pages it loaded, and why Google refused it, when it did. */
export type JobOutcome<T> = { readonly value: T; readonly loads: number; readonly blocked: string | null };

export type GateResult<T> =
  | { readonly kind: "ran"; readonly value: T }
  | { readonly kind: "paused"; readonly reason: string };

export class MapsGate {
  readonly #stateFile: string;
  #queue: Promise<unknown> = Promise.resolve();
  #state: PauseState | null = null;
  #lastEnd = 0;
  #gapMs = GAP_MIN_MS;
  #loads: { readonly at: number; readonly loads: number }[] = [];

  constructor(stateFile: string) {
    this.#stateFile = stateFile;
  }

  /** Runs the job after every earlier one, or says why it did not run. `expectedLoads` is checked against the budget. */
  run<T>(expectedLoads: number, job: () => Promise<JobOutcome<T>>): Promise<GateResult<T>> {
    const queuedAt = Date.now();
    const turn = this.#queue.then(() => this.#runInTurn(queuedAt, expectedLoads, job));
    // A job that throws must not stop the jobs queued behind it.
    this.#queue = turn.catch(() => undefined);
    return turn;
  }

  async #runInTurn<T>(queuedAt: number, expectedLoads: number, job: () => Promise<JobOutcome<T>>): Promise<GateResult<T>> {
    const state = await this.#readState();
    if (state.until > Date.now()) return { kind: "paused", reason: pausedReason(state) };
    const now = Date.now();
    const budgetWait = this.#budgetWait(now, expectedLoads);
    const wait = Math.max(this.#lastEnd + this.#gapMs - now, budgetWait, 0);
    if (budgetWait > MAX_BUDGET_WAIT_MS || now - queuedAt + wait > MAX_WAIT_MS) {
      return { kind: "paused", reason: "the hourly Google Maps budget is used up; this lookup was skipped" };
    }
    if (wait > 0) await sleep(wait);
    let outcome: JobOutcome<T>;
    try {
      outcome = await job();
    } finally {
      this.#lastEnd = Date.now();
      this.#gapMs = GAP_MIN_MS + Math.random() * (GAP_MAX_MS - GAP_MIN_MS);
    }
    this.#loads.push({ at: this.#lastEnd, loads: outcome.loads });
    if (outcome.blocked !== null) {
      const strikes = state.strikes + 1;
      const hours = BACKOFF_HOURS[Math.min(strikes, BACKOFF_HOURS.length) - 1] ?? BACKOFF_HOURS[0];
      const paused: PauseState = { until: this.#lastEnd + hours * HOUR_MS, strikes, reason: outcome.blocked };
      await this.#writeState(paused);
      return { kind: "paused", reason: pausedReason(paused) };
    }
    // A clean run after a pause starts the backoff over.
    if (state.strikes > 0) await this.#writeState({ until: 0, strikes: 0, reason: "" });
    return { kind: "ran", value: outcome.value };
  }

  /** How long until the last hour's loads leave room for this job; a job larger than the budget waits for all of them. */
  #budgetWait(now: number, expectedLoads: number): number {
    this.#loads = this.#loads.filter((entry) => entry.at > now - HOUR_MS);
    let used = this.#loads.reduce((sum, entry) => sum + entry.loads, 0);
    if (used + expectedLoads <= LOADS_PER_HOUR) return 0;
    for (const entry of this.#loads) {
      used -= entry.loads;
      if (used + expectedLoads <= LOADS_PER_HOUR || used === 0) return entry.at + HOUR_MS - now;
    }
    return 0;
  }

  async #readState(): Promise<PauseState> {
    if (this.#state !== null) return this.#state;
    let state: PauseState = { until: 0, strikes: 0, reason: "" };
    try {
      // Written by #writeState with this shape; the field checks below cover a hand-edited file.
      const parsed = JSON.parse(await readFile(this.#stateFile, "utf8")) as Partial<PauseState>;
      if (typeof parsed.until === "number" && typeof parsed.strikes === "number") {
        state = { until: parsed.until, strikes: parsed.strikes, reason: typeof parsed.reason === "string" ? parsed.reason : "" };
      }
    } catch {
      // No file yet: no pause.
    }
    this.#state = state;
    return state;
  }

  async #writeState(state: PauseState): Promise<void> {
    this.#state = state;
    await mkdir(dirname(this.#stateFile), { recursive: true });
    await writeFile(this.#stateFile, `${JSON.stringify(state)}\n`);
  }
}

function pausedReason(state: PauseState): string {
  return `Google Maps lookups are paused until ${new Date(state.until).toISOString()} because ${state.reason}`;
}
