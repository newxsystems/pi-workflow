// The execution's append-only event log: one tagged union, data-only entries of kind wf.event.
import type { JsonValue } from "@earendil-works/chord/json";
import { defineEntry, type ConversationId, type Tx } from "@earendil-works/pi-durable";
import type { SnapshotMethod, SnapshotRemovalWhy } from "./snapshots.ts";
import type { OpKind } from "./state.ts";

/** Error details in the log are cut here; full errors stay in the run document and task records. */
export const MAX_EVENT_ERROR_BYTES = 2 * 1024;

export type EventRunStatus = "completed" | "failed" | "cancelled";
export type EventOpStatus = "completed" | "failed" | "aborted" | "orphaned" | "faulted";
export type EventStepStatus = "completed" | "failed";

/** One event: every entry has an execution run, a time and a type; the rest depends on the type. */
export type WorkflowEvent =
  | { at: number; runId: number; type: "run.started" }
  | { at: number; runId: number; type: "run.ended"; status: EventRunStatus; error: string | null }
  | { at: number; runId: number; type: "run.cancel-requested"; by?: string | null }
  | { at: number; runId: number; type: "run.paused"; by: string | null }
  | { at: number; runId: number; type: "run.resumed"; by: string | null }
  | {
      at: number;
      runId: number;
      type: "op.created";
      key: string;
      kind: OpKind | "subagent";
      session: string | null;
      agent: string | null;
    }
  | { at: number; runId: number; type: "op.ended"; key: string; status: EventOpStatus; error: string | null }
  | { at: number; runId: number; type: "step.attempt-failed"; key: string; attempt: number; error: string }
  | { at: number; runId: number; type: "step.ended"; key: string; status: EventStepStatus; error: string | null }
  | { at: number; runId: number; type: "event.delivered"; key: string; by: string | null }
  /** A person's reply that an agent of this run reads; the key is the name of its session. */
  | { at: number; runId: number; type: "message.received"; key: string; by: string }
  | { at: number; runId: number; type: "tag.set"; key: string; value: string }
  | { at: number; runId: number; type: "note"; key: string; data: JsonValue }
  | {
      at: number;
      runId: number;
      type: "reminder.set";
      /** The reminder ID, which is the tool task that set it. */
      key: string;
      session: string;
      dueAt: number;
      /** The agent operation that set it. */
      setBy: string;
    }
  | { at: number; runId: number; type: "reminder.cancelled"; key: string }
  | { at: number; runId: number; type: "reminder.fired"; key: string; turn: string }
  | {
      at: number;
      runId: number;
      type: "snapshot.created";
      workspace: string;
      key: string;
      method: SnapshotMethod;
      bytes: number;
    }
  | {
      at: number;
      runId: number;
      type: "workspace.restored";
      workspace: string;
      from: string;
      sourceRun: number;
      method: SnapshotMethod;
    }
  | { at: number; runId: number; type: "snapshots.removed"; why: SnapshotRemovalWhy; bytes: number };

export const EventEntry = defineEntry<WorkflowEvent>("wf.event");

/** A UTF-8 cut at the event log's error bound, on a character boundary. */
export function clipError(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= MAX_EVENT_ERROR_BYTES) return text;
  let end = MAX_EVENT_ERROR_BYTES;
  // A continuation byte at the cut means the cut is inside a character; drop that whole character.
  for (;;) {
    const byte = bytes[end];
    if (end === 0 || byte === undefined || (byte & 0xc0) !== 0x80) break;
    end--;
  }
  return bytes.subarray(0, end).toString("utf8");
}

/** One operation-ended entry, from the task that ended in its own terminal commit. */
export function opEndedEvent(
  at: number,
  runId: number,
  key: string,
  status: EventOpStatus,
  error: string | null,
): WorkflowEvent {
  return { at, runId, type: "op.ended", key, status, error: error === null ? null : clipError(error) };
}

/** Appends events in the one commit that makes them true; entries carry data only, never model messages. */
export async function appendEvents(
  tx: Tx,
  conversationId: ConversationId,
  events: readonly WorkflowEvent[],
): Promise<void> {
  for (const event of events) await tx.appendEntry(EventEntry, conversationId, { data: event });
}
