// The mailbox on NightMail: read, mark and move messages. It never deletes and never sends.
import type { JsonValue } from "@earendil-works/chord/json";
import { NIGHTMAIL_API_KEY, NIGHTMAIL_INBOX } from "../config.ts";
import { asArray, asObject, booleanField, stringField, type JsonObject } from "../twenty/json.ts";

const API = "https://nightmail.dev/v1";
const TIMEOUT_MS = 30_000;

/** The two places new mail arrives in. */
export type Source = "inbox" | "junk";
/** The folders for automatic mail. */
export type Shelf = "Auto-replies" | "Promotions";

export type Mail = {
  readonly id: string;
  readonly fromName: string | null;
  readonly fromAddress: string;
  readonly subject: string;
  readonly text: string;
  readonly receivedAt: string;
  /** The message names an earlier one it answers. */
  readonly isReply: boolean;
};

async function request(method: "GET" | "POST" | "PATCH", path: string, signal: AbortSignal, body?: JsonObject): Promise<JsonObject> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { "Authorization": `Bearer ${NIGHTMAIL_API_KEY}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`NightMail ${method} ${path} failed: HTTP ${response.status} ${text.slice(0, 300)}`);
  // JSON.parse returns a value of unknown shape; asObject narrows it.
  const answer = asObject(JSON.parse(text) as JsonValue);
  if (answer === undefined) throw new Error(`NightMail ${method} ${path} did not answer with an object`);
  return answer;
}

const inbox = (path: string): string => `/inboxes/${encodeURIComponent(NIGHTMAIL_INBOX)}${path}`;
const objects = (value: JsonValue | undefined): JsonObject[] => (asArray(value) ?? []).map(asObject).filter((item) => item !== undefined);

export async function readMail(id: string, signal: AbortSignal): Promise<Mail> {
  const message = await request("GET", `/inbound/messages/${encodeURIComponent(id)}`, signal);
  const from = asObject(message["from"]);
  const address = from === undefined ? null : stringField(from, "address");
  if (from === undefined || address === null) throw new Error(`Message ${id} has no sender`);
  return {
    id,
    fromName: stringField(from, "name"),
    fromAddress: address.toLowerCase(),
    subject: stringField(message, "subject") ?? "",
    // A step's result is limited to 256 KiB, and nobody reads further than this.
    text: (stringField(message, "text") || stringField(message, "snippet") || "").slice(0, 50_000),
    receivedAt: stringField(message, "receivedAt") ?? new Date().toISOString(),
    isReply: stringField(message, "inReplyTo") !== null,
  };
}

/** The ID of a folder for automatic mail; a missing one is created. */
async function shelfId(shelf: Shelf, signal: AbortSignal): Promise<string> {
  const find = async (): Promise<JsonObject | undefined> => {
    const answer = await request("GET", inbox("/folders"), signal);
    return [...objects(answer["data"]), ...objects(answer["additionalFolders"])].find((folder) => folder["path"] === shelf);
  };
  let folder = await find();
  if (folder === undefined) {
    try {
      await request("POST", inbox("/folders"), signal, { path: shelf });
    } catch (error) {
      // Another run may have created it a moment ago.
      if (await find() === undefined) throw error;
    }
    folder = await find();
  }
  const id = folder === undefined ? null : stringField(folder, "id");
  if (folder === undefined || id === null) throw new Error(`The mail folder ${shelf} was not created`);
  // Mail programs show only subscribed folders, and the API creates them without.
  if (booleanField(folder, "subscribed") !== true) await request("PATCH", inbox(`/folders/${id}`), signal, { subscribed: true });
  return id;
}

/** Moves a message out of `source`. One that is not there any more was moved before, by this step or by a person: it stays where it is. */
async function move(id: string, source: Source, target: string, signal: AbortSignal): Promise<boolean> {
  const message = await request("GET", inbox(`/messages/${encodeURIComponent(id)}`), signal);
  const entry = objects(message["folders"]).find((folder) => folder["folder"] === source && folder["deleted"] !== true);
  const uid = entry?.["uid"];
  if (typeof uid !== "number") return false;
  await request("POST", inbox(`/messages/${encodeURIComponent(id)}/move`), signal, { source, uid, folder: target });
  return true;
}

/** Puts a finished message away: read, and out of the folder it arrived in. */
export async function putAway(id: string, source: Source, place: Shelf | "Archive", signal: AbortSignal): Promise<boolean> {
  const target = place === "Archive" ? "archive" : await shelfId(place, signal);
  await request("PATCH", inbox(`/messages/${encodeURIComponent(id)}`), signal, { read: true });
  return move(id, source, target, signal);
}

/** Brings an answer of a person from Junk to the Inbox. */
export function rescue(id: string, signal: AbortSignal): Promise<boolean> {
  return move(id, "junk", "inbox", signal);
}
