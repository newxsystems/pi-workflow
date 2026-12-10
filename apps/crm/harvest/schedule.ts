// The harvest schedule: one run per 4-hour UTC slot, and never more than one at a time.
import { defineSchedule } from "../../../src/index.ts";
import { HARVEST_GOAL } from "../config.ts";
import { crmHarvest, harvestKey } from "./workflow.ts";

const SLOT_MS = 4 * 60 * 60_000;

export const harvest = defineSchedule({
  name: "crm-harvest",
  everyMs: 5 * 60_000,
  maxActive: 1,
  poll: ({ now }) => {
    const slot = Math.floor(now / SLOT_MS) * SLOT_MS;
    const slotIso = new Date(slot).toISOString();
    return [
      {
        workflow: crmHarvest,
        key: harvestKey(slotIso),
        input: { slot: slotIso, goal: HARVEST_GOAL, nextRunAt: slot + SLOT_MS },
      },
    ];
  },
});
