// The durable per-run reminder record, its wake signal, and the reminder turn's prompt and answer shape.
import { defineDocFamily, defineSignal } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { WorkflowEvent } from "./events.ts";

/** One reminder of one run. The id is the tool task that set it, so a replayed call finds its own record. */
export type ReminderRecord = {
  id: string;
  /** The session that set it and whose agent acts on it. */
  session: string;
  note: string;
  setAt: number;
  dueAt: number;
  /** The agent operation key of the turn that set it. */
  setBy: string;
  status: "pending" | "fired" | "cancelled";
  /** The agent operation key of its reminder turn, once fired. */
  turn: string | null;
  /** The tool task that cancelled it, so a replayed cancel returns its own success; null otherwise. */
  cancelledBy: string | null;
};

export type RemindersState = { reminders: Record<string, ReminderRecord> };

/** A fresh run has no reminders. */
export function emptyReminders(): RemindersState {
  return { reminders: {} };
}

/** One document per run, in the execution's conversation; a new run (a branch included) starts with none. */
export const RunReminders = defineDocFamily<RemindersState, RemindersState>({
  kind: "wf.reminders",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

/** Sent to the run by a reminder tool, in the commit that writes the record. */
export const ReminderChanged = defineSignal({
  name: "wf.reminder-changed",
  version: 1,
  schema: obj({ id: str() }),
});

/** The reserved key of a reminder's durable sleep; the run owns a timer task under it. */
export function reminderWaitKey(id: string): string {
  return `wf:reminder:${id}:wait`;
}

/** The reserved key of a reminder's turn, an agent operation of the run. */
export function reminderTurnKey(id: string): string {
  return `wf:reminder:${id}`;
}

/** Whether an operation key belongs to the reminder machinery and never to workflow code. */
export function isReminderKey(key: string): boolean {
  return key.startsWith("wf:reminder:");
}

/** The answer schema of every reminder turn. */
export const ReminderAnswer = obj({ summary: str() });

/**
 * The prompt of a reminder turn: when it was set, what the clock says now, and the note. It names the answer shape,
 * because the session's earlier steps finished with their own schema and the model tends to repeat that one.
 */
export function reminderPrompt(record: ReminderRecord, now: number): string {
  return (
    `Reminder you set at ${clock(record.setAt)} (now ${clock(now)}): ${record.note}\n\n` +
    `Act on it now. When you are done, call finish with {"summary": "<what you did>"}: this turn's answer has only a ` +
    `summary field, whatever shape earlier answers in this session had. Use remind only to set a new reminder; it ` +
    `does not answer or end this turn.`
  );
}

/** A clock time in UTC, HH:MM; the record keeps epoch milliseconds. */
function clock(at: number): string {
  return new Date(at).toISOString().slice(11, 16);
}

/** Marks every pending reminder cancelled; the events belong in the commit that ends the run. */
export function cancelPendingReminders(
  state: RemindersState,
  runId: number,
  at: number,
): WorkflowEvent[] {
  const events: WorkflowEvent[] = [];
  for (const record of Object.values(state.reminders)) {
    if (record.status !== "pending") continue;
    record.status = "cancelled";
    events.push({ at, runId, type: "reminder.cancelled", key: record.id });
  }
  return events;
}
