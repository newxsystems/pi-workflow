// One scheduled poll for the messages that are due: up to maxActive leads at once, one message per lead at a time.
import { defineSchedule } from "../../../src/index.ts";
import { TWENTY } from "../config.ts";
import { outreachOn, writeActive, writeEveryMs } from "../settings.ts";
import { listOpenWrites } from "./write-data.ts";
import { outreachWrite } from "./write.ts";

export const writeIntake = defineSchedule({
  name: "outreach-write",
  // A person who paused it wants no messages sent: no agent lifts that.
  peopleOnly: true,
  everyMs: writeEveryMs,
  timeoutMs: 120_000,
  maxActive: writeActive,
  groupLimit: 1,
  poll: async ({ signal }) => {
    if (!outreachOn.get()) return [];
    const writes = await listOpenWrites(TWENTY, signal);
    return writes.map((write) => ({
      workflow: outreachWrite,
      key: `write:${write.companyId}:${write.kind}:${write.personId ?? (write.kind === "form" ? "form" : "inbox")}:${write.life}:${write.messageNumber}:${write.attempt}`,
      input: {
        companyId: write.companyId,
        kind: write.kind,
        ...(write.personId === null ? {} : { personId: write.personId }),
        messageNumber: write.messageNumber,
        life: write.life,
      },
      group: write.companyId,
      tags: { company: write.companyId, lead: `writing: ${write.companyName}` },
    }));
  },
});
