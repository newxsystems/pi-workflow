// The CRM's settings: what people, and within bounds the supervisor, change while the host runs. The environment gives defaults.
import "./env.ts";
import { arr, bool, int, oneOf, str, type Schema } from "@earendil-works/pi-schema";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { defineSetting, ThinkingLevel, type AgentRule, type Setting } from "../../src/index.ts";
import { cities } from "./harvest/geometry.ts";

const HOUR = 60 * 60_000;
const DEEPSEEK = "opencode-go/deepseek-v4.1-flash";
const SUBQ_FREE = "opencode-go/subq-savant-1.4-free";

/** Agents choose among the models this app already runs on, and wait long enough to see what a change did. */
const MODELS_FOR_AGENTS: AgentRule = { schema: oneOf([DEEPSEEK, SUBQ_FREE]), waitMs: 3 * HOUR };
const THINKING_FOR_AGENTS: AgentRule = { schema: oneOf(["low", "medium", "high", "xhigh"]), waitMs: 3 * HOUR };

function model(name: string, whose: string, fallback: string, agents?: AgentRule): Setting<string> {
  return defineSetting({
    name,
    description: `The model of ${whose}, as provider/model`,
    schema: str({ pattern: "^[^/]+/.+$" }),
    default: fallback,
    ...(agents === undefined ? {} : { agents }),
  });
}

function thinking(name: string, whose: string, fallback: ModelThinkingLevel, agents?: AgentRule): Setting<ModelThinkingLevel> {
  return defineSetting({
    name,
    description: `How hard ${whose} think`,
    schema: ThinkingLevel,
    default: fallback,
    ...(agents === undefined ? {} : { agents }),
  });
}

/** A whole number with the range people may set and, if agents may change it, theirs. */
function count(name: string, description: string, fallback: number, max: number, agents?: { min: number; max: number }): Setting<number> {
  return defineSetting({
    name,
    description,
    schema: int({ minimum: 1, maximum: max }),
    default: fallback,
    ...(agents === undefined ? {} : { agents: { schema: int({ minimum: agents.min, maximum: agents.max }), waitMs: HOUR } }),
  });
}

/** How many turns one answer of an agent may take. */
function turns(name: string, whose: string, fallback: number, agents?: { min: number; max: number }): Setting<number> {
  return count(name, `The most turns ${whose} may take for one task`, fallback, 2_000, agents);
}

/** How long one agent step may run; the workflow reads it when the step begins. */
function minutes(name: string, whose: string, fallback: number, agents?: { min: number; max: number }): Setting<number> {
  return count(name, `The most minutes ${whose} may work on one task`, fallback, 24 * 60, agents);
}

/** How often a schedule looks for work. The core takes milliseconds; a change counts from the next look on. */
function everyMs(name: string, what: string, agents?: { min: number; max: number }): Setting<number> {
  return defineSetting({
    name,
    description: `Milliseconds between two looks for ${what}; 60000 is a minute`,
    schema: int({ minimum: 10_000, maximum: 24 * HOUR }),
    default: 60_000,
    ...(agents === undefined ? {} : { agents: { schema: int({ minimum: agents.min, maximum: agents.max }), waitMs: HOUR } }),
  });
}

/** A list of texts, for people only. */
function list(name: string, description: string, items: Schema<string>, minItems: number, fallback: string[]): Setting<string[]> {
  return defineSetting({ name, description, schema: arr(items, { minItems, maxItems: 50, uniqueItems: true }), default: fallback });
}

/** The most each limit can be set to; the app keeps an agent slot for every one. */
export const MOST = { research: 20, writes: 10, forms: 20 } as const;

export const researchModel = model("research.model", "the six research agents", env("RESEARCH_MODEL", DEEPSEEK), MODELS_FOR_AGENTS);
/** The core checks the level when the host opens, so a wrong word in the environment stops it there. */
export const researchThinking = thinking("research.thinking", "the research agents", env("RESEARCH_THINKING", "high") as ModelThinkingLevel, THINKING_FOR_AGENTS);
export const researchActive = count("research.active", "The most leads researched at once", envNumber("RESEARCH_MAX_ACTIVE", 6), MOST.research, { min: 1, max: 8 });
export const researchAttempts = count("research.attempts", "How often one research type of a lead may fail before it is given up", 2, 5);
export const researchTurns = turns("research.turns", "a research agent", 120, { min: 60, max: 200 });
export const researchMinutes = minutes("research.minutes", "a research agent", 120, { min: 30, max: 240 });
export const researchEveryMs = everyMs("research.every-ms", "leads to research", { min: 60_000, max: HOUR });

