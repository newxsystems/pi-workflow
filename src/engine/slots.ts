// Durable, first-come-first-served agent slots shared by every run in one database.
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import { defineDoc, defineSignal } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";

/** How often a queued turn rechecks the queue when no release signal arrives. */
export const SLOT_RECHECK_MS = 1_000;

export type SlotState = {
  holders: TaskId[];
  queue: { id: TaskId; key: string }[];
};

/** Session-scoped, so the limit is global for this database. */
export const Slots = defineDoc<SlotState>({
  kind: "wf.slots",
  version: 1,
  scope: "session",
  initial: () => ({ holders: [], queue: [] }),
  checkpointWhen: () => false,
});

export const SlotFree = defineSignal({ name: "wf.slot-free", version: 1, schema: obj({}) });

/** The current host's agent limit and its fresh id, written by openHost before scheduling resumes. */
export type HostLimitsState = { agents: number; hostId: string; databaseId: string };

export const HostLimits = defineDoc<HostLimitsState>({
  kind: "wf.host-limits",
  version: 1,
  scope: "session",
  initial: () => ({ agents: 1, hostId: "", databaseId: "" }),
  checkpointWhen: () => false,
});

/** Drops this task from the holders and wakes the next live queued turn. Runs in the ending commit. */
export async function releaseSlot(tx: Tx, id: TaskId): Promise<void> {
  const slots = await tx.doc(Slots);
  const holders: TaskId[] = [];
  for (const holder of slots.holders) {
    if (holder === id) continue;
    // A holder that ended without releasing is dropped here too.
    const record = await tx.task(holder);
    if (record !== undefined && record.state.status !== "terminal") holders.push(holder);
  }
  const queue = slots.queue.filter((entry) => entry.id !== id);
  let wake: { id: TaskId; key: string } | undefined;
  for (const entry of queue) {
    const record = await tx.task(entry.id);
    if (record !== undefined && record.state.status !== "terminal") {
      wake = entry;
      break;
    }
  }
  if (wake !== undefined) await tx.signal(wake.id, SlotFree, wake.key, {});
  slots.holders = holders;
  // The woken turn keeps its place: it removes itself when its acquire sees a free slot.
  slots.queue = queue;
}
