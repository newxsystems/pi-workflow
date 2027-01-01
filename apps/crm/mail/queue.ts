// The messages NightMail told us about and nobody worked on yet, in a small SQLite file, so a restart loses none.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR } from "../config.ts";
import type { Source } from "./nightmail.ts";

export type Waiting = { readonly messageId: string; readonly folder: Source };

let opened: DatabaseSync | undefined;

function db(): DatabaseSync {
  if (opened === undefined) {
    opened = new DatabaseSync(join(DATA_DIR, "mail.sqlite"));
    opened.exec(`CREATE TABLE IF NOT EXISTS mail (
      position INTEGER PRIMARY KEY, message_id TEXT NOT NULL UNIQUE, folder TEXT NOT NULL, added_at TEXT NOT NULL, taken_at TEXT
    )`);
  }
  return opened;
}

/** Puts a message at the end. One that is known already, waiting or done, is not added again: NightMail repeats its calls. */
export function addMail({ messageId, folder }: Waiting): void {
  db().prepare("INSERT OR IGNORE INTO mail (message_id, folder, added_at) VALUES (?, ?, ?)").run(messageId, folder, new Date().toISOString());
}

/** What waits, in the order it arrived. */
export function waitingMail(): Waiting[] {
  return db().prepare("SELECT message_id, folder FROM mail WHERE taken_at IS NULL ORDER BY position LIMIT 100").all().map((row) => ({
    messageId: String(row["message_id"]),
    folder: row["folder"] === "junk" ? "junk" : "inbox",
  }));
}

/** The message has a stored run now, which goes on by itself after a crash. */
export function takeMail(messageId: string): void {
  db().prepare("UPDATE mail SET taken_at = ? WHERE message_id = ? AND taken_at IS NULL").run(new Date().toISOString(), messageId);
}
