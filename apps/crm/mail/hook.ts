// NightMail's call when a message arrives: its signature is checked and the message is put in the queue, nothing more.
import { createHmac, timingSafeEqual } from "node:crypto";
import { defineWebhook, type WebhookRequest } from "../../../src/index.ts";
import { NIGHTMAIL_INBOX, NIGHTMAIL_WEBHOOK_SECRET } from "../config.ts";
import { asObject, stringField } from "../twenty/json.ts";
import { addMail } from "./queue.ts";

/** An older call may be a recorded one that somebody sends again. */
const TOLERANCE_S = 300;

/** Standard Webhooks, as NightMail describes it: HMAC-SHA256 over the call's ID, its time and the raw body. */
function signed({ headers, body }: WebhookRequest): boolean {
  const id = headers["webhook-id"];
  const time = headers["webhook-timestamp"];
  if (id === undefined || time === undefined || !/^\d+$/.test(time)) return false;
  if (Math.abs(Date.now() / 1_000 - Number(time)) > TOLERANCE_S) return false;
  const expected = createHmac("sha256", Buffer.from(NIGHTMAIL_WEBHOOK_SECRET.slice("whsec_".length), "base64")).update(`${id}.${time}.${body}`).digest();
  // While a secret is replaced there are two signatures.
  return (headers["webhook-signature"] ?? "").split(/\s+/).some((part) => {
    const [version, signature = ""] = part.split(",");
    const given = Buffer.from(signature, "base64");
    return version === "v1" && given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export const mailHook = defineWebhook({
  path: "/hooks/nightmail",
  verify: signed,
  handle: ({ json }) => {
    const event = asObject(json);
    const type = event === undefined ? null : stringField(event, "type");
    if (event === undefined || (type !== "message.received" && type !== "message.junk")) return { kind: "ignore" };
    const data = asObject(event["data"]) ?? {};
    // The dashboard's test call names no message.
    if (data["test"] === true) return { kind: "ignore" };
    // NightMail documents both fields beside `type`, and shows the fields of other events inside `data`.
    const field = (name: string): string | null => stringField(event, name) ?? stringField(data, name);
    const address = field("addressId");
    if (address !== null && address !== NIGHTMAIL_INBOX) return { kind: "ignore" };
    const messageId = field("messageId");
    // An error is reported and answered with 500, so NightMail shows the call as failed instead of a mail getting lost.
    if (messageId === null) throw new Error(`NightMail's ${type} call names no message; its fields: ${[...Object.keys(event), ...Object.keys(data)].join(", ")}`);
    addMail({ messageId, folder: type === "message.junk" ? "junk" : "inbox" });
    return { kind: "ignore" };
  },
});
