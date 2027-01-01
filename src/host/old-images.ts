// Images of ended runs: what agents looked at takes most of the database, so it goes two weeks after the run. Everything else stays.
import { setImmediate as nextTurn } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";
import type { SqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite";

const DAY_MS = 24 * 60 * 60_000;
const KEEP_DAYS = 14;
const SAVE_EVERY = 100;
const PLACEHOLDER = { type: "text", text: `[There was an image here. Images are removed ${KEEP_DAYS} days after a run ends.]` };

/** The images of all runs that ended up to this time are gone. */
const OldImages = defineDoc<{ through: number }>({
  kind: "wf.old-images",
  version: 1,
  scope: "session",
  initial: () => ({ through: 0 }),
  checkpointWhen: () => true,
});

export type OldImagesPruner = { start(): void; close(): Promise<void> };

/**
 * Durable has no call that changes an entry, so this writes to its tables (`tasks`, `conversations`, `entries` of schema 1.6.0) on its own
 * connection, where every operation waits for the commits before it. Only entries of runs that ended are touched, one at a time.
 */
export function oldImagesPruner(db: SqliteDatabase, harness: Harness, now: () => number, report: (error: unknown) => void): OldImagesPruner {
  let closed = false;
  let running: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;

  const prune = async (): Promise<void> => {
    const through = (await harness.snapshot(OldImages, BACKGROUND_CONTEXT))?.through ?? 0;
    const cutoff = now() - KEEP_DAYS * DAY_MS;
    const ended = [...await lastUses()].filter(([, at]) => at > through && at <= cutoff).sort((left, right) => left[1] - right[1]);
    for (const [index, [home, at]] of ended.entries()) {
      await pruneRun(home);
      if (closed) return;
      if (index % SAVE_EVERY === SAVE_EVERY - 1) await save(at - 1); // others may have ended in the same millisecond
    }
    if (ended.length > 0) await save(cutoff);
  };

  /** When the sessions of each top-level run were last in use, by its conversation; Infinity while they still are. */
  const lastUses = async (): Promise<Map<number, number>> => {
    // A top-level run and all its children share one conversation, which owns their sessions.
    const runs = await db.all<{ home: number; at: number | null }>(
      `SELECT conversation_id AS home, CASE WHEN min(status = 'terminal') = 1 THEN max(json_extract(record, '$.endedAt')) END AS at
       FROM tasks WHERE kind > '"wf.run.' AND kind < '"wf.run/' GROUP BY conversation_id`,
    );
    const uses = new Map(runs.map(({ home, at }) => [home, at ?? Infinity]));
    // A continued session or a branch reads the messages of its source in place, so the source is in use as long as the copy.
    // Newest copies first: a copy of a copy counts for the first source too.
    const copies = await db.all<{ home: number; source: number }>(
      `SELECT copy.owner_conversation_id AS home, source.owner_conversation_id AS source
       FROM conversations AS copy JOIN conversations AS source ON source.id = json_extract(copy.record, '$.parent.conversationId')
       WHERE copy.owner_conversation_id IS NOT NULL AND source.owner_conversation_id IS NOT NULL ORDER BY copy.id DESC`,
    );
    for (const { home, source } of copies) uses.set(source, Math.max(uses.get(source) ?? Infinity, uses.get(home) ?? Infinity));
    return uses;
  };

  const pruneRun = async (home: number): Promise<void> => {
    const found = await db.all<{ id: number }>(
      `SELECT entries.id FROM conversations JOIN entries ON entries.conversation_id = conversations.id
       WHERE conversations.owner_conversation_id = ? AND entries.record LIKE '%"type":"image"%'`,
      home,
    );
    for (const { id } of found) {
      if (closed) return;
      const row = await db.get<{ record: string }>("SELECT record FROM entries WHERE id = ?", id);
      const record = row === undefined ? undefined : withoutImages(row.record);
      if (record !== undefined) await db.run("UPDATE entries SET record = ? WHERE id = ?", record, id);
      await nextTurn(); // requests and runs go first
    }
  };

  const save = (through: number): Promise<void> =>
    harness.commit(async (tx) => void ((await tx.doc(OldImages)).through = through), BACKGROUND_CONTEXT);

  const run = (): void => {
    running = running.then(() => (closed ? undefined : prune())).catch(report);
  };
  return {
    start() {
      run();
      timer = setInterval(run, DAY_MS);
      timer.unref();
    },
    async close() {
      closed = true;
      clearInterval(timer);
      await running;
    },
  };
}

/** The entry with a text in place of each image in its messages, or undefined when it has none. */
function withoutImages(text: string): string | undefined {
  const entry = JSON.parse(text) as { model?: { content?: JsonValue }[] }; // an entry that Durable stored
  let changed = false;
  for (const message of entry.model ?? []) {
    if (!Array.isArray(message.content)) continue;
    message.content = message.content.map((part) => {
      if (typeof part !== "object" || part === null || Array.isArray(part) || part["type"] !== "image") return part;
      changed = true;
      return PLACEHOLDER;
    });
  }
  return changed ? JSON.stringify(entry) : undefined;
}