/** The outreach writers and reviewers, and the form agent (owner, 2026-12-17): DeepSeek V4.1 Flash unless set. */
export const writeModel = model("write.model", "the outreach writers and reviewers", env("WRITE_MODEL", DEEPSEEK), MODELS_FOR_AGENTS);
export const writeThinking = thinking("write.thinking", "the outreach writers and reviewers", "high", THINKING_FOR_AGENTS);
export const writeActive = count("write.active", "The most leads written to at once", 2, MOST.writes, { min: 1, max: 4 });
export const writeRounds = count("write.rounds", "The most rounds of writing and review for one message", 3, 6, { min: 2, max: 4 });
export const writeAttempts = count("write.attempts", "How often one message may be tried", 2, 5);
export const writeTurns = turns("write.turns", "an outreach writer or reviewer", 20, { min: 10, max: 40 });
export const writeMinutes = minutes("write.minutes", "an outreach writer or reviewer", 60, { min: 15, max: 120 });
export const writeEveryMs = everyMs("write.every-ms", "messages to write");

export const formModel = model("form.model", "the contact-form agent", env("FORM_MODEL", DEEPSEEK), MODELS_FOR_AGENTS);
export const formThinking = thinking("form.thinking", "the contact-form agents", "high", THINKING_FOR_AGENTS);
export const formActive = count("form.active", "The most contact forms filled at once", envNumber("FORM_MAX_ACTIVE", 1), MOST.forms, { min: 1, max: 2 });
export const formsPerHour = count("form.per-hour", "The most contact forms started in any 60 minutes", envNumber("FORM_PER_HOUR", 4), 1_000, { min: 1, max: 8 });
export const formTurns = turns("form.turns", "the contact-form agent", 60, { min: 30, max: 100 });
export const formMinutes = minutes("form.minutes", "the contact-form agent", 30, { min: 15, max: 60 });
export const formEveryMs = everyMs("form.every-ms", "contact forms to send");
export const formSubject = defineSetting({
  name: "form.subject",
  description: "What goes into a contact form's subject field; the approved message has no subject",
  schema: str({ minLength: 1, maxLength: 100, pattern: "\\S" }),
  default: "Your website",
});
export const formCompany = defineSetting({
  name: "form.company",
  description: "Our name in a contact form's company field; the message itself takes our name from the prompts",
  schema: str({ minLength: 1, maxLength: 100, pattern: "\\S" }),
  default: "newxsystems",
});
/** The leads' clock (owner, 2026-12-12: Los Angeles time). */
export const formTimeZone = defineSetting({
  name: "form.time-zone",
  description: "The time zone form.quiet-hours is read in",
  schema: oneOf([
    "America/Los_Angeles", "America/Phoenix", "America/Denver", "America/Chicago", "America/New_York", "America/Anchorage", "Pacific/Honolulu", "UTC",
  ]),
  default: "America/Los_Angeles",
});
const QUIET = "([01]?\\d|2[0-3]):[0-5]\\d-(([01]?\\d|2[0-3]):[0-5]\\d|24:00)";
export const formQuietHours = defineSetting({
  name: "form.quiet-hours",
  description: "No contact form starts in this window on the clock of form.time-zone, as 00:00-08:00; empty for none",
  schema: str({ pattern: `^(${QUIET})?$` }),
  default: envBoolean("FORM_IGNORE_QUIET_HOURS", false) ? "" : (process.env["FORM_QUIET_HOURS"] ?? "00:00-08:00").replace(/\s+/g, ""),
});

export const outreachOn = defineSetting({
  name: "outreach.on",
  description: "Whether messages are written and contact forms sent by themselves; this reaches real businesses",
  schema: bool(),
  // Paused by the owner on 2026-12-26.
  default: false,
});

/**
 * Whom outreach writes to next, and when. A person decides how often a business hears from us. They decide what is written
 * next: a message that is written already still goes out.
 */
export const formGapDays = count("outreach.form-gap-days", "Days between two contact forms to one lead", 7, 365);
export const formEmailGapDays = count("outreach.form-email-gap-days", "Days between the last contact form to a lead and its first email", 7, 365);
export const emailGapDays = count("outreach.email-gap-days", "Days between two emails to one person", 7, 365);
export const secondContactDays = count("outreach.second-contact-days", "Days between the last email to a lead's first contact and the first one to the next person", 14, 365);
export const maxPerPerson = count("outreach.max-per-person", "The most emails to one person; a lead gets at most twice as many", 2, 5);
export const maxForms = defineSetting({
  name: "outreach.max-forms",
  description: "The most contact forms sent to one lead before emails begin; 0 for emails only. Raised, it also reaches leads already at emails, maybe on the day of an email",
  schema: int({ minimum: 0, maximum: 5 }),
  default: 2,
});

