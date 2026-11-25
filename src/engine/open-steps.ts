// The durable map of open agent steps and their schemas, so a restarted host declares finish for each before it resumes.
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, type TaskId, type Tx } from "@earendil-works/pi-durable";

/** One open agent step: the schema its conversation's finish tool must be declared with. */
export type OpenStep = { schema: JsonValue };
export type OpenStepsState = { steps: Record<string, OpenStep> };

/** Session-scoped, so one read at open finds every open step in the database. */
export const OpenSteps = defineDoc<OpenStepsState>({
  kind: "wf.open-steps",
  version: 1,
  scope: "session",
  initial: () => ({ steps: {} }),
  checkpointWhen: () => false,
});

/** The map key of one agent step: its Durable task ID. */
export function openStepKey(id: TaskId): string {
  return String(id);
}

/** Writes an open step in the same commit that configures its conversation. */
export async function rememberOpenStep(tx: Tx, id: TaskId, schema: JsonValue): Promise<void> {
  const doc = await tx.doc(OpenSteps);
  doc.steps[openStepKey(id)] = { schema };
}

/** Removes an open step in the commit that ends it, whatever its outcome. */
export async function forgetOpenStep(tx: Tx, id: TaskId): Promise<void> {
  const doc = await tx.doc(OpenSteps);
  delete doc.steps[openStepKey(id)];
}
