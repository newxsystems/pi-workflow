// Delivery order (I4): stored order first, then new outcomes by end time and task id.
import type { TaskId } from "@earendil-works/pi-durable";

export type OrderedOutcome = {
  key: string;
  endedAt: number;
  taskId: TaskId | undefined;
};

/** The next outcome to deliver, or undefined when nothing observed so far can be delivered. */
export function nextOutcome<T extends OrderedOutcome>(
  order: readonly string[],
  delivered: ReadonlySet<string>,
  waiting: ReadonlySet<string>,
  outcomes: ReadonlyMap<string, T>,
): T | undefined {
  for (const key of order) {
    if (delivered.has(key) || !waiting.has(key)) continue;
    const outcome = outcomes.get(key);
    if (outcome !== undefined) return outcome;
  }
  const stored = new Set(order);
  const fresh: T[] = [];
  for (const [key, outcome] of outcomes) {
    if (delivered.has(key) || stored.has(key) || !waiting.has(key)) continue;
    fresh.push(outcome);
  }
  fresh.sort(compareOutcomes);
  return fresh[0];
}

function compareOutcomes(left: OrderedOutcome, right: OrderedOutcome): number {
  if (left.endedAt !== right.endedAt) return left.endedAt - right.endedAt;
  const leftId = left.taskId ?? Number.MAX_SAFE_INTEGER;
  const rightId = right.taskId ?? Number.MAX_SAFE_INTEGER;
  if (leftId !== rightId) return leftId - rightId;
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}