/** SubQ Savant 1.4 Free (owner, 2026-12-18), whatever the research model is. */
export const harvestModel = model("harvest.model", "the harvester", SUBQ_FREE, MODELS_FOR_AGENTS);
export const harvestThinking = thinking("harvest.thinking", "the harvester", "high", THINKING_FOR_AGENTS);
/** 200 leads a day, rounded up per run at one every 4 hours. */
export const harvestGoal = count("harvest.goal", "The least new leads one harvest run looks for", 34, 500, { min: 10, max: 100 });
export const harvestTurns = turns("harvest.turns", "the harvester", 600, { min: 300, max: 900 });
export const harvestEveryHours = defineSetting({
  name: "harvest.every-hours",
  description: "Hours between two harvest runs, counted from midnight UTC; each has its own harvest.goal. A run at work keeps its end",
  schema: oneOf([1, 2, 3, 4, 6, 8, 12, 24]),
  default: 4,
  // Every start of 8 or 12 hours is one of 4 too, so no change by an agent makes more runs a day than now.
  agents: { schema: oneOf([4, 8, 12]), waitMs: 3 * HOUR },
});
export const harvestStopMinutes = count("harvest.stop-minutes", "Minutes before the next run at which a harvest stops searching", 15, 45);
const Keyword = str({ maxLength: 60, pattern: "^[a-z0-9]+([ &'-]+[a-z0-9]+)*$" });
export const harvestProbes = list("harvest.probes", "The searches that find out whether a square has any business, in order", Keyword, 1, ["rug", "carpet"]);
/** gmap-crawler's keywords: the core trades, then those worth a search only where the first ones find something. */
export const harvestKeywords = list("harvest.keywords", "The searches for every square where a probe showed results, in order", Keyword, 1, [
  "carpet store", "carpet shop", "rug store", "carpet cleaning", "rug cleaning",
]);
export const harvestMoreKeywords = list("harvest.more-keywords", "The searches for a square where one of harvest.keywords showed results, in order", Keyword, 0, [
  "oriental rug store", "area rug store", "carpet installation", "carpet remnants", "carpet wholesale",
]);
/** Owner decision: only these categories, and only a place with a website. */
export const harvestCategories = list(
  "harvest.categories", "The Google Maps categories that become leads, written exactly as Google does", str({ minLength: 1, maxLength: 80 }), 1,
  ["Carpet store", "Rug store", "Oriental rug store", "Carpet cleaning service", "Carpet installer", "Carpet wholesaler"],
);
export const harvestCities = list(
  "harvest.cities", "The California cities to harvest, in order; an empty list is all of them, largest first. A finished city is not searched again",
  oneOf([...new Set(cities().map((city) => city.name))]), 0, [],
);

export const skipPeak = defineSetting({
  name: "peak.skip",
  description: "Start no research, writing or form in peak.hours, when DeepSeek costs twice as much",
  schema: bool(),
  default: envBoolean("SKIP_PEAK_HOURS", false),
  agents: { schema: bool(), waitMs: HOUR },
});

/**
 * DeepSeek V4.1 Flash peak windows, as OpenCode Go's pricing table and DeepSeek's API pricing page give them (checked
 * 2026-12-07). Peak tokens cost twice as much. DeepSeek makes Chinese public holidays off-peak; Go's table does not say
 * so, so holidays stay peak here.
 */
const PEAK = "([01]?\\d|2[0-3])-([01]?\\d|2[0-4])";
export const peakHours = defineSetting({
  name: "peak.hours",
  description: "The hours UTC, Monday to Friday, that peak.skip leaves out: from-to, separated by commas; empty for none",
  schema: str({ pattern: `^(${PEAK}(,${PEAK})*)?$` }),
  default: "1-4,6-10",
});
export const limitCheckMinutes = count(
  "limit.check-minutes", "Minutes between two checks whether a model that reached its usage limit answers again", 15, 24 * 60, { min: 5, max: 60 },
);

/** The models that scheduled work runs on. */
export const WORK_MODELS = [researchModel, writeModel, formModel, harvestModel] as const;

export const supervisorModel = model("supervisor.model", "the supervisor", DEEPSEEK);
export const supervisorThinking = thinking("supervisor.thinking", "the supervisor", "medium");
export const supervisorTurns = turns("supervisor.turns", "the supervisor", 40);
export const supervisorMinutes = minutes("supervisor.minutes", "the supervisor", 15);
export const supervisorIdleHours = count(
  "supervisor.idle-hours", "Hours without a message after which a conversation's run ends; a later reply goes on in a new one", 24, 7 * 24,
);

export const SETTINGS: readonly Setting[] = [
  researchModel, researchThinking, researchActive, researchAttempts, researchTurns, researchMinutes, researchEveryMs,
  outreachOn, formGapDays, formEmailGapDays, emailGapDays, secondContactDays, maxForms, maxPerPerson,
  writeModel, writeThinking, writeActive, writeRounds, writeAttempts, writeTurns, writeMinutes, writeEveryMs,
  formModel, formThinking, formActive, formsPerHour, formQuietHours, formTimeZone, formSubject, formCompany, formTurns, formMinutes, formEveryMs,
  harvestModel, harvestThinking, harvestGoal, harvestEveryHours, harvestStopMinutes, harvestTurns,
  harvestProbes, harvestKeywords, harvestMoreKeywords, harvestCategories, harvestCities,
  skipPeak, peakHours, limitCheckMinutes, supervisorModel, supervisorThinking, supervisorTurns, supervisorMinutes, supervisorIdleHours,
];

function env(name: string, fallback: string): string {
  return (process.env[name] ?? "").trim() || fallback;
}

function envNumber(name: string, fallback: number): number {
  return Number(env(name, String(fallback)));
}

function envBoolean(name: string, fallback: boolean): boolean {
  const value = env(name, String(fallback)).toLowerCase();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw new Error(`${name} must be true or false, not ${JSON.stringify(process.env[name])}`);
}
