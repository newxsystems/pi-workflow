// The mailbox part of the app: NightMail's calls fill a queue, and a schedule works it off one message at a time.
import { defineSchedule, type Messenger, type ScheduleDefinition, type WebhookDefinition, type Workflow } from "../../../src/index.ts";
import { MAX_MAILS, NIGHTMAIL_API_KEY, NIGHTMAIL_INBOX, NIGHTMAIL_WEBHOOK_SECRET } from "../config.ts";
import { mailHook } from "./hook.ts";
import { waitingMail } from "./queue.ts";
import { crmMail } from "./workflow.ts";

export type MailPart = { readonly workflows: Workflow[]; readonly schedules: ScheduleDefinition[]; readonly webhooks: WebhookDefinition[] };

/** Nothing without NIGHTMAIL_API_KEY; with it, everything a message needs must be there too. */
export function mailbox(bot: Messenger | undefined): MailPart {
  if (NIGHTMAIL_API_KEY === "") return { workflows: [], schedules: [], webhooks: [] };
  if (NIGHTMAIL_INBOX === "") throw new Error("NIGHTMAIL_INBOX is required with NIGHTMAIL_API_KEY: the ID of the mailbox, mbx_…");
  if (Buffer.from(NIGHTMAIL_WEBHOOK_SECRET.replace(/^whsec_/, ""), "base64").length !== 32 || !NIGHTMAIL_WEBHOOK_SECRET.startsWith("whsec_")) {
    throw new Error("NIGHTMAIL_WEBHOOK_SECRET is required with NIGHTMAIL_API_KEY: the webhook's signing secret, whsec_…");
  }
  if (bot === undefined) throw new Error("NIGHTMAIL_API_KEY needs the Telegram variables and TELEGRAM_MAIL_HOME, the ID of the group for mail");
  const workflow = crmMail(bot);
  const queue = defineSchedule({
    name: "crm-mail",
    // It reads only our own queue. Every look is a commit, so not every second.
    everyMs: 15_000,
    maxActive: MAX_MAILS,
    poll: () => waitingMail().map((input) => ({ workflow, key: input.messageId, input })),
  });
  return { workflows: [workflow], schedules: [queue], webhooks: [mailHook] };
}
