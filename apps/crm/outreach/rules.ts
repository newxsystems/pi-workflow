// The outreach gate and due-message rules, ported from the old Twenty source. Records in, a decision out.
import type { Channel, Company, Person, Touch } from "../twenty/types.ts";

export const SENT_STATUSES = new Set(["SENT", "REPLIED", "NO_REPLY"]);
export const OPEN_STATUSES = new Set(["DRAFT", "QUEUED", "SENDING", "BLOCKED"]);
export const WRITABLE_STAGES = new Set(["SCORED", "CONTACTED"]);

const FORM = "CONTACT_FORM";
const SOCIAL = new Set(["FACEBOOK_PAGE", "INSTAGRAM", "LINKEDIN", "WHATSAPP"]);
const EMAIL = "EMAIL";

export type Transport = "FORM" | "EMAIL" | "SOCIAL" | "LETTER";

export function transportOf(channelType: string | null | undefined): Transport {
  if (channelType === FORM) return "FORM";
  if (channelType === EMAIL) return "EMAIL";
  if (SOCIAL.has(String(channelType))) return "SOCIAL";
  return "LETTER";
}

export interface DueMessage {
  kind: "form" | "email";
  transport: Transport;
  personId: string | null;
  personName: string;
  messageNumber: number;
  life: number;
  /** Null when the message should be written but no channel exists: the writer records it blocked. */
  channel: Channel | null;
}

/** How much a lead may hear from us, and how often: the settings `outreach.*`. */
export type SendLimits = {
  readonly formFormDays: number;
  readonly formEmailDays: number;
  readonly emailEmailDays: number;
  readonly secondContactDays: number;
  readonly maxForms: number;
  readonly maxPerPerson: number;
};

/** Still in the pipeline, may be contacted, research finished and reviewed: everything but the outreach switch. */
export function outreachReady(company: Company): boolean {
  return company.doNotContact !== true
    && company.researchComplete === true
    && Number(company.signalsToConfirm ?? 0) === 0
    && WRITABLE_STAGES.has(String(company.stage ?? ""));
}

/** The strict gate: ready and switched on. Sending a form a person approved still needs this. */
export function canWrite(company: Company): boolean {
  return company.outreach === "ACTIVE" && outreachReady(company);
}

/**
 * The write gate. A ready lead whose switch is still OFF and that never had an outbound message is switched on by the
 * writer itself (owner, 2026-12-17: no manual switch-on). OFF after a message means a person or rule X1 turned it
 * off; PAUSED, PARKED, FROZEN and DONE always stop it.
 */
export function mayWrite(company: Company, touches: readonly Touch[]): boolean {
  if (company.outreach === "ACTIVE") return outreachReady(company);
  return (company.outreach ?? "OFF") === "OFF" && neverWritten(touches) && outreachReady(company);
}

/** True when the company has no outbound message of any status: the switch was never on. */
export function neverWritten(touches: readonly Touch[]): boolean {
  return !touches.some((touch) => touch.direction === "OUTBOUND");
}

/** A contact form is company-level: the message addresses the business, not a person. */
export function formChannel(channels: readonly Channel[]): Channel | undefined {
  return channels.find((channel) => channel.usable === true && channel.channelType === FORM);
}

/** Emails and social DMs. A form can never receive a follow-up. */
export function chooseChannel(channels: readonly Channel[], personId: string | null): Channel | undefined {
  const usable = channels.filter(
    (channel) =>
      channel.usable === true &&
      (channel.channelType === EMAIL || SOCIAL.has(String(channel.channelType))) &&
      !String(channel.status ?? "").includes("BOUNCED"),
  );
  const own = usable.filter((channel) => channel.personId === personId);
  const shared = usable.filter((channel) => !channel.personId);
  const byEmail = (list: Channel[]): Channel[] =>
    [...list].sort((a, b) => Number(b.channelType === EMAIL) - Number(a.channelType === EMAIL));
  return byEmail(own)[0] ?? byEmail(shared)[0];
}

