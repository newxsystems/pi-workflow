// One approved contact form: the form queue and its auto-approval, the task the agent sees, and the write-back to Twenty.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  DATA_DIR,
  EVIDENCE_DIR,
  FORM_AUTO_APPROVER_ID,
  FORM_MESSAGE_FILE,
  FORM_REPLY_TO,
  SENDER_LAST_NAME,
  SENDER_NAME,
  SENDER_PHONE,
  SENDER_POSTAL_ADDRESS,
  SENDER_WEBSITE,
} from "../config.ts";
import { formCompany, formSubject } from "../settings.ts";
import { canWrite, formChannel } from "./rules.ts";
import type { TwentyClient } from "../twenty/client.ts";
import type { JsonObject } from "../twenty/json.ts";
import { loadChannels, loadChannelsFor, loadCompany, loadOutreachCompanies, loadTouch, loadTouchesFor, today } from "../twenty/load.ts";
import type { Channel, Company, Touch } from "../twenty/types.ts";
import type { FormResult } from "../schemas.ts";

const FORM_TRANSPORT = "FORM";
const FORM_CHANNEL = "CONTACT_FORM";
const SCREENSHOT = /^[A-Za-z0-9._-]{1,120}$/;

export type FormTask =
  | { readonly kind: "skip"; readonly reason: string }
  | {
      readonly kind: "ready";
      readonly touchId: string;
      readonly companyId: string;
      readonly company: string;
      readonly url: string;
      readonly body: string;
      readonly messageFile: string;
      readonly fullName: string;
      readonly firstName: string;
      readonly lastName: string;
      readonly replyTo: string;
      readonly senderCompany: string;
      readonly website: string;
      readonly postalAddress: string;
      readonly phone: string;
      readonly subject: string;
      readonly today: string;
    };

/** The sender's name as split name fields want it: the first word, then the rest, or SENDER_LAST_NAME when it is set. */
function senderNames(name: string, lastName: string): { fullName: string; firstName: string; lastName: string } {
  const [firstName = "", ...rest] = name.split(/\s+/).filter((part) => part !== "");
  if (lastName === "") return { fullName: name, firstName, lastName: rest.join(" ") };
  return { fullName: `${name} ${lastName}`, firstName, lastName: [...rest, lastName].join(" ") };
}

export type OpenForm = {
  readonly touchId: string;
  readonly companyId: string;
  readonly companyName: string;
  readonly dueAt: number;
};

