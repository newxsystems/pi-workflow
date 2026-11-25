// The stable random id of this Durable database, kept in a session document so a moved file keeps it.
import { defineDoc } from "@earendil-works/pi-durable";

export type DatabaseIdState = { id: string };

/** One session-wide document; the index compares it with the id it was built for. */
export const DatabaseId = defineDoc<DatabaseIdState>({
  kind: "wf.database-id",
  version: 1,
  scope: "session",
  initial: () => ({ id: "" }),
  checkpointWhen: () => false,
});
