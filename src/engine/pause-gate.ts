// The gate every tool call of a session passes: it holds a call while the execution is paused, or while the session's
// step has given its slot back, and lets the held calls go when the step works again.
import {
  defineExtension,
  defineSignal,
  hook,
  LiveDoc,
  ToolTask,
  type ConversationId,
  type LiveState,
  type SignalKey,
  type ToolExecutionApi,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { obj } from "@earendil-works/pi-schema";
import { ExecutionPause } from "./pause.ts";
import { SessionDoc } from "./session-doc.ts";
import type { Delivery } from "./signals.ts";

const CallsReleased = defineSignal({ name: "wf.calls-released", version: 1, schema: obj({}) });

/** Selected by every session a step configures; a call that is held uses no slot and survives restarts. */
export const PauseGateExtension = defineExtension({
  name: "wf.pause-gate",
  hooks: [
    hook(ToolTask, {
      beforeTool: async (_call, api, context) => {
        const hold = await callHold(api, context);
        return hold === undefined ? undefined : { sleep: { signals: [hold] } };
      },
    }),
  ],
});

/**
 * The signal a call of this session waits for now, or undefined when it may go on. A hook cannot write, so a held call
 * does not register itself: releaseCalls() finds it in the live document.
 */
export async function callHold(
  api: Pick<ToolExecutionApi, "conversationId" | "snapshot">,
  context: Context,
): Promise<SignalKey<object> | undefined> {
  const session = await api.snapshot(SessionDoc, api.conversationId, context);
  if (session === undefined || session.executionId === 0) return undefined;
  const pause = await api.snapshot(ExecutionPause, String(session.executionId), context);
  if (pause?.paused !== true && session.held !== true) return undefined;
  return CallsReleased.key(releaseKey(session.releases));
}

function releaseKey(releases: number | undefined): string {
  return `go-${releases ?? 0}`;
}

/**
 * The signals that let a session's held calls go. Every unfinished call gets one, not only the parked ones: a call whose
 * hook has just decided to wait is not parked yet, and finds the signal when it is.
 */
export async function releaseCalls(tx: Tx, conversationId: ConversationId): Promise<Delivery[]> {
  const live = await tx.doc(LiveDoc, conversationId);
  const session = await tx.doc(SessionDoc, conversationId);
  const key = releaseKey(session.releases);
  const wake: Delivery[] = [];
  for (const slot of [...(live.tools ?? []), ...(live.nestedTools ?? [])]) {
    if (slot.taskId !== undefined && slot.status !== "done") wake.push({ id: slot.taskId, token: CallsReleased, key });
  }
  if (wake.length > 0) session.releases = (session.releases ?? 0) + 1;
  return wake;
}

type Slot = NonNullable<LiveState["tools"]>[number] | NonNullable<LiveState["nestedTools"]>[number];

/** Whether a paused session has come to rest: no model request or compaction runs, and every started call is held. */
export function isStill(live: Readonly<LiveState>): boolean {
  if (live.generation !== undefined || (live.compactions ?? []).length > 0) return false;
  const nested = live.nestedTools ?? [];
  const parked = (slot: Readonly<Slot>): boolean => slot.status === "sleeping" || slot.status === "waiting";
  const resting = (slot: Readonly<Slot>): boolean => {
    // A call without a task is next in a sequential round; it starts, and is held, only after the one before it.
    if (slot.status === "done" || slot.taskId === undefined || parked(slot)) return true;
    // A running script rests while every call it waits for is held.
    const calls = nested.filter((call) => call.parentTaskId === slot.taskId && call.status !== "done");
    return slot.status === "running" && calls.length > 0 && calls.every(resting);
  };
  const tools = live.tools ?? [];
  // All calls done means the round is ending and the next model request starts now.
  return tools.some((slot) => slot.status !== "done" && slot.taskId !== undefined) && tools.every(resting);
}
