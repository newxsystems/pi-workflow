// What one agent step keeps about its subagents: the places they work in, the calls made so far, and the sessions by name.
import {
  defineDocFamily,
  defineSignal,
  type ConversationId,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import type { Delivery } from "./signals.ts";
import type { SlotState } from "./slots.ts";

export const SUBAGENT_TOOL = "subagent";

/** Marks an agent step as a subagent and says whose. */
export type SubagentOf = {
  /** The parent's agent step, and its operation key. */
  step: TaskId;
  key: string;
  /** How many subagents of the parent may work at once. */
  atOnce: number;
  /** The conversation of the execution, which keeps its events; the step itself must live in the parent's session. */
  records: ConversationId;
};

/**
 * One call of the tool, by its own task. `open` lasts until the subagent's step ends; `asking` while that step waits for a
 * person without a place.
 */
type SubagentCall = { step: TaskId; name: string; open: boolean; asking?: boolean };

export type StepSubagentsState = SlotState & {
  calls: Record<string, SubagentCall>;
  sessions: Record<string, { agent: string; conversationId: ConversationId }>;
  /** Grows with every change between working, asking and none; it names the signal that tells the parent. */
  changes: number;
};

/** One document per parent step, by its task ID. */
export const StepSubagents = defineDocFamily<StepSubagentsState, StepSubagentsState>({
  kind: "wf.step-subagents",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: (value, _ops, { deltasSinceBase }) => deltasSinceBase > Object.keys(value.calls).length + 8,
});

/** Every subagent step of one run, so a reader finds them without looking through the sessions. */
export const RunSubagents = defineDocFamily<{ steps: TaskId[] }, { steps: TaskId[] }>({
  kind: "wf.run-subagents",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: (value, _ops, { deltasSinceBase }) => deltasSinceBase > value.steps.length,
});

/** Tells a parent step what its subagents do now: at least one works, all that are left ask a person, or none is left. */
export const SubagentsChanged = defineSignal({ name: "wf.subagents-changed", version: 1, schema: obj({}) });

export function subagentsKey(changes: number): string {
  return `subagents-${changes}`;
}

/** The subagents of one parent step, inside a commit. */
export function stepSubagents(tx: Tx, step: TaskId): Promise<StepSubagentsState> {
  return tx.doc(StepSubagents, String(step), { holders: [], queue: [], calls: {}, sessions: {}, changes: 0 });
}

export function subagentsDo(subagents: Readonly<StepSubagentsState>): "work" | "ask" | "nothing" {
  const open = Object.values(subagents.calls).filter((call) => call.open);
  if (open.length === 0) return "nothing";
  return open.every((call) => call.asking === true) ? "ask" : "work";
}

/** Closes the call of a subagent step that ends now; after the last one the parent's own time runs again. */
export function subagentEnded(subagents: StepSubagentsState, step: TaskId, parent: TaskId): Delivery[] {
  return changeCall(subagents, step, parent, (call) => {
    call.open = false;
  });
}

/** Notes that a subagent step now waits for a person, or no longer does. */
export function subagentAsks(subagents: StepSubagentsState, step: TaskId, parent: TaskId, asking: boolean): Delivery[] {
  return changeCall(subagents, step, parent, (call) => {
    call.asking = asking;
  });
}

function changeCall(
  subagents: StepSubagentsState,
  step: TaskId,
  parent: TaskId,
  change: (call: SubagentCall) => void,
): Delivery[] {
  const call = Object.values(subagents.calls).find((candidate) => candidate.step === step);
  if (call === undefined || !call.open) return [];
  const before = subagentsDo(subagents);
  change(call);
  return subagentsDo(subagents) === before ? [] : [subagentsChanged(subagents, parent)];
}

/** Counts a change in what the subagents do, and returns the signal for the parent step. */
export function subagentsChanged(subagents: StepSubagentsState, step: TaskId): Delivery {
  subagents.changes++;
  return { id: step, token: SubagentsChanged, key: subagentsKey(subagents.changes) };
}
