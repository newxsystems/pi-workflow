// One approved contact form: the gate, the task the agent sees, and the write-back to Twenty.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR, EVIDENCE_DIR, FORM_MESSAGE_FILE, FORM_REPLY_TO, FORM_SUBJECT, SENDER_NAME } from "../config.ts";
import { canWrite, formChannel } from "./rules.ts";
import type { TwentyClient } from "../twenty/client.ts";
import type { JsonObject } from "../twenty/json.ts";
import { loadChannels, loadChannelsFor, loadCompany, loadOutreachCompanies, loadTouch, loadTouchesFor, today } from "../twenty/load.ts";
import type { Company } from "../twenty/types.ts";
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
      readonly subject: string;
      readonly today: string;
    };

/** The sender's name as split name fields want it: the first word, then the rest (empty for a single name). */
function senderNames(name: string): { firstName: string; lastName: string } {
  const [firstName = "", ...rest] = name.split(/\s+/).filter((part) => part !== "");
  return { firstName, lastName: rest.join(" ") };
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

/** The forms a person approved and left queued, oldest first. Only the form workflow writes a form touch. */
export async function listOpenForms(client: TwentyClient, signal?: AbortSignal): Promise<OpenForm[]> {
  signal?.throwIfAborted();
  if (FORM_REPLY_TO === "") return [];
  const companies = (await loadOutreachCompanies(client)).filter(canWrite);
  if (companies.length === 0) return [];
  // One request per collection for every company: this poll shares the process's 80-requests-a-minute queue with
  // the write poll, so a load per company would time both of them out.
  const ids = companies.map((company) => company.id);
  const [touches, channels] = await Promise.all([loadTouchesFor(client, ids), loadChannelsFor(client, ids)]);
  signal?.throwIfAborted();
  const forms: OpenForm[] = [];
  for (const company of companies) {
    const companyChannels = channels.filter((channel) => channel.companyId === company.id);
    if (formChannel(companyChannels) === undefined) continue;
    const due = touches
      .filter(
        (touch) =>
          touch.companyId === company.id &&
          touch.direction === "OUTBOUND" &&
          touch.status === "QUEUED" &&
          touch.transport === FORM_TRANSPORT &&
          touch.approvedAt !== null &&
          touch.contactChannelId !== null &&
          companyChannels.some((channel) => channel.id === touch.contactChannelId && channel.usable === true && channel.channelType === FORM_CHANNEL),
      )
      .sort((left, right) => time(left.dueAt) - time(right.dueAt) || left.id.localeCompare(right.id))[0];
    if (due === undefined) continue;
    forms.push({
      touchId: due.id,
      companyId: company.id,
      companyName: company.name ?? "Unnamed company",
      dueAt: time(due.dueAt ?? due.updatedAt),
    });
  }
  return forms.sort((left, right) => left.dueAt - right.dueAt || left.touchId.localeCompare(right.touchId));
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
    fullName: SENDER_NAME,
    ...senderNames(SENDER_NAME),
    replyTo: FORM_REPLY_TO,
    subject: FORM_SUBJECT,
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

