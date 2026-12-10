// One harvest run: submit earlier leftovers, one long agent turn, then submit whatever this run accepted.
import { int, obj, oneOf, str, type Static } from "@earendil-works/pi-schema";
import { defineWorkflow, StepFailed } from "../../../src/index.ts";
import { TWENTY } from "../config.ts";
import { submitAccepted } from "./create.ts";
import { runCounts } from "./db.ts";

export const HarvestInput = obj({
  slot: str(),
  goal: int({ minimum: 1 }),
  nextRunAt: int(),
});

/** What the harvester answers: how the turn ended, the run's count as it last read it, and one or two sentences. */
const HarvestAnswer = obj({
  outcome: oneOf(["done", "sleeping", "abandoned"]),
  accepted: int({ minimum: 0 }),
  note: str({ maxLength: 600 }),
});

/** The run key of one 4-hour slot: the schedule's key, and the tag its tools read. */
export function harvestKey(slot: string): string {
  return `harvest:${slot}`;
}

export const crmHarvest = defineWorkflow({
  name: "crm-harvest",
  version: 1,
  input: HarvestInput,
  async run(ctx, input) {
    const runKey = harvestKey(input.slot);
    // A failed or cancelled run leaves accepted places behind; the next run creates them before it starts.
    await ctx.step("leftovers", () => submitAccepted(TWENTY, undefined));
    // The clock is read once and stored, so a replay computes the same timeout instead of reading a new one.
    const startedAt = await ctx.step("clock", () => Date.now());
    const nextRun = new Date(input.nextRunAt).toISOString();
    let answer: Static<typeof HarvestAnswer> | undefined;
    let failure = "";
    try {
      answer = await ctx.agent("harvest", {
        agent: "harvester",
        session: "harvester",
        // The agent's instructions carry the whole prompt; this is the run's mission line.
        prompt: `Run ${runKey}: find ${String(input.goal)} new leads before the next run at ${nextRun}. Start with harvest_status.`,
        schema: HarvestAnswer,
        tags: { harvest: runKey, goal: String(input.goal), next: String(input.nextRunAt) },
        // The turn may work until the next slot starts; reminder turns then continue the same session (MR rule 9).
        timeoutMs: Math.max(1_000, input.nextRunAt - startedAt),
      });
    } catch (error) {
      // A failed or timed-out turn still gets its accepted places submitted; the run tells why it was abandoned.
      if (!(error instanceof StepFailed)) throw error;
      failure = error.message;
    }
    const submitted = await ctx.step("submit", async () => {
      const created = await submitAccepted(TWENTY, runKey);
      return { ...created, ...runCounts(runKey) };
    });
    return {
      outcome: answer?.outcome ?? "abandoned",
      // The database, not the model, says how many leads this run made:
      // submitted after the final step, accepted only if the step could not create them.
      accepted: submitted.accepted + submitted.submitted,
      note: answer?.note ?? failure,
      submitted: { created: submitted.created, duplicates: submitted.duplicates },
    };
  },
});
