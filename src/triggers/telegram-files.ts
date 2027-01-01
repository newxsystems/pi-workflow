// Files for a Telegram chat: which go together in one message, and how each message is sent.
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import type { OutgoingFile } from "../engine/sent-messages.ts";
import { TelegramRefusal, type JsonRecord, type TelegramApi } from "./telegram-api.ts";

/** Telegram's limits for one album and for an image it shows as a photo. */
const MAX_ALBUM = 10;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

type Kind = "photo" | "video" | "document";
/** The files of one message. Photos and videos may share one; documents only go with documents. */
export type FileGroup = readonly { kind: Kind; file: OutgoingFile }[];

export async function fileGroups(files: readonly OutgoingFile[]): Promise<FileGroup[]> {
  const shown = await Promise.all(files.map(async (file) => ({ kind: await kindOf(file), file })));
  return [
    ...albums(shown.filter(({ kind }) => kind !== "document")),
    ...albums(shown.filter(({ kind }) => kind === "document")),
  ];
}

async function kindOf(file: OutgoingFile): Promise<Kind> {
  const ending = extname(file.name).toLowerCase();
  if (ending === ".mp4") return "video";
  const image = [".jpg", ".jpeg", ".png", ".webp"].includes(ending);
  return image && (await stat(file.path)).size <= MAX_PHOTO_BYTES ? "photo" : "document";
}

function albums(files: FileGroup): FileGroup[] {
  const groups: FileGroup[] = [];
  for (let at = 0; at < files.length; at += MAX_ALBUM) groups.push(files.slice(at, at + MAX_ALBUM));
  return groups;
}

/** Sends one group and returns the messages it became. */
export async function sendGroup(api: TelegramApi, place: JsonRecord, group: FileGroup, signal?: AbortSignal): Promise<JsonValue[]> {
  try {
    return await upload(api, place, group, signal);
  } catch (error) {
    // Telegram shows only images of a usual shape as photos; as a document it takes any.
    if (!(error instanceof TelegramRefusal) || group.every(({ kind }) => kind === "document")) throw error;
    return upload(api, place, group.map(({ file }) => ({ kind: "document", file })), signal);
  }
}

async function upload(api: TelegramApi, place: JsonRecord, group: FileGroup, signal?: AbortSignal): Promise<JsonValue[]> {
  const [only] = group;
  if (only === undefined) return [];
  if (group.length === 1) {
    const method = { photo: "sendPhoto", video: "sendVideo", document: "sendDocument" }[only.kind];
    return [await api.upload(method, place, new Map([[only.kind, only.file]]), signal)];
  }
  const media = group.map(({ kind }, index) => ({ type: kind, media: `attach://file${index}` }));
  const files = new Map(group.map(({ file }, index) => [`file${index}`, file]));
  const sent = await api.upload("sendMediaGroup", { ...place, media }, files, signal);
  return Array.isArray(sent) ? sent : [];
}
