// The in-process lock around snapshot store changes: captures, restores, branch starts, drops and prunes never overlap.
import type { SnapshotLock } from "../engine/snapshots.ts";

export type { SnapshotLock };

/** Serializes work through one promise chain; a failed job does not stop the next. */
export function createSnapshotLock(): SnapshotLock {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.then(() => undefined, () => undefined);
    return next;
  };
}
