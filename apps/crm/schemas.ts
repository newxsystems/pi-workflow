// The workflow inputs and the schema one research agent must answer with.
import { arr, int, obj, oneOf, str } from "@earendil-works/pi-schema";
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
  summary: str({ minLength: 1, maxLength: 300 }),
  resultMd: str({ minLength: 1, maxLength: 20_000 }),
  verdict: oneOf(["OK", "MINOR", "BAD", "BLOCKER"]),
  opportunity: oneOf(["NONE", "NO_WEBSITE", "REDESIGN", "CATALOG", "SECURITY", "MAINTENANCE"]),
  checkedAt: str({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  evidenceFiles: arr(str({ pattern: "^[A-Za-z0-9._-]{1,120}$" }), { maxItems: 20, uniqueItems: true }),
});