function time(value: string | null): number {
  if (value === null) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** What the form poll sees: queued forms to submit, approvals still on their way, and drafts nobody approved yet. */
export type FormQueue = {
  /** One approved, queued form per company, oldest first. */
  readonly forms: OpenForm[];
  /** Form touches approved and not sent yet, queued or waiting for Twenty's rule A1: each takes a place in the hour. */
  readonly approved: string[];
  /** Reviewer-passed form drafts nobody approved, one per company with nothing approved, oldest first. */
  readonly drafts: string[];
};

/** A form touch on this company's usable contact-form channel. */
function onFormChannel(touch: Touch, channels: readonly Channel[]): boolean {
  return touch.direction === "OUTBOUND" &&
    touch.transport === FORM_TRANSPORT &&
    touch.contactChannelId !== null &&
    channels.some((channel) => channel.id === touch.contactChannelId && channel.usable === true && channel.channelType === FORM_CHANNEL);
}

/**
 * A draft the reviewer passed: the write workflow saves DRAFT only on a PASS, BLOCKED otherwise. Written by the engine,
 * with a message, and not refused by the keeper before (a keeper note stops it from being approved again every tick).
 */
function reviewedDraft(touch: Touch): boolean {
  return touch.status === "DRAFT" &&
    touch.approvedById === null &&
    touch.promptVersion !== null &&
    (touch.keeperNote ?? "").trim() === "" &&
    (touch.body ?? "").trim() !== "";
}

const oldest = (left: Touch, right: Touch): number =>
  time(left.dueAt ?? left.updatedAt) - time(right.dueAt ?? right.updatedAt) || left.id.localeCompare(right.id);

/** The form queue of every writable company. Only the form workflow writes a form touch's result. */
export async function listOpenForms(client: TwentyClient, signal?: AbortSignal): Promise<FormQueue> {
  signal?.throwIfAborted();
  const empty: FormQueue = { forms: [], approved: [], drafts: [] };
  if (FORM_REPLY_TO === "") return empty;
  const companies = (await loadOutreachCompanies(client)).filter(canWrite);
  if (companies.length === 0) return empty;
  // One request per collection for every company: this poll shares the process's 80-requests-a-minute queue with
  // the write poll, so a load per company would time both of them out.
  const ids = companies.map((company) => company.id);
  const [touches, channels] = await Promise.all([loadTouchesFor(client, ids), loadChannelsFor(client, ids)]);
  signal?.throwIfAborted();
  const forms: OpenForm[] = [];
  const approved: string[] = [];
  const drafts: Touch[] = [];
  for (const company of companies) {
    const companyChannels = channels.filter((channel) => channel.companyId === company.id);
    if (formChannel(companyChannels) === undefined) continue;
    const companyForms = touches.filter((touch) => touch.companyId === company.id && onFormChannel(touch, companyChannels));
    const pending = companyForms.filter(
      (touch) => touch.approvedById !== null && touch.sentAt === null && (touch.status === "DRAFT" || touch.status === "QUEUED"),
    );
    approved.push(...pending.map((touch) => touch.id));
    const due = companyForms
      .filter((touch) => touch.status === "QUEUED" && touch.approvedAt !== null)
      .sort(oldest)[0];
    if (due !== undefined) {
      forms.push({
        touchId: due.id,
        companyId: company.id,
        companyName: company.name ?? "Unnamed company",
        dueAt: time(due.dueAt ?? due.updatedAt),
      });
    }
    // One form at a time per company: nothing new is approved while one is approved, queued or being sent.
    if (pending.length > 0 || companyForms.some((touch) => touch.status === "SENDING")) continue;
    const draft = companyForms.filter(reviewedDraft).sort(oldest)[0];
    if (draft !== undefined) drafts.push(draft);
  }
  return {
    forms: forms.sort((left, right) => left.dueAt - right.dueAt || left.touchId.localeCompare(right.touchId)),
    approved,
    drafts: drafts.sort(oldest).map((touch) => touch.id),
  };
}

/**
 * Approves reviewer-passed drafts as FORM_AUTO_APPROVER_ID. Twenty's rule A1 then runs its checks, stamps the approval
 * and queues the touch, so the next poll submits it. A failed approval is left for the next poll.
 */
export async function approveDrafts(client: TwentyClient, touchIds: readonly string[], signal?: AbortSignal): Promise<void> {
  if (FORM_AUTO_APPROVER_ID === "") return;
  for (const touchId of touchIds) {
    signal?.throwIfAborted();
    try {
      await client.update("Touch", touchId, { approvedById: FORM_AUTO_APPROVER_ID });
    } catch (error) {
      console.warn(`form auto-approval of touch ${touchId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export async function readForm(client: TwentyClient, touchId: string): Promise<FormTask> {
  if (FORM_REPLY_TO === "") return { kind: "skip", reason: "FORM_REPLY_TO is not set" };
  const touch = await loadTouch(client, touchId);
  if (touch === null) return { kind: "skip", reason: "the touch was not found" };
  if (touch.direction !== "OUTBOUND" || touch.status !== "QUEUED" || touch.approvedAt === null) {
    return { kind: "skip", reason: "the touch is not queued and approved" };
  }
  if (touch.transport !== FORM_TRANSPORT || touch.contactChannelId === null) {
    return { kind: "skip", reason: "the touch is not a contact form" };
  }
  if (touch.companyId === null) return { kind: "skip", reason: "the touch has no company" };
  const company = await loadCompany(client, touch.companyId);
  if (!canWrite(company)) return { kind: "skip", reason: "the lead is not writable" };
  const channels = await loadChannels(client, company.id);
  const channel = channels.find(
    (candidate) => candidate.id === touch.contactChannelId && candidate.usable === true && candidate.channelType === FORM_CHANNEL,
  );
  if (channel === undefined || channel.value === null || channel.value === "") {
    return { kind: "skip", reason: "the form channel is not usable" };
  }
  const body = touch.body ?? "";
  if (body.trim() === "") return { kind: "skip", reason: "the touch has no message" };
  return {
    kind: "ready",
    touchId: touch.id,
    companyId: company.id,
    company: company.name?.trim() || "the business",
    url: channel.value,
    body,
    messageFile: FORM_MESSAGE_FILE,
    ...senderNames(SENDER_NAME, SENDER_LAST_NAME),
    replyTo: FORM_REPLY_TO,
    senderCompany: formCompany.get(),
    website: SENDER_WEBSITE,
    postalAddress: SENDER_POSTAL_ADDRESS,
    phone: SENDER_PHONE,
    subject: formSubject.get(),
    today: today(),
  };
}

async function recordFirstSend(client: TwentyClient, company: Company, sentAt: string): Promise<void> {
  if (company.firstSentAt !== null) return;
  await client.update("Company", company.id, {
    firstSentAt: sentAt,
    ...(company.stage === "SCORED" ? { stage: "CONTACTED" } : {}),
  });
}

/** Keeps a screenshot beside the data, because the form's container is removed after the run. */
export async function copyFormScreenshot(
  workspace: { copyOut(path: string, hostPath: string): Promise<void> },
  name: string,
  touchId: string,
): Promise<string[]> {
  if (name === "." || name === ".." || !SCREENSHOT.test(name)) return [];
  const folder = join(DATA_DIR, "forms", touchId);
  await mkdir(folder, { recursive: true });
  try {
    await workspace.copyOut(`${EVIDENCE_DIR}/${name}`, join(folder, name));
    return [name];
  } catch {
    return [];
  }
}

/** Records the outcome on the Touch. The result also keeps the filled fields: the Touch has no field for them. */
export async function writeForm(
  client: TwentyClient,
  task: Extract<FormTask, { kind: "ready" }>,
  result: FormResult,
  evidence: readonly string[],
): Promise<JsonObject> {
  const touch = await loadTouch(client, task.touchId);
  if (touch === null || touch.companyId === null) throw new Error(`Form touch ${task.touchId} was not found`);
  const company = await loadCompany(client, touch.companyId);
  const detail = [result.confirmation, result.reason].filter(Boolean).join(" — ").slice(0, 2_000);
  if (result.outcome === "submitted") {
    const now = new Date().toISOString();
    await client.update("Touch", touch.id, {
      status: "SENT",
      sentAt: now,
      evidenceFiles: evidence.join("\n"),
      blockedReason: "",
    });
    await recordFirstSend(client, company, now);
    return { touchId: touch.id, status: "SENT", evidence: [...evidence], fields: { ...result.fields } };
  }
  if (result.outcome === "not_submitted") {
    await client.update("Touch", touch.id, {
      status: "FAILED",
      blockedReason: `not submitted: ${detail || "no reason given"}`,
    });
    return { touchId: touch.id, status: "FAILED", reason: detail, fields: { ...result.fields } };
  }
  await client.update("Touch", touch.id, {
    status: "BLOCKED",
    blockedReason: `unknown — verify: ${detail || "the agent could not confirm the submission"}`,
  });
  return { touchId: touch.id, status: "BLOCKED", fields: { ...result.fields } };
}

