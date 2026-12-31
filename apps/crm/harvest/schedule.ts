// The harvest schedule: one run per slot of `harvest.every-hours`, and never more than one at a time.
import { defineSchedule } from "../../../src/index.ts";
import { harvestEveryHours, harvestGoal } from "../settings.ts";
import { crmHarvest, harvestKey } from "./workflow.ts";

export const harvest = defineSchedule({
  name: "crm-harvest",
  // Only a look whether a new slot has begun.
  everyMs: 5 * 60_000,
  maxActive: 1,
  poll: ({ now }) => {
    const slotMs = harvestEveryHours.get() * 60 * 60_000;
    const slot = Math.floor(now / slotMs) * slotMs;
    const slotIso = new Date(slot).toISOString();
    return [
      {
        workflow: crmHarvest,
        key: harvestKey(slotIso),
        input: { slot: slotIso, goal: harvestGoal.get(), nextRunAt: slot + slotMs },
      },
    ];
  },
});
