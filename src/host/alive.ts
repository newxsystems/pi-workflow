// How long the host was down: a small file beside the database holds the last time the host was known to be alive.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const BEAT_MS = 5_000;

/** The file is no database commit on purpose: an idle host must not make its database grow. */
export class HostAlive {
  readonly #path: string;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(database: string, now: () => number) {
    this.#path = `${resolve(database)}.alive`;
    this.#now = now;
  }

  /** The time of the last beat, or undefined without a readable one. */
  last(): number | undefined {
    try {
      const at = Number(readFileSync(this.#path, "utf8"));
      return Number.isFinite(at) && at > 0 ? at : undefined;
    } catch {
      return undefined;
    }
  }

  start(): void {
    this.#beat();
    this.#timer = setInterval(() => this.#beat(), BEAT_MS);
    this.#timer.unref();
  }

  /** Writes the last beat, so a clean stop is exact. */
  stop(): void {
    if (this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#beat();
  }

  #beat(): void {
    try {
      writeFileSync(this.#path, String(this.#now()));
    } catch {
      // A missed beat only makes the next downtime look longer, which gives agent steps more time, never less.
    }
  }
}

/** The downtime that ended when a host opens at `now`: since the last beat, or since the last open when that is later. */
export function downtime(lastBeat: number | undefined, lastOpen: number | undefined, now: number): number {
  if (lastBeat === undefined) return 0;
  return Math.max(0, now - Math.max(lastBeat, lastOpen ?? 0));
}
