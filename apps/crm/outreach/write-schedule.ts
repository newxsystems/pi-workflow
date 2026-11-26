// One scheduled poll for the next message that is due; one writer and one reviewer at a time.
import { defineSchedule } from "../../../src/index.ts";
import { TWENTY } from "../config.ts";
import { listOpenWrites } from "./write-data.ts";
import { outreachWrite } from "./write.ts";

export const writeIntake = defineSchedule({
  name: "outreach-write",
  everyMs: 60_000,
  timeoutMs: 120_000,
  maxActive: 1,
  groupLimit: 1,
  poll: async ({ signal }) => {
    const writes = await listOpenWrites(TWENTY, signal);
    return writes.map((write) => ({
      workflow: outreachWrite,
      key: `write:${write.companyId}:${write.kind}:${write.personId ?? "form"}:${write.life}:${write.messageNumber}:${write.attempt}`,
      input: {
        companyId: write.companyId,
        kind: write.kind,
        ...(write.personId === null ? {} : { personId: write.personId }),
        messageNumber: write.messageNumber,
        life: write.life,
      },
      group: "write",
      tags: { company: write.companyId, lead: write.companyName },
    }));
  },
});
