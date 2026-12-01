// The remind, cancel_reminder and list_reminders tools offered only to agents defined with reminders: true.
import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  defineTool,
  type TaskId,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { appendEvents } from "./events.ts";
import {
  emptyReminders,
  ReminderChanged,
  RunReminders,
  type ReminderRecord,
} from "./reminders.ts";
import { sessionOf } from "./session-doc.ts";

/** At most this many reminders of one run may be pending at once. */
export const MAX_PENDING_REMINDERS = 20;
/** At most this many reminders of one run may ever be set. */
export const MAX_TOTAL_REMINDERS = 200;
/** The longest delay a reminder may have: thirty days. */
export const MAX_REMINDER_SECONDS = 2_592_000;
/** The longest note a reminder may carry. */
export const MAX_REMINDER_NOTE = 2_000;

/** An ISO 8601 timestamp that names its offset, so it is the same instant everywhere. */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Where a reminder tool runs: the session, its run, and the agent step that made the call. */
type ReminderScope = {
  session: string;
  runId: TaskId;
  /** The operation key of the agent turn that made the call. */
  step: string;
};

/** The text a reminder tool returns to the model. */
function answer(text: string, isError = false): ToolExecutionResult {
  return isError ? { output: [{ type: "text", text }], isError: true } : { output: [{ type: "text", text }] };
}

async function scopeOf(api: ToolExecutionApi, context: Context): Promise<ReminderScope | undefined> {
  const session = await sessionOf(api, context);
  if (session === undefined || session.session === "" || !Number.isInteger(session.runId) || session.runId <= 0) {
    return undefined;
  }
  return {
    session: session.session,
    // A stored task ID; the session document keeps it as a number.
    runId: session.runId as TaskId,
    step: typeof session.step === "string" ? session.step : "",
  };
}

type DueCheck =
  | { kind: "seconds"; seconds: number; note: string }
  | { kind: "at"; dueAt: number; note: string }
  | { problem: string };

/** Validates remind's arguments and returns the due time, or the problem the model must correct. */
function dueAtOf(args: { inSeconds?: number; at?: string; note?: string }, now: number): DueCheck {
  const note = args.note;
  if (typeof note !== "string" || note.length === 0) return { problem: "remind needs a note of 1 to 2000 characters" };
  if (Array.from(note).length > MAX_REMINDER_NOTE) {
    return { problem: `remind's note must be at most ${MAX_REMINDER_NOTE} characters` };
  }
  const hasSeconds = args.inSeconds !== undefined;
  const hasAt = args.at !== undefined;
  if (hasSeconds === hasAt) return { problem: "remind needs exactly one of inSeconds and at" };
  if (hasSeconds) {
    const seconds = args.inSeconds;
    if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > MAX_REMINDER_SECONDS) {
      return { problem: `remind's inSeconds must be an integer from 1 to ${MAX_REMINDER_SECONDS}` };
    }
    return { kind: "seconds", seconds, note };
  }
  const text = args.at;
  if (typeof text !== "string" || !ISO_WITH_OFFSET.test(text)) {
    return { problem: "remind's at must be an ISO 8601 time with an offset, such as 2026-12-01T09:00:00Z" };
  }
  const dueAt = Date.parse(text);
  if (!Number.isFinite(dueAt)) return { problem: `remind's at is not a valid time: ${text}` };
  if (dueAt < now) return { problem: "remind's at is in the past" };
  if (dueAt > now + MAX_REMINDER_SECONDS * 1_000) return { problem: "remind's at is more than thirty days ahead" };
  return { kind: "at", dueAt, note };
}

/** The model-visible form of one reminder. */
function reminderLine(record: ReminderRecord): string {
  return `reminderId=${record.id} due=${new Date(record.dueAt).toISOString()} note=${record.note}`;
}

