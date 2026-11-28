// The workflow inputs and the schema one research agent must answer with.
import { arr, bool, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { RESEARCH_TYPES } from "./rules.ts";

/** The lead run's input: one company, by id and name. */
export const LeadInput = obj({
  companyId: str(),
  name: str(),
});

export const WorkInput = obj({
  companyId: str(),
  name: str(),
  type: oneOf(RESEARCH_TYPES),
  attempt: int({ minimum: 0 }),
  kind: oneOf(["run", "skip"]),
});

export const Findings = obj({
  summary: str({ minLength: 1, maxLength: 500, description: "One line for a list view, at most 500 characters." }),
  resultMd: str({ minLength: 1, maxLength: 20_000 }),
  verdict: oneOf(["OK", "MINOR", "BAD", "BLOCKER"]),
  opportunity: oneOf(["NONE", "NO_WEBSITE", "REDESIGN", "CATALOG", "SECURITY", "MAINTENANCE"]),
  checkedAt: str({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  evidenceFiles: arr(str({ pattern: "^[A-Za-z0-9._-]{1,120}$" }), { maxItems: 20, uniqueItems: true }),
});


export const FormInput = obj({
  touchId: str({ minLength: 1 }),
});

export const FormResultSchema = obj({
  /** True only when a form was found, filled and submitted; a page that merely says thank you is not one. */
  formFound: bool(),
  outcome: oneOf(["submitted", "not_submitted", "unknown"]),
  confirmation: str({ maxLength: 300 }),
  screenshot: str({ maxLength: 120 }),
  reason: str({ maxLength: 300 }),
});

export type FormResult = Static<typeof FormResultSchema>;


export const DraftSchema = obj({
  angle: str({ maxLength: 120 }),
  signalCodes: arr(str({ minLength: 1 }), { maxItems: 4 }),
  factUsed: str({ maxLength: 400 }),
  askType: oneOf(["REPLY_FOR_GIVE", "FREE_REVIEW", "PERMISSION_TO_EMAIL", "OTHER"]),
  askText: str({ maxLength: 200 }),
  give: str({ maxLength: 200 }),
  subject: str({ maxLength: 120 }),
  body: str({ maxLength: 1_600 }),
  evidenceRefs: arr(str({ minLength: 1, maxLength: 120 }), { maxItems: 4 }),
  refuseReason: str({ maxLength: 300 }),
});

export type Draft = Static<typeof DraftSchema>;

export const ReviewSchema = obj({
  verdict: oneOf(["PASS", "BLOCK"]),
  summary: str({ minLength: 1, maxLength: 300 }),
  issues: arr(str({ minLength: 1, maxLength: 300 }), { maxItems: 10 }),
});

export type Review = Static<typeof ReviewSchema>;

export const WriteInput = obj({
  companyId: str(),
  kind: oneOf(["form", "email"]),
  personId: opt(str({ minLength: 1 })),
  messageNumber: int({ minimum: 1 }),
  life: int({ minimum: 1 }),
});
