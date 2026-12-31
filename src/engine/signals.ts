// Sending signals from a commit. Durable counts the first signal as a table write, after which another one throws, so
// helpers return the signals they need and the commit sends all of them here, together.
import type { SignalToken, TaskId, Tx } from "@earendil-works/pi-durable";

/** One signal without content: only its arrival matters. */
export type Delivery = { id: TaskId; token: SignalToken<object>; key: string };

/** Sends every signal of one commit. Call it once per commit, after its table reads and before its table writes. */
export async function deliverAll(tx: Tx, deliveries: readonly Delivery[]): Promise<void> {
  await Promise.all(deliveries.map(({ id, token, key }) => tx.signal(id, token, key, {})));
}