const RemindTool = defineTool({
  name: "remind",
  description:
    "Set a reminder for yourself. This tool only sets a reminder: it does not answer the task or end your turn, so " +
    "call finish for that as usual. Give exactly one of inSeconds (1 to 2592000) or at (an ISO 8601 time with an " +
    "offset, not in the past, at most thirty days ahead), and a note of 1 to 2000 characters. You are woken in this " +
    "session at the due time to act on it. Cancel it with cancel_reminder before then if it is no longer needed.",
  parameters: obj({ inSeconds: opt(num()), at: opt(str()), note: opt(str()) }),
  replay: "safe",
  async execute(args, api, context) {
    const scope = await scopeOf(api, context);
    if (scope === undefined) return answer("This tool needs an open agent session.", true);
    // The reminder ID comes from this call's own durable task. A replay after a crash must return the stored reminder
    // even when an `at` time has passed since, before validation could refuse it and invite a second reminder.
    const id = String(api.taskId);
    const runNow = await api.getTask(scope.runId, context);
    if (runNow === undefined) return answer("The session's run does not exist.", true);
    const stored = await api.snapshot(RunReminders, runNow.conversationId, String(scope.runId), context);
    const existing = stored?.reminders[id];
    if (existing !== undefined) {
      return answer(`Reminder already set: ${JSON.stringify({ reminderId: existing.id, at: new Date(existing.dueAt).toISOString() })}`);
    }
    const checked = dueAtOf(args, api.now());
    if ("problem" in checked) return answer(checked.problem, true);
    let problem: string | undefined;
    let record: ReminderRecord | undefined;
    await api.commit(async (tx) => {
      // The run's own end and this write cannot cross: either the end's commit cancels this reminder, or this call
      // sees the ended run and refuses.
      const run = await tx.task(scope.runId);
      if (run === undefined || run.state.status === "terminal" || run.state.status === "completing") {
        problem = "The run already ended; it cannot take a new reminder";
        return;
      }
      const doc = await tx.doc(RunReminders, run.conversationId, String(scope.runId), emptyReminders());
      const mine = doc.reminders[id];
      if (mine !== undefined) {
        record = { ...mine };
        return;
      }
      const all = Object.values(doc.reminders);
      if (all.filter((entry) => entry.status === "pending").length >= MAX_PENDING_REMINDERS) {
        problem = `This run already has ${MAX_PENDING_REMINDERS} pending reminders; cancel one before setting another`;
        return;
      }
      if (all.length >= MAX_TOTAL_REMINDERS) {
        problem = `This run already set ${MAX_TOTAL_REMINDERS} reminders, its lifetime limit`;
        return;
      }
      const setAt = api.now();
      // The signal sits in the run's own task record; the record itself is what the run reads. Signal before entries.
      await tx.signal(scope.runId, ReminderChanged, `set:${id}`, { id });
      const created: ReminderRecord = {
        id,
        session: scope.session,
        note: checked.note,
        setAt,
        // inSeconds counts from this commit; an `at` time that passed during the commit is due at once.
        dueAt: checked.kind === "seconds" ? setAt + checked.seconds * 1_000 : Math.max(checked.dueAt, setAt),
        setBy: scope.step,
        status: "pending",
        turn: null,
        cancelledBy: null,
      };
      doc.reminders[id] = created;
      record = created;
      await appendEvents(tx, run.conversationId, [
        {
          at: setAt,
          runId: Number(scope.runId),
          type: "reminder.set",
          key: id,
          session: scope.session,
          dueAt: created.dueAt,
          setBy: scope.step,
        },
      ]);
    }, context);
    if (problem !== undefined) return answer(problem, true);
    if (record === undefined) return answer("The reminder was not stored; try again.", true);
    return answer(
      `Reminder set: ${JSON.stringify({ reminderId: record.id, at: new Date(record.dueAt).toISOString() })}`,
    );
  },
});

const CancelReminderTool = defineTool({
  name: "cancel_reminder",
  description:
    "Cancel a pending reminder of this session before it fires. Give its reminderId, as remind or list_reminders " +
    "returned it. A reminder that fired or does not exist cannot be cancelled.",
  parameters: obj({ reminderId: opt(str()) }),
  replay: "safe",
  async execute(args, api, context) {
    const scope = await scopeOf(api, context);
    if (scope === undefined) return answer("This tool needs an open agent session.", true);
    const id = args.reminderId;
    if (typeof id !== "string" || id === "") return answer("cancel_reminder needs a reminderId", true);
    let problem: string | undefined;
    let cancelled = false;
    await api.commit(async (tx) => {
      const run = await tx.task(scope.runId);
      if (run === undefined) {
        problem = "The session's run does not exist";
        return;
      }
      const doc = await tx.doc(RunReminders, run.conversationId, String(scope.runId), emptyReminders());
      const record = doc.reminders[id];
      // The same call replayed after its commit but before its result already cancelled the reminder; return that.
      if (record !== undefined && record.status === "cancelled" && record.cancelledBy === String(api.taskId)) {
        cancelled = true;
        return;
      }
      if (run.state.status === "terminal" || run.state.status === "completing") {
        problem = "The run already ended; its reminders cannot change";
        return;
      }
      if (record === undefined || record.session !== scope.session) {
        problem = `No reminder ${id} belongs to this session`;
        return;
      }
      if (record.status === "fired") {
        problem = `Reminder ${id} already fired and cannot be cancelled`;
        return;
      }
      if (record.status === "cancelled") {
        problem = `Reminder ${id} is already cancelled`;
        return;
      }
      await tx.signal(scope.runId, ReminderChanged, `cancel:${id}`, { id });
      record.status = "cancelled";
      record.cancelledBy = String(api.taskId);
      cancelled = true;
      await appendEvents(tx, run.conversationId, [
        { at: api.now(), runId: Number(scope.runId), type: "reminder.cancelled", key: id },
      ]);
    }, context);
    if (problem !== undefined) return answer(problem, true);
    if (!cancelled) return answer(`Reminder ${id} was not pending; it is not cancelled.`, true);
    return answer(`Reminder ${id} cancelled.`);
  },
});

const ListRemindersTool = defineTool({
  name: "list_reminders",
  description: "List the pending reminders this session set, with their reminderId, due time and note.",
  parameters: obj({}),
  replay: "safe",
  async execute(_args, api, context) {
    const scope = await scopeOf(api, context);
    if (scope === undefined) return answer("This tool needs an open agent session.", true);
    const run = await api.getTask(scope.runId, context);
    if (run === undefined) return answer("The session's run does not exist.", true);
    const doc = await api.snapshot(RunReminders, run.conversationId, String(scope.runId), context);
    const rows = Object.values(doc?.reminders ?? {})
      .filter((record) => record.status === "pending" && record.session === scope.session)
      .sort((left, right) => left.dueAt - right.dueAt || left.id.localeCompare(right.id));
    if (rows.length === 0) return answer("No pending reminders in this session.");
    return answer(rows.map(reminderLine).join("\n"));
  },
});

/** The three tools, in the order a reminders agent is offered them. */
export const REMINDER_TOOLS: readonly ToolRegistration[] = [
  RemindTool,
  CancelReminderTool,
  ListRemindersTool,
];

/** The extension a reminders agent's conversation selects. */
export const ReminderExtension = defineExtension({ name: "wf.reminder-tools", tools: [...REMINDER_TOOLS] });
