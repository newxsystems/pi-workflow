// One message of the mailbox: mail of software is put away, an answer of a person stops outreach and is reported in Telegram.
import { obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineWorkflow, StepFailed, type Messenger, type Workflow } from "../../../src/index.ts";
import { TWENTY } from "../config.ts";
import { judge, newText, type Verdict } from "./judge.ts";
import { blockLead, findLead, namedLead, pauseLead, resumeLead, type MailLead, type Pause } from "./leads.ts";
import { putAway, readMail, rescue, type Mail } from "./nightmail.ts";
import { takeMail } from "./queue.ts";

export const MailInput = obj({ messageId: str({ minLength: 1 }), folder: oneOf(["inbox", "junk"]) });
export type MailInput = Static<typeof MailInput>;

/** What the answer is, as the agent reads it, and the heading of its notice. */
const HEADINGS = {
  interested: "Interested",
  question: "Question",
  no: "No thanks",
  stop: "Stop writing",
  thanks: "Thanks",
  wrong_business: "Wrong business",
  automatic: "Automatic mail",
  other: "Please read",
} as const;
type Answer = keyof typeof HEADINGS;

const Reading = obj({
  answer: oneOf(["interested", "question", "no", "stop", "thanks", "wrong_business", "automatic", "other"]),
  summary: str({ minLength: 1, maxLength: 600, description: "What the mail says, in one to three short English sentences" }),
  leadId: opt(str({ format: "uuid", description: "Only when the task names no lead and you found exactly one that fits" })),
});
type Reading = Static<typeof Reading>;

/** The kind of mail, and the lead it concerned. */
type Outcome = { kind: string; lead: string | null };
/** What became of the lead; `failed` is a change Twenty did not take. */
type LeadState = Pause | "resumed" | "blocked" | "failed";

/** NightMail, Twenty or Telegram may refuse for a while, and a message gets only one run: this tries for about ten minutes. */
const RETRY = { attempts: 8, backoffMs: 5_000 } as const;
const AGENT_MS = 10 * 60_000;
const MAX_QUOTE = 1_000;

export function crmMail(bot: Messenger): Workflow<MailInput> {
  return defineWorkflow({
    name: "crm-mail",
    description: "One message that arrived in our mailbox",
    version: 1,
    input: MailInput,
    async run(ctx, { messageId, folder }): Promise<Outcome> {
      await ctx.step("take", () => {
        takeMail(messageId);
        return null;
      }, RETRY);
      const mail = await ctx.step("read", ({ signal }) => readMail(messageId, signal), RETRY);
      const verdict: Verdict = await attempt(() => ctx.step("judge", ({ signal }) => judge(mail, signal), { attempts: 3, backoffMs: 5_000 }))
        ?? { action: "person", kind: "not judged" };
      ctx.tag({ mail: verdict.kind, from: mail.fromAddress });

      const { action } = verdict;
      if (action !== "person") {
        // Mail of software that is in Junk is where it belongs.
        if (folder === "inbox") await ctx.step("put-away", ({ signal }) => putAway(messageId, folder, action, signal), RETRY);
        return { kind: verdict.kind, lead: null };
      }

      // Paused before the agent reads: the next message to the lead may be minutes away.
      let lead: MailLead | null = await attempt(() => ctx.step("find-lead", () => findLead(TWENTY, mail), RETRY));
      let state: LeadState = lead === null ? "still" : await change("pause", lead, pauseLead);

      const reading: Reading | null = await attempt(() => ctx.agent("read-mail", {
        agent: "mail-reader",
        prompt: promptFor(mail, lead),
        schema: Reading,
        timeoutMs: AGENT_MS,
      }));
      const answer: Answer = reading?.answer ?? "other";
      ctx.tag({ answer });

      const named = reading?.leadId;
      if (lead === null && named !== undefined && answer !== "automatic") {
        lead = await attempt(() => ctx.step("named-lead", () => namedLead(TWENTY, named), RETRY));
        if (lead !== null) state = await change("pause-named", lead, pauseLead);
      }
      if (lead !== null && (answer === "no" || answer === "stop")) {
        state = await change("do-not-contact", lead, async (client, found) => {
          await blockLead(client, found);
          return "blocked";
        });
      }
      if (lead !== null && answer === "automatic" && state === "paused") {
        state = await change("resume", lead, async (client, found) => {
          await resumeLead(client, found);
          return "resumed";
        });
      }

      // The notice comes before the folders: a person hears of the mail even when NightMail does not answer.
      await ctx.send("notice", { ...RETRY, via: bot, text: notice(mail, answer, lead, state, reading) });

      const finished = lead !== null && (state === "blocked" || (answer === "thanks" && state !== "failed"));
      if (answer === "automatic") {
        if (folder === "inbox") await ctx.step("put-away", ({ signal }) => putAway(messageId, folder, "Auto-replies", signal), RETRY);
      } else if (finished) {
        await ctx.step("archive", ({ signal }) => putAway(messageId, folder, "Archive", signal), RETRY);
      } else if (folder === "junk") {
        await ctx.step("rescue", ({ signal }) => rescue(messageId, signal), RETRY);
      }
      return { kind: answer, lead: lead?.name ?? null };

      async function change(key: string, found: MailLead, how: (client: typeof TWENTY, found: MailLead) => Promise<LeadState>): Promise<LeadState> {
        return await attempt(() => ctx.step(key, () => how(TWENTY, found), RETRY)) ?? "failed";
      }
    },
  });
}

/** A person hears of the mail in any case, so a failed operation on the way becomes null, and the notice says what is missing. */
async function attempt<T>(operation: () => Promise<T>): Promise<T | null> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof StepFailed)) throw error;
    return null;
  }
}

function promptFor(mail: Mail, lead: MailLead | null): string {
  return JSON.stringify({
    lead,
    mail: { fromName: mail.fromName, fromAddress: mail.fromAddress, subject: mail.subject, receivedAt: mail.receivedAt, text: mail.text.slice(0, 8_000) },
  }, null, 2);
}

function notice(mail: Mail, answer: Answer, lead: MailLead | null, state: LeadState, reading: Reading | null): string {
  const words = newText(mail.text);
  return [
    `✉️ ${HEADINGS[answer]}: ${lead?.name ?? "unknown lead"}`,
    `From: ${mail.fromName === null ? mail.fromAddress : `${mail.fromName} <${mail.fromAddress}>`}`,
    `Subject: ${mail.subject || "(none)"}`,
    "",
    reading?.summary ?? "The agent could not read this mail.",
    "",
    `Their words: ${words.length > MAX_QUOTE ? `${words.slice(0, MAX_QUOTE)}…` : words}`,
    "",
    leadLine(answer, lead, state),
  ].join("\n");
}

function leadLine(answer: Answer, lead: MailLead | null, state: LeadState): string {
  if (lead === null) {
    if (answer === "automatic") return "No lead was changed.";
    const todo = answer === "no" || answer === "stop" ? "mark it as do not contact" : "pause its outreach";
    return `⚠️ I found no lead for this mail, so nothing was changed. If it is from a lead, ${todo} in the CRM.`;
  }
  switch (state) {
    case "failed": return `⚠️ The CRM did not take the change. Please ${answer === "no" || answer === "stop" ? "mark the lead as do not contact" : "check the lead's outreach"} yourself.`;
    case "blocked": return "The lead is marked as do not contact.";
    case "paused": return "Outreach to this lead is paused until you switch it on again in the CRM.";
    case "resumed": return "Outreach to this lead goes on.";
    case "still": return "Outreach to this lead was not running.";
  }
}
