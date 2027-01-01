// Calls to Telegram's Bot API: one method at a time, its rate limit, and texts cut into parts that Telegram takes.
import { setTimeout as delay } from "node:timers/promises";
import { openAsBlob } from "node:fs";
import type { JsonValue } from "@earendil-works/chord/json";
import type { OutgoingFile } from "../engine/sent-messages.ts";

const CALL_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/** A longer rate limit is an error for the caller, who has its own retries. */
const MAX_LIMIT_SECONDS = 30;
const MAX_TRIES = 3;
/** Telegram's limit for one message. */
const MAX_TEXT = 4_096;

export type JsonRecord = { readonly [name: string]: JsonValue | undefined };

export type TelegramApi = {
  /** The bot's user ID, the public half of its token. */
  botId(): string;
  /** The bot's name as people mention it, without the @. Asked for once. */
  username(): Promise<string>;
  /** Whether BotFather knows the address of the bot's mini apps. Asked for until it does. */
  hasMainApp(): Promise<boolean>;
  call(method: string, params: JsonRecord, signal?: AbortSignal): Promise<JsonRecord>;
  /** Calls a method with files, each under the name of its form field. */
  upload(method: string, params: JsonRecord, files: ReadonlyMap<string, OutgoingFile>, signal?: AbortSignal): Promise<JsonValue>;
};

/** Telegram does not take what was sent. A rate limit is none of these. */
export class TelegramRefusal extends Error {}

type Files = ReadonlyMap<string, OutgoingFile>;
type Answer = { ok: true; result: JsonValue } | { ok: false; problem: string; waitSeconds: number | undefined };

export function telegramApi(server: string, readToken: () => string | undefined): TelegramApi {
  const token = (): string => {
    const value = readToken();
    if (value === undefined || value === "") throw new Error("The Telegram token is not set");
    if (!/^\d+:[\w-]+$/.test(value)) throw new Error("The Telegram token has the wrong form");
    return value;
  };

  const ask = async (method: string, params: JsonRecord, files: Files | undefined, signal: AbortSignal | undefined): Promise<Answer> => {
    const url = `${server}/bot${token()}/${method}`;
    const limit = AbortSignal.timeout(files === undefined ? CALL_TIMEOUT_MS : UPLOAD_TIMEOUT_MS);
    const content = files === undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(params) }
      : { body: await formOf(params, files) };
    let body: JsonRecord | undefined;
    try {
      const response = await fetch(url, {
        method: "POST",
        ...content,
        signal: signal === undefined ? limit : AbortSignal.any([limit, signal]),
      });
      body = asRecord(await response.json() as JsonValue); // response.json() returns parsed JSON
    } catch (error) {
      // The address holds the token (I17), so only the kind of the error goes on, never its text.
      throw new Error(`Telegram did not answer ${method} (${error instanceof Error ? error.name : "unknown"})`);
    }
    if (body?.["ok"] === true) return { ok: true, result: body["result"] ?? null };
    const waitSeconds = asRecord(body?.["parameters"])?.["retry_after"];
    const problem = body?.["description"];
    return {
      ok: false,
      problem: `Telegram refused ${method}: ${typeof problem === "string" ? problem : "no reason given"}`,
      waitSeconds: typeof waitSeconds === "number" ? waitSeconds : undefined,
    };
  };

  const send = async (method: string, params: JsonRecord, files: Files | undefined, signal: AbortSignal | undefined): Promise<JsonValue> => {
    for (let tries = 1; ; tries++) {
      const answer = await ask(method, params, files, signal);
      if (answer.ok) return answer.result;
      const { problem, waitSeconds } = answer;
      if (waitSeconds === undefined || waitSeconds > MAX_LIMIT_SECONDS || tries >= MAX_TRIES) {
        throw waitSeconds === undefined ? new TelegramRefusal(problem) : new Error(problem);
      }
      await delay(waitSeconds * 1_000, undefined, signal === undefined ? {} : { signal });
    }
  };

  const call = async (method: string, params: JsonRecord, signal?: AbortSignal): Promise<JsonRecord> =>
    asRecord(await send(method, params, undefined, signal)) ?? {};

  let name: string | undefined;
  let mainApp = false;
  return {
    botId: () => token().split(":")[0] ?? "",
    async username() {
      if (name === undefined) {
        const found = (await call("getMe", {}))["username"];
        if (typeof found !== "string") throw new Error("Telegram gave the bot no username");
        name = found;
      }
      return name;
    },
    async hasMainApp() {
      mainApp ||= (await call("getMe", {}))["has_main_web_app"] === true;
      return mainApp;
    },
    call,
    upload: send,
  };
}

/** Telegram wants objects and lists as JSON text inside a form. The files are read while they are sent. */
async function formOf(params: JsonRecord, files: Files): Promise<FormData> {
  const form = new FormData();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) form.append(name, typeof value === "string" ? value : JSON.stringify(value));
  }
  for (const [field, file] of files) form.append(field, await openAsBlob(file.path), file.name);
  return form;
}

/** The object in a JSON value from outside, or undefined when it is something else. */
export function asRecord(value: JsonValue | undefined): JsonRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

/** Cuts a text into parts Telegram takes, at the end of a line or a word when there is one in the second half. */
export function textParts(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > MAX_TEXT) {
    const window = rest.slice(0, MAX_TEXT);
    const breaks = [window.lastIndexOf("\n"), window.lastIndexOf(" ")];
    const at = breaks.find((index) => index > MAX_TEXT / 2) ?? wholeCharacters(window);
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^[\n ]/, "");
  }
  // Telegram refuses a message without any visible character.
  const full = [...parts, rest].filter((part) => part.trim() !== "");
  return full.length === 0 ? [text] : full;
}

/** The length of a cut text without half a character at its end. */
function wholeCharacters(text: string): number {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? text.length - 1 : text.length;
}
