// The durable pause record: whether an execution or a schedule is paused, and which of its tasks wait for the resume.
import {
  defineDocFamily,
  defineSignal,
  type NextTaskState,
  type SessionDocFamilyToken,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { obj } from "@earendil-works/pi-schema";
import type { Delivery } from "./signals.ts";

export type PauseState = {
  paused: boolean;
  /** Grows with each pause, so every pause and resume has its own signal key. */
  n: number;
  /** When the newest pause started, and who asked for it. */
  at: number;
  by: string | null;
  /** The tasks that sleep until this pause ends. */
  waiting: TaskId[];
};

/** What callers see of a pause that is in force. */
export type PauseInfo = { at: number; by: string | null };

function pauseFamily(kind: string): SessionDocFamilyToken<PauseState, PauseState> {
  return defineDocFamily<PauseState, PauseState>({
    kind,
    version: 1,
    scope: "session",
    family: true,
    initial: (seed) => seed,
    // The waiting list grows by one task at a time and is emptied by a resume; a base keeps the stored history short.
    checkpointWhen: (value, _ops, { deltasSinceBase }) => deltasSinceBase > value.waiting.length + 8,
  });
}

/** One record per execution, by the ID of its top-level run: the run, its children and all their sessions read it. */
export const ExecutionPause = pauseFamily("wf.pause");

/** One record per schedule, by its name. */
export const SchedulePause = pauseFamily("wf.schedule-pause");

/** Tells an agent step that waits for its answer that its execution was paused. */
export const PauseRequested = defineSignal({ name: "wf.pause-requested", version: 1, schema: obj({}) });
/** Wakes a task that sleeps until the resume. */
export const Resumed = defineSignal({ name: "wf.resumed", version: 1, schema: obj({}) });

export function noPause(): PauseState {
  return { paused: false, n: 0, at: 0, by: null, waiting: [] };
}

/** The key the pause with number `n` is announced under. */
export function pauseKey(n: number): string {
  return `pause-${n}`;
}

/** The pause record of one execution, inside a commit. */
export function executionPause(tx: Tx, executionId: number): Promise<PauseState> {
  return tx.doc(ExecutionPause, String(executionId), noPause());
}

/** The state that parks a task until the resume. The caller's commit has read the record as paused. */
export function untilResumed<S extends { phase: string }, R extends JsonValue>(
  pause: PauseState,
  id: TaskId,
  checkpoint: S,
): NextTaskState<S, R> {
  if (!pause.waiting.includes(id)) pause.waiting.push(id);
  return { status: "sleeping", checkpoint, signals: [Resumed.key(`resume-${pause.n}`)] };
}

/** Starts a pause in its record; false when it already is paused. */
export function startPause(pause: PauseState, at: number, by: string | null): boolean {
  if (pause.paused) return false;
  pause.paused = true;
  pause.n++;
  pause.at = at;
  pause.by = by;
  return true;
}

/** Ends a pause in its record and returns the signals that wake what waited for it; undefined when it is not paused. */
export function endPause(pause: PauseState): Delivery[] | undefined {
  if (!pause.paused) return undefined;
  const wake = pause.waiting.map((id) => ({ id, token: Resumed, key: `resume-${pause.n}` }));
  pause.paused = false;
  pause.waiting = [];
  return wake;
}

/** The pause as callers see it: null when nothing is paused. */
export function pauseInfo(pause: Readonly<PauseState> | undefined): PauseInfo | null {
  return pause === undefined || !pause.paused ? null : { at: pause.at, by: pause.by };
}
