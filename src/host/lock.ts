// One-writer lock held by an exclusive transaction on a sidecar SQLite file; the OS drops it when the process dies.
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { errorText } from "../engine/bounds.ts";

/** An exclusive database lock. The open transaction is the lock; there is no stale owner to judge. */
export class ProcessLock {
  readonly path: string;
  readonly #database: DatabaseSync;
  #closed = false;

  constructor(path: string, database: DatabaseSync) {
    this.path = path;
    this.#database = database;
  }

  static async acquire(database: string): Promise<ProcessLock> {
    const path = `${resolve(database)}.lock`;
    let lock: DatabaseSync;
    try {
      lock = new DatabaseSync(path, { timeout: 0 });
    } catch (error) {
      throw new Error(`Could not open the database lock ${path}: ${errorText(error)}`);
    }
    try {
      lock.exec("BEGIN EXCLUSIVE");
      lock.exec("CREATE TABLE IF NOT EXISTS writer_lock (id INTEGER PRIMARY KEY CHECK (id = 1))");
      lock.exec("INSERT OR REPLACE INTO writer_lock (id) VALUES (1)");
    } catch (error) {
      try {
        lock.close();
      } catch {
        // The connection may already be unusable; the lock was never taken.
      }
      if (isBusy(error)) {
        throw new Error(`The database ${database} is already open (lock ${path}): ${errorText(error)}`);
      }
      throw new Error(`Could not take the database lock ${path}: ${errorText(error)}`);
    }
    return new ProcessLock(path, lock);
  }

  async release(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#database.exec("ROLLBACK");
    } catch {
      // The transaction may already be gone; closing still releases the file.
    }
    this.#database.close();
  }
}

/** SQLite's error for a lock another connection holds: `SQLITE_BUSY` or `SQLITE_LOCKED`. */
function isBusy(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("errcode" in error)) return false;
  if (typeof error.errcode !== "number") return false;
  const primary = error.errcode & 0xff;
  return primary === 5 || primary === 6;
}
