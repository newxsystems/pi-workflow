// The signals one research run created or retracted: a durable document, plus this process's index for host steps.
import type { Context } from "@earendil-works/chord/context";
import { defineDocFamily, type ToolExecutionApi } from "@earendil-works/pi-durable";

/** Signal ids by run: created once by that run, retracted by it since. */
export type SignalRunState = {
  created: Record<string, true>;
  retracted: Record<string, true>;
};

/** The same record as this process knows it, for host steps that cannot read a durable document. */
export type SignalRunEntry = {
  readonly created: Set<string>;
  readonly retracted: Set<string>;
};

const RUN_LIMIT = 500;
const runIndex = new Map<number, SignalRunEntry>();

function entryOf(runId: number): SignalRunEntry {
  const known = runIndex.get(runId);
  if (known !== undefined) {
    // Refresh insertion order, so the least recently touched run is the one dropped.
    runIndex.delete(runId);
    runIndex.set(runId, known);
    return known;
  }
  const entry: SignalRunEntry = { created: new Set(), retracted: new Set() };
  runIndex.set(runId, entry);
  while (runIndex.size > RUN_LIMIT) {
    const oldest = runIndex.keys().next().value;
    if (oldest === undefined) break;
    runIndex.delete(oldest);
  }
  return entry;
}

/** The signals this run created and retracted: undefined when it recorded none, also after a host restart. */
export function signalRunIndex(runId: number): SignalRunEntry | undefined {
  const entry = runIndex.get(runId);
  return entry === undefined || entry.created.size === 0 ? undefined : entry;
}

function emptySignalRun(): SignalRunState {
  return { created: {}, retracted: {} };
}

/** One document per run id, keyed outside any conversation: a restarted host reads what the run already did. */
export const SignalRunDoc = defineDocFamily<SignalRunState, SignalRunState>({
  kind: "crm.signal-run",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

export async function signalRunOf(
  api: ToolExecutionApi,
  runId: number,
  context: Context,
): Promise<Readonly<SignalRunState>> {
  return (await api.snapshot(SignalRunDoc, String(runId), context)) ?? emptySignalRun();
}

/** One committed change to the run's record: a created, retracted or restored signal id. */
export async function rememberSignal(
  api: ToolExecutionApi,
  runId: number,
  change: { readonly created?: string; readonly retracted?: string; readonly restored?: string },
  context: Context,
): Promise<void> {
  const entry = entryOf(runId);
  if (change.created !== undefined) entry.created.add(change.created);
  if (change.retracted !== undefined) entry.retracted.add(change.retracted);
  if (change.restored !== undefined) {
    entry.retracted.delete(change.restored);
    entry.created.add(change.restored);
  }
  await api.commit(async (tx) => {
    const doc = await tx.doc(SignalRunDoc, String(runId), emptySignalRun());
    if (change.created !== undefined) doc.created[change.created] = true;
    if (change.retracted !== undefined) doc.retracted[change.retracted] = true;
    if (change.restored !== undefined) {
      delete doc.retracted[change.restored];
      doc.created[change.restored] = true;
    }
  }, context);
}