function daysSince(iso: string | null | undefined, today: string): number {
  const to = Date.parse(`${today}T00:00:00Z`);
  const from = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return Number.POSITIVE_INFINITY;
  const fromDay = Date.parse(`${new Date(from).toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.floor((to - fromDay) / 86_400_000);
}

const isSent = (touch: Touch): boolean => SENT_STATUSES.has(String(touch.status ?? ""));
const isOpen = (touch: Touch): boolean => OPEN_STATUSES.has(String(touch.status ?? ""));
const latest = (touches: readonly Touch[]): string | null =>
  touches.map((touch) => touch.sentAt).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;

function nameOf(person: Person): string {
  return [person.firstName, person.lastName].filter(Boolean).join(" ") || "Unnamed contact";
}

/**
 * The next email to the business's own address, when no person is named. Only an email shared by the company counts:
 * the greeting is "Hi there," and the same limit and gap apply as for a person.
 */
function inboxDue(
  company: Company,
  channels: readonly Channel[],
  inbox: readonly Touch[],
  life: number,
  today: string,
  limits: SendLimits,
): DueMessage | null {
  const sent = inbox.filter(isSent);
  if (sent.length >= limits.maxPerPerson || inbox.some(isOpen)) return null;
  if (sent.length > 0 && daysSince(latest(sent), today) < limits.emailEmailDays) return null;
  const target = chooseChannel(channels, null);
  if (target === undefined || target.channelType !== EMAIL) return null;
  return {
    kind: "email",
    transport: "EMAIL",
    personId: null,
    personName: company.name ?? "the business",
    messageNumber: sent.length + 1,
    life,
    channel: target,
  };
}

/**
 * The next message for one company, in phase order: forms first, then emails, one at a time.
 * Returns null when nothing is due, which is the normal state most ticks.
 */
export function dueMessages(input: {
  company: Company;
  people: readonly Person[];
  channels: readonly Channel[];
  touches: readonly Touch[];
  today: string;
  limits: SendLimits;
}): DueMessage | null {
  const { company, people, channels, touches, today, limits } = input;
  const life = Number(company.lives ?? 0) + 1;
  const inLife = touches.filter((touch) => Number(touch.life ?? 1) === life);

  // A reply stops everything, whatever the transport. (The human also parks the lead; this is the belt.)
  if (touches.some((touch) => touch.direction === "INBOUND")) return null;

  const forms = inLife.filter((touch) => touch.transport === "FORM");
  const formsSent = forms.filter(isSent).length;
  const formFailed = forms.some((touch) => touch.status === "FAILED");
  const formRejected = forms.some((touch) => touch.status === "REJECTED");
  const formOpen = forms.some(isOpen);
  const channel = formChannel(channels);

  // Phase 1: the contact form, when the business has one and the phase is still open.
  const formPhaseOpen = channel !== undefined && !formFailed && !formRejected;
  // Also when the limit was lowered since: an email must not go out beside a form that is still on its way.
  if (formPhaseOpen && formOpen) return null;
  if (formPhaseOpen && formsSent < limits.maxForms) {
    const lastForm = latest(forms);
    if (formsSent > 0 && daysSince(lastForm, today) < limits.formFormDays) return null;
    return {
      kind: "form",
      transport: "FORM",
      personId: null,
      personName: company.name ?? "the business",
      messageNumber: formsSent + 1,
      life,
      channel: channel ?? null,
    };
  }

  // Phase 2: emails, one contact at a time, rank order.
  const emails = inLife.filter((touch) => touch.transport !== "FORM");
  const emailsSent = emails.filter(isSent);
  if (emailsSent.length >= limits.maxPerPerson * 2) return null;
  if (formsSent > 0 && daysSince(latest(forms), today) < limits.formEmailDays) return null;

  // No named person: write to the business's own address. Once that thread has started it carries the life, so a
  // person added later does not get a second first message on top of it.
  const inbox = emails.filter((touch) => !touch.personId);
  if (people.length === 0 || inbox.some((touch) => isSent(touch) || isOpen(touch))) {
    return inboxDue(company, channels, inbox, life, today, limits);
  }

  const ranked = people
    .filter((person) => (person.outreach ?? "ELIGIBLE") === "ELIGIBLE")
    .map((person) => ({ person, rank: Number(person.rank ?? 0) || 99 }))
    .sort((a, b) => a.rank - b.rank || a.person.id.localeCompare(b.person.id));
  if (ranked.length === 0) return null;

  const firstContact = ranked[0]!.person;
  const firstSent = emailsSent.filter((touch) => touch.personId === firstContact.id);
  const firstEmail = latest(emailsSent);

  for (const { person } of ranked) {
    const sent = emailsSent.filter((touch) => touch.personId === person.id);
    if (emails.some((touch) => touch.personId === person.id && isOpen(touch))) return null;
    if (sent.length >= limits.maxPerPerson) continue;
    if (sent.length > 0 && daysSince(latest(sent), today) < limits.emailEmailDays) return null;
    if (person.id !== firstContact.id) {
      if (firstSent.length < limits.maxPerPerson) return null;
      if (daysSince(firstEmail, today) < limits.secondContactDays) return null;
    }
    const target = chooseChannel(channels, person.id);
    return {
      kind: "email",
      transport: target ? transportOf(target.channelType) : "EMAIL",
      personId: person.id,
      personName: nameOf(person),
      messageNumber: sent.length + 1,
      life,
      channel: target ?? null,
    };
  }
  return null;
}
