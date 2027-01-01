// Mini apps in Telegram: who opens one, the requests of its page, and what goes back to the session.
import { createHmac } from "node:crypto";
import type { JsonValue } from "@earendil-works/chord/json";
import { miniAppKey, type MiniApps, type MiniAppState } from "../engine/mini-app.ts";
import { constantTimeTextEqual } from "./compare.ts";
import { asRecord, type JsonRecord } from "./telegram-api.ts";
import { FRAME_HEADERS, FRAME_PAGE, SHELL_HEADERS, SHELL_PAGE } from "./telegram-app-page.ts";
import { defineWebhook, type WebhookAction, type WebhookCall, type WebhookDefinition, type WebhookRequest } from "./webhook.ts";

/** How long Telegram's word for who opened a page counts. */
const MAX_AGE_MS = 24 * 60 * 60_000;
/** An agent reads the data as a message. */
const MAX_DATA_CHARACTERS = 20_000;

/** A person who opened the mini app `app`, as Telegram signed it. */
export type Visitor = { readonly person: number; readonly user: JsonRecord; readonly app: string };

export type TelegramAppOptions = {
  /** The path of the bot's webhook; the pages are below it. */
  path: string;
  token: () => string | undefined;
  allow: ReadonlySet<number>;
  /** The reply that the data of a page is. */
  reply: (visitor: Visitor, app: Readonly<MiniAppState>, to: string, call: string, data: string) => WebhookAction;
};

/** The page that Telegram opens, which also takes its requests, and the empty frame for what an agent wrote. */
export function telegramAppWebhooks(options: TelegramAppOptions): WebhookDefinition[] {
  return [
    defineWebhook({
      path: `${options.path}/app`,
      page: true,
      verify: (request) => request.method === "GET" || visitorOf(request, options.token()) !== undefined,
      handle: (request, apps) => (request.method === "GET" ? page(SHELL_PAGE, SHELL_HEADERS) : handle(request, apps, options)),
    }),
    defineWebhook({
      path: `${options.path}/app/frame`,
      page: true,
      verify: (request) => request.method === "GET",
      handle: () => page(FRAME_PAGE, FRAME_HEADERS),
    }),
  ];
}

async function handle(request: WebhookCall, apps: MiniApps, options: TelegramAppOptions): Promise<WebhookAction> {
  const visitor = visitorOf(request, options.token());
  // Access comes first, as for messages.
  if (visitor === undefined || !options.allow.has(visitor.person)) return refuse(403, "You may not use this bot");
  const app = visitor.app === "" ? undefined : await apps.open(visitor.app);
  if (app === undefined) return refuse(404, visitor.app === "" ? "Open a page with the button under a message of the bot" : "This page is no longer there. Ask the bot for a new one.");
  const body = asRecord(request.json) ?? {};
  if (body["do"] === "open") return json(200, { html: app.html, title: app.title });
  if (body["do"] === "read") {
    const read = await apps.read(visitor.app, String(body["tool"]), body["input"] ?? {});
    return "problem" in read ? refuse(422, read.problem) : json(200, { value: read.text });
  }
  const call = body["call"];
  if (body["do"] !== "send" || typeof call !== "string" || !/^[\w-]{8,64}$/.test(call)) return refuse(400, "This request is not known");
  const data = JSON.stringify(body["data"] ?? null);
  if (data.length > MAX_DATA_CHARACTERS) return refuse(413, `A page can send at most ${MAX_DATA_CHARACTERS} characters`);
  return options.reply(visitor, app, miniAppKey(visitor.app), call, data);
}

/** The person in the signed data that Telegram gave the page, or undefined when it is not genuine or too old. */
function visitorOf(request: WebhookRequest, token: string | undefined): Visitor | undefined {
  if (request.method !== "POST" || token === undefined || token === "") return undefined;
  const signed = new URLSearchParams(textIn(request.body, "initData"));
  const hash = signed.get("hash") ?? "";
  signed.delete("hash");
  const lines = [...signed].map(([name, value]) => `${name}=${value}`).sort().join("\n");
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  if (!constantTimeTextEqual(hash, createHmac("sha256", key).update(lines).digest("hex"))) return undefined;
  if (!(Date.now() - Number(signed.get("auth_date")) * 1_000 < MAX_AGE_MS)) return undefined;
  const user = asRecord(parsed(signed.get("user") ?? ""));
  const person = user?.["id"];
  return user === undefined || typeof person !== "number" ? undefined : { person, user, app: signed.get("start_param") ?? "" };
}

function textIn(body: string, field: string): string {
  const value = asRecord(parsed(body))?.[field];
  return typeof value === "string" ? value : "";
}

function parsed(text: string): JsonValue | undefined {
  try {
    return JSON.parse(text) as JsonValue; // JSON.parse only returns JSON values
  } catch {
    return undefined;
  }
}

function page(body: string, headers: Readonly<Record<string, string>>): WebhookAction {
  return { kind: "answer", status: 200, headers: { "content-type": "text/html; charset=utf-8", ...headers }, body };
}

function json(status: number, body: JsonValue): WebhookAction {
  return { kind: "answer", status, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body) };
}

function refuse(status: number, error: string): WebhookAction {
  return json(status, { error });
}
