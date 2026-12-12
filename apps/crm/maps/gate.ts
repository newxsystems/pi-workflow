// One Google Maps job at a time for the whole host, paced by a random gap; research also has an hourly budget and a block pause.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { GMAPS_STATE_FILE } from "../config.ts";

/**
 * Research's own page loads an hour; the harvest's do not count. Owner decision 2026-12-12: 200 (was 100, counting the
 * harvest's too), since two days of about 200 harvest loads an hour plus research's met no block, and the harvest's
 * loads used up the budget right when research of its leads began.
 */
const LOADS_PER_HOUR = 200;
const HOUR_MS = 60 * 60_000;
/** A random gap between jobs, so requests do not arrive on a beat. Owner decision 2026-12-12: 8–12 s (was 15–20 s). */
const GAP_MIN_MS = 8_000;
const GAP_MAX_MS = 12_000;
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

/** One research job's share of the hourly budget, as a time it ended and the Google pages it loaded. */
type Load = { readonly at: number; readonly loads: number };

/** What a job reports: its value, the Google pages it loaded, and why Google refused it, when it did. */
export type JobOutcome<T> = { readonly value: T; readonly loads: number; readonly blocked: string | null };

export type GateResult<T> =
  | { readonly kind: "ran"; readonly value: T }
  | { readonly kind: "paused"; readonly reason: string }
  /** A block met by an unlimited job: the pause is set for research, but the job itself is told it was limited. */
  | { readonly kind: "limited"; readonly reason: string };

export type GateOptions = {
  /**
   * The harvest's searches: they queue and wait the random gap only. They ignore a pause and the research budget, and
   * their loads do not count in it; a block they meet still sets the pause for research.
   */
  readonly unlimited?: boolean;
};

export class MapsGate {
  readonly #stateFile: string;
  #queue: Promise<unknown> = Promise.resolve();
  #state: PauseState | null = null;
  #lastEnd = 0;
  #gapMs = GAP_MIN_MS;
  #loads: Load[] = [];

  constructor(stateFile: string) {
    this.#stateFile = stateFile;
  }

  /**
   * Runs the job after every earlier one, or says why it did not run. `expectedLoads` is checked against the research
   * budget unless the job is unlimited.
   */
  run<T>(expectedLoads: number, job: () => Promise<JobOutcome<T>>, options: GateOptions = {}): Promise<GateResult<T>> {
    const queuedAt = Date.now();
    const turn = this.#queue.then(() => this.#runInTurn(queuedAt, expectedLoads, job, options));
    // A job that throws must not stop the jobs queued behind it.
    this.#queue = turn.catch(() => undefined);
    return turn;
  }

  async #runInTurn<T>(
    queuedAt: number,
    expectedLoads: number,
    job: () => Promise<JobOutcome<T>>,
    options: GateOptions,
  ): Promise<GateResult<T>> {
    const unlimited = options.unlimited === true;
    const state = await this.#readState();
    // An unlimited job still reads the state for its block strikes and the clean-run reset, but a pause does not stop it.
    if (!unlimited && state.until > Date.now()) return { kind: "paused", reason: pausedReason(state) };
    const now = Date.now();
    const budgetWait = unlimited ? 0 : this.#budgetWait(now, expectedLoads);
    const wait = Math.max(this.#lastEnd + this.#gapMs - now, budgetWait, 0);
    if (!unlimited && (budgetWait > MAX_BUDGET_WAIT_MS || now - queuedAt + wait > MAX_WAIT_MS)) {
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
    if (!unlimited) this.#loads.push({ at: this.#lastEnd, loads: outcome.loads });
    if (outcome.blocked !== null) {
      const strikes = state.strikes + 1;
      const hours = BACKOFF_HOURS[Math.min(strikes, BACKOFF_HOURS.length) - 1] ?? BACKOFF_HOURS[0];
      const paused: PauseState = { until: this.#lastEnd + hours * HOUR_MS, strikes, reason: outcome.blocked };
      await this.#writeState(paused);
      return unlimited ? { kind: "limited", reason: outcome.blocked } : { kind: "paused", reason: pausedReason(paused) };
    }
    // Only a job that loaded pages and was not blocked says Google answers again; one that loaded nothing says nothing.
    if (outcome.loads > 0 && state.strikes > 0) await this.#writeState({ until: 0, strikes: 0, reason: "" });
    return { kind: "ran", value: outcome.value };
  }

  /** How long until the last hour's loads leave room for this job; a job larger than the budget waits for all of them. */
  #budgetWait(now: number, expectedLoads: number): number {
    const loads = this.#hourLoads(now);
    let used = loads.reduce((sum, entry) => sum + entry.loads, 0);
    if (used + expectedLoads <= LOADS_PER_HOUR) return 0;
    for (const entry of loads) {
      used -= entry.loads;
      if (used + expectedLoads <= LOADS_PER_HOUR || used === 0) return entry.at + HOUR_MS - now;
    }
    return 0;
  }

  /** The loads of the last hour, with older ones dropped. */
  #hourLoads(now: number): readonly Load[] {
    this.#loads = this.#loads.filter((entry) => entry.at > now - HOUR_MS);
    return this.#loads;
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

/** One gate for the whole host: research and harvest share its IP and pace; any block the gate meets sets the research pause. */
export const mapsGate = new MapsGate(GMAPS_STATE_FILE);
