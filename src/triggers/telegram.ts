// A Telegram bot: its webhook starts a run for a mention and hands replies to their sessions, and it posts what runs send.
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { num, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { askTool } from "../engine/ask-tool.ts";
import { errorText } from "../engine/bounds.ts";
import type { Workflow } from "../engine/context.ts";
import type { MiniAppState } from "../engine/mini-app.ts";
import type { RepliedSession } from "../engine/replies.ts";
import { sendMessageTool } from "../engine/send-tool.ts";
import type { Messenger } from "../engine/sent-messages.ts";
import { constantTimeTextEqual } from "./compare.ts";
import { asRecord, telegramApi, textParts, type JsonRecord, type TelegramApi } from "./telegram-api.ts";
import { telegramAppWebhooks, type Visitor } from "./telegram-app.ts";
import { fileGroups, sendGroup } from "./telegram-files.ts";
import {
  defineWebhook,
  type WebhookAction,
  type WebhookCall,
  type WebhookDefinition,
  type WebhookVerify,
} from "./webhook.ts";

/** The tag that says where a run was asked for: the key of the message. Its child runs have it too. */
const PLACE_TAG = "telegram";
/** The part of its own earlier message an agent sees above a reply; it has the whole text in its session. */
const SHORT_QUOTE = 300;
const PART_RETRY_MS = 3_000;

/** The input of the workflow that a mention or a reply starts. */
export const TelegramMessage = obj({
  /**
   * The message as an agent should read it: a `<telegram_message>` with who wrote it, where and when, whether it begins a
   * conversation, and the message it replies to. Several when earlier replies were not read yet.
   */
  text: str(),
  /** The person's name. */
  by: str(),
  chat: num(),
  message: num(),
  /** For a reply: the session to continue, and the agent it keeps. */
  session: opt(num()),
  agent: opt(str()),
});
export type TelegramMessage = Static<typeof TelegramMessage>;

export type TelegramOptions = {
  /** The webhook's path, the only one the internet has to reach. */
  path: string;
  /** Read at every use, never stored. */
  token: () => string | undefined;
  /** The `secret_token` the webhook was registered with; without one every request is refused. */
  secret: () => string | undefined;
  /** The Telegram user IDs that may use the bot. */
  allow: readonly number[];
  /** The chat for messages of runs that nobody asked for in Telegram. */
  home: number;
  /** Listen only in `home`: what anyone, also of `allow`, writes or presses in another chat is ignored. */
  onlyHome?: boolean;
  /** The workflow that a mention or a reply starts. */
  onMention: Workflow<TelegramMessage, JsonValue>;
  /** Another Bot API server than Telegram's own. */
  api?: string;
};

export type Telegram = Messenger & {
  readonly webhook: WebhookDefinition;
  /** The pages of mini apps, below the webhook's path: `<path>/app` is the address BotFather needs. */
  readonly appWebhooks: readonly WebhookDefinition[];
  /** The `send_message` tool of this bot. */
  readonly sendMessage: ReturnType<typeof sendMessageTool>;
  /** The `ask` tool of this bot. */
  readonly ask: ReturnType<typeof askTool>;
};

export function telegram(options: TelegramOptions): Telegram {
  const { allow, home } = options;
  if (!Array.isArray(allow) || !allow.every(Number.isSafeInteger)) throw new Error("telegram needs allow: a list of user IDs");
  if (!Number.isSafeInteger(home)) throw new Error("telegram needs home: the ID of a chat");
  const access: Access = { allow: new Set(allow), onlyIn: options.onlyHome === true ? home : undefined };
  const api = telegramApi(options.api ?? "https://api.telegram.org", options.token);

  const messenger: Messenger = {
    async post({ text, choices, miniApp }, tags, signal) {
      const place = placeOf(api.botId(), tags, home);
      const opens = miniApp !== undefined && await api.hasMainApp();
      const missing = miniApp !== undefined && !opens ? `\n\n(${miniApp.title}: the bot has no Mini App in BotFather yet, so this page cannot be opened.)` : "";
      const link = opens ? [[{ text: miniApp.title, url: `https://t.me/${await api.username()}?startapp=${miniApp.id}` }]] : [];
      const parts = textParts(text + missing);
      return sendInOrder(parts, "parts of the message", signal, async (part, index) => {
        const buttons = index === parts.length - 1 ? buttonsOf(choices ?? [], link) : {};
        return [keyOf(api.botId(), await api.call("sendMessage", { ...place, ...buttons, text: part }, signal))];
      });
    },
    async postFiles(files, tags, signal) {
      const place = placeOf(api.botId(), tags, home);
      return sendInOrder(await fileGroups(files), "groups of files", signal, async (group) =>
        (await sendGroup(api, place, group, signal)).map((sent) => keyOf(api.botId(), asRecord(sent) ?? {})));
    },
  };
  return {
    ...messenger,
    sendMessage: sendMessageTool(messenger, "Telegram"),
    ask: askTool(messenger, "Telegram"),
    webhook: defineWebhook({
      path: options.path,
      verify: secretHeader(options.secret),
      handle: (request) => handle(request, api, access, options.onMention),
      register: async (url, signal) => {
        const secret = options.secret();
        if (secret === undefined || secret === "") {
          throw new Error("The Telegram webhook secret is not set; cannot register webhook");
        }
        await api.call("setWebhook", {
          url,
          secret_token: secret,
          allowed_updates: ["message", "callback_query"],
        }, signal);
      },
    }),
    appWebhooks: telegramAppWebhooks({
      path: options.path,
      token: options.token,
      allow: access.allow,
      reply: (visitor, app, to, call, data) => miniAppReply(visitor, app, to, call, data, home, access, options.onMention),
    }),
  };
}

/** Who may use the bot, and where. */
type Access = { readonly allow: ReadonlySet<number>; readonly onlyIn: number | undefined };

function mayUse({ allow, onlyIn }: Access, person: unknown, chat: unknown): person is number {
  return typeof person === "number" && allow.has(person) && (onlyIn === undefined || chat === onlyIn);
}

/** The chat of a run's messages: below the message that asked for it, or the bot's home. */
function placeOf(bot: string, tags: Readonly<Record<string, string>>, home: number): JsonRecord {
  const [, askedBot, chat, message] = (tags[PLACE_TAG] ?? "").split("/");
  return askedBot === bot
    ? { chat_id: Number(chat), reply_parameters: { message_id: Number(message), allow_sending_without_reply: true } }
    : { chat_id: home };
}

/**
 * Sends several messages and returns their keys. The first may fail as it is: nothing was sent then. After it, one more try
 * is better than half of it.
 */
async function sendInOrder<T>(
  messages: readonly T[],
  what: string,
  signal: AbortSignal | undefined,
  send: (message: T, index: number) => Promise<string[]>,
): Promise<string[]> {
  const keys: string[] = [];
  for (const [index, message] of messages.entries()) {
    const sent = index === 0 ? await send(message, index) : await send(message, index).catch(async () => {
      await delay(PART_RETRY_MS, undefined, signal === undefined ? {} : { signal });
      return send(message, index);
    }).catch((error: unknown) => {
      throw new Error(`Only ${index} of ${messages.length} ${what} were sent: ${errorText(error)}`);
    });
    keys.push(...sent);
  }
  return keys;
}

/** The key of a message that the bot has sent, from Telegram's answer. */
function keyOf(bot: string, sent: JsonRecord): string {
  return messageKey(bot, numberOf(asRecord(sent["chat"])?.["id"]), numberOf(sent["message_id"]));
}

/** One button per choice, then the links. A press brings back the number only; the text comes from the record of the question. */
function buttonsOf(choices: readonly string[], links: JsonValue[]): JsonRecord {
  const rows = [...choices.map((text, index) => [{ text, callback_data: String(index) }]), ...links];
  return rows.length === 0 ? {} : { reply_markup: { inline_keyboard: rows } };
}

function messageKey(bot: string, chat: number, message: number): string {
  return `telegram/${bot}/${chat}/${message}`;
}

/** Telegram sends the secret of the registration back in a header. */
function secretHeader(read: () => string | undefined): WebhookVerify {
  let reported = false;
  return (request, report) => {
    const secret = read();
    if (secret === undefined || secret === "") {
      if (!reported) report(new Error("The Telegram webhook secret is not set; every request is refused"));
      reported = true;
      return false;
    }
    return constantTimeTextEqual(request.headers["x-telegram-bot-api-secret-token"] ?? "", secret);
  };
}

async function handle(
  request: WebhookCall,
  api: TelegramApi,
  access: Access,
  workflow: Workflow<TelegramMessage, JsonValue>,
): Promise<WebhookAction> {
  const update = asRecord(request.json);
  const press = asRecord(update?.["callback_query"]);
  if (press !== undefined) return handlePress(press, api, access);
  const message = asRecord(update?.["message"]);
  const from = asRecord(message?.["from"]);
  const person = from?.["id"];
  // Access comes first: nothing of anyone else is read, answered or stored.
  if (message === undefined || from === undefined || !mayUse(access, person, asRecord(message["chat"])?.["id"])) return { kind: "ignore" };
  const text = textOf(message);
  if (text === "") return { kind: "ignore" };
  const bot = api.botId();
  const chat = numberOf(asRecord(message["chat"])?.["id"]);
  const id = numberOf(message["message_id"]);
  const key = messageKey(bot, chat, id);
  const tags = { "asked-by": `telegram:${person}`, [PLACE_TAG]: key };
  const replied = repliedMessage(message);
  const input = (words: string, session?: RepliedSession): TelegramMessage => ({
    text: words,
    by: nameOf(from),
    chat,
    message: id,
    ...(session === undefined ? {} : { session: session.id, agent: session.agent }),
  });
  const fresh = agentText(message, "new", replied, bot);
  if (await mentions(message, api)) {
    return { kind: "start", workflow, key, input: input(fresh), tags, done: () => showSeen(api, chat, id) };
  }
  if (replied === undefined || String(asRecord(replied["from"])?.["id"]) !== bot) return { kind: "ignore" };
  return {
    kind: "reply",
    key,
    to: messageKey(bot, chat, numberOf(replied["message_id"])),
    words: text,
    text: agentText(message, "continued", replied, bot, SHORT_QUOTE),
    by: `telegram:${person}`,
    tags,
    start: (session, words) => ({ workflow, input: session === undefined ? input(fresh) : input(words, session) }),
    done: async (result) => {
      await showSeen(api, chat, id);
      if (result.result === "answered" && replied["reply_markup"] !== undefined) {
        await takeButtonsAway(api, chat, numberOf(replied["message_id"]));
      }
    },
  };
}

/** What a mini app sent: a reply to the message that opens it, answered where that one was asked for. */
function miniAppReply(
  { person, user, app: id }: Visitor,
  app: Readonly<MiniAppState>,
  to: string,
  call: string,
  data: string,
  home: number,
  access: Access,
  workflow: Workflow<TelegramMessage, JsonValue>,
): WebhookAction {
  const head = tag("mini_app", { title: app.title, from: nameOf(user), username: user["username"], sent: new Date().toISOString() });
  const text = [head, escaped(data), "</mini_app>"].join("\n");
  const place = app.tags[PLACE_TAG];
  const [, , chat = home, message = 0] = place?.split("/") ?? [];
  // A page that was made in another chat before the bot listened only in its home.
  if (!mayUse(access, person, Number(chat))) return { kind: "ignore" };
  const input = (words: string, session?: RepliedSession): TelegramMessage => ({
    text: words,
    by: nameOf(user),
    chat: Number(chat),
    message: Number(message),
    ...(session === undefined ? {} : { session: session.id, agent: session.agent }),
  });
  return {
    kind: "reply",
    key: `telegram/mini-app/${id}/${call}`,
    to,
    words: data,
    text,
    by: `telegram:${person}`,
    tags: { "asked-by": `telegram:${person}`, ...(place === undefined ? {} : { [PLACE_TAG]: place }) },
    start: (session, words) => ({ workflow, input: input(words, session) }),
  };
}

/** A press on a button of a question. */
function handlePress(press: JsonRecord, api: TelegramApi, access: Access): WebhookAction {
  const person = asRecord(press["from"])?.["id"];
  const message = asRecord(press["message"]);
  if (message === undefined || !mayUse(access, person, asRecord(message["chat"])?.["id"])) return { kind: "ignore" };
  const bot = api.botId();
  const chat = numberOf(asRecord(message["chat"])?.["id"]);
  const id = numberOf(message["message_id"]);
  return {
    kind: "reply",
    key: `telegram/${bot}/press/${String(press["id"])}`,
    to: messageKey(bot, chat, id),
    choice: Number(press["data"]),
    by: `telegram:${person}`,
    done: async ({ result }) => {
      const text = result === "closed" ? "This question is closed." : "Answered.";
      await api.call("answerCallbackQuery", { callback_query_id: press["id"] ?? null, text }).catch(() => {});
      await takeButtonsAway(api, chat, id);
    },
  };
}

/** Shows the person that the message was received. A courtesy: a group may allow no reactions. */
async function showSeen(api: TelegramApi, chat: number, message: number): Promise<void> {
  await api.call("setMessageReaction", { chat_id: chat, message_id: message, reaction: [{ type: "emoji", emoji: "👀" }] }).catch(() => {});
}

/** A courtesy: the answer counts also when Telegram refuses, for example because the buttons are already gone. */
async function takeButtonsAway(api: TelegramApi, chat: number, message: number): Promise<void> {
  await api.call("editMessageReplyMarkup", { chat_id: chat, message_id: message }).catch(() => {});
}

function textOf(message: JsonRecord): string {
  const text = message["text"] ?? message["caption"];
  return typeof text === "string" ? text.trim() : "";
}

/** The message this one replies to. Every message of a forum topic names the topic's first one, which is no reply. */
function repliedMessage(message: JsonRecord): JsonRecord | undefined {
  const replied = asRecord(message["reply_to_message"]);
  return replied?.["forum_topic_created"] === undefined ? replied : undefined;
}

/**
 * The message for an agent, which sees nothing of Telegram itself. People cannot fake a part of it: `<` is escaped in all that
 * they wrote.
 */
function agentText(
  message: JsonRecord,
  conversation: "new" | "continued",
  replied: JsonRecord | undefined,
  bot: string,
  limit = Infinity,
): string {
  const from = asRecord(message["from"]) ?? {};
  const chat = asRecord(message["chat"]) ?? {};
  const head = tag("telegram_message", {
    conversation,
    from: nameOf(from),
    username: from["username"],
    chat: chat["title"],
    chat_type: chat["type"],
    sent: timeOf(message),
    message_id: message["message_id"],
  });
  return [head, ...quoteOf(message, replied, bot, limit), "<text>", escaped(textOf(message)), "</text>", "</telegram_message>"].join("\n");
}

/** The message replied to, or only the part of it that the person marked. */
function quoteOf(message: JsonRecord, replied: JsonRecord | undefined, bot: string, limit: number): string[] {
  if (replied === undefined) return [];
  const marked = asRecord(message["quote"])?.["text"];
  const text = typeof marked === "string" ? marked : textOf(replied);
  const author = asRecord(replied["from"]);
  const head = tag("replies_to", {
    from: String(author?.["id"]) === bot ? "you" : author === undefined ? "someone" : nameOf(author),
    sent: timeOf(replied),
    message_id: replied["message_id"],
  });
  return [head, escaped(text.length > limit ? `${text.slice(0, limit)}…` : text), "</replies_to>"];
}

/** An opening tag with the attributes that Telegram gave. */
function tag(name: string, attributes: JsonRecord): string {
  const parts = Object.entries(attributes).flatMap(([key, value]) =>
    value === undefined || value === null || value === "" ? [] : [` ${key}="${escaped(String(value)).replaceAll('"', "&quot;").replace(/\s+/g, " ")}"`]);
  return `<${name}${parts.join("")}>`;
}

function escaped(text: string): string {
  return text.replaceAll("<", "&lt;");
}

/** Telegram counts in seconds. */
function timeOf(message: JsonRecord): string | undefined {
  const date = message["date"];
  return typeof date === "number" && date > 0 ? new Date(date * 1_000).toISOString().replace(".000Z", "Z") : undefined;
}

/** Whether the message mentions the bot: by its name, or as a user without one. */
async function mentions(message: JsonRecord, api: TelegramApi): Promise<boolean> {
  const [text, marks] = message["text"] === undefined
    ? [message["caption"], message["caption_entities"]]
    : [message["text"], message["entities"]];
  if (typeof text !== "string" || !Array.isArray(marks)) return false;
  const entities = marks.map((mark: JsonValue) => asRecord(mark) ?? {});
  if (entities.some((entity) => String(asRecord(entity["user"])?.["id"]) === api.botId())) return true;
  const names = entities.filter((entity) => entity["type"] === "mention").map((entity) => {
    const start = numberOf(entity["offset"]);
    return text.slice(start, start + numberOf(entity["length"])).toLowerCase();
  });
  return names.length > 0 && names.includes(`@${await api.username()}`.toLowerCase());
}

function nameOf(from: JsonRecord): string {
  const names = [from["first_name"], from["last_name"]].filter((name) => typeof name === "string" && name !== "");
  return names.length === 0 ? String(from["username"] ?? from["id"]) : names.join(" ");
}

/** A number that Telegram always sends; without it the update cannot be handled. */
function numberOf(value: JsonValue | undefined): number {
  if (typeof value !== "number") throw new Error("A Telegram update has no number where one belongs");
  return value;
}
