// The fact kit the writer builds a message's loss argument from, cut down to what one lead needs.
// The data is generated from newx-bus/research/2026-12-site-impact-facts (kit/kit.json + the facts library) by
// scripts/build.py into kit-data.ts; this file holds its types and the per-lead filter.
import { KIT_DATA } from "./kit-data.ts";

export type HarmLevel = "n/a" | "low" | "medium" | "high" | "very high";
export type BusinessType = "seller" | "gallery" | "cleaner" | "services" | "general";

export type KitFact = {
  readonly id: string;
  readonly tier: string;
  readonly type: string;
  readonly claim: string;
  /** The approved wording: a message may use it or a faithful shortening, nothing stronger. */
  readonly say: string;
  readonly never: string;
  readonly misquoted: string;
  readonly mustStateYear: boolean;
  readonly source: string;
  readonly fits: string;
};

/** A fact as one lead's writer sees it: what it says, how to say it, and what never to say. */
export type LeadFact = Pick<KitFact, "id" | "tier" | "type" | "claim" | "say" | "never" | "mustStateYear" | "source">;

/** Backup facts per signal a lead gets beyond the lead fact: enough choice, without flooding the prompt. */
const MAX_BACKUPS = 2;

export type KitCard = {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly signals: string[];
  readonly harm: string;
  readonly requires: string;
  readonly chain: string[];
  readonly loss_line: string;
  readonly never_say: string[];
  readonly owner_check: string;
  readonly proof_to_attach: string;
  readonly supporting_facts: string[];
  readonly caution?: string;
  readonly stakes: string;
  readonly tone: string;
};

export type KitGuide = {
  readonly lead: string[];
  readonly also: string[];
  readonly strength: string;
  readonly note?: string;
};

export type KitData = {
  readonly version: number;
  readonly built: string;
  readonly kitUpdated: string;
  readonly rulesVersion: number;
  readonly rules: string[];
  readonly libraryRules: Readonly<Record<string, string>>;
  readonly proofTypes: { readonly id: string; readonly name: string; readonly wording: string; readonly note: string }[];
  readonly ownerCheck: string;
  readonly stakesRule: string;
  readonly storyChoice: Readonly<Record<string, string>>;
  readonly strengths: {
    readonly rules: string[];
    readonly list: {
      readonly code: string;
      readonly check: string;
      readonly pairs_with: string[];
      readonly line_shape: string;
      readonly cancels: string[];
      readonly detected_by: string;
    }[];
  };
  readonly lenses: {
    readonly levels: string[];
    readonly harm: Readonly<Record<string, Readonly<Record<string, string>>>>;
    readonly segmentMap: Readonly<Record<string, readonly string[] | string>>;
  };
  readonly moments: {
    readonly list: { readonly id: string; readonly name: string }[];
    readonly rules: string[];
    readonly example: string;
  };
  readonly momentOf: Readonly<Record<string, string>>;
  readonly lensFamilyOf: Readonly<Record<string, string>>;
  readonly guide: Readonly<Record<string, KitGuide>>;
  readonly foundation: string[];
  readonly cards: KitCard[];
  readonly facts: Readonly<Record<string, KitFact>>;
};

export const KIT: KitData = KIT_DATA;
export const MOMENTS = ["finding", "judging", "phone", "reaching", "seeing"] as const;
export type Moment = (typeof MOMENTS)[number];

const TYPES: BusinessType[] = ["seller", "gallery", "cleaner", "services", "general"];

/** The business types a CRM segment stands for; an unknown segment is a general local business. */
export function businessTypes(segment: string | null): BusinessType[] {
  const mapped = KIT.lenses.segmentMap[String(segment ?? "").trim().toUpperCase()] ?? KIT.lenses.segmentMap["_default"];
  const list = (Array.isArray(mapped) ? mapped : []).filter((type): type is BusinessType => TYPES.includes(type as BusinessType));
  return list.length > 0 ? list : ["general"];
}

/** How much a problem is likely to hurt this business: the highest rating among its types. */
export function harmOf(code: string, types: readonly BusinessType[]): HarmLevel {
  const family = KIT.lensFamilyOf[code];
  const row = family === undefined ? undefined : KIT.lenses.harm[family];
  if (row === undefined) return "medium";
  const levels = KIT.lenses.levels;
  let best = 0;
  for (const type of types) best = Math.max(best, levels.indexOf(row[type] ?? "medium"));
  return (levels[best] ?? "medium") as HarmLevel;
}

export function momentOf(code: string): Moment | null {
  const moment = KIT.momentOf[code];
  return moment !== undefined && (MOMENTS as readonly string[]).includes(moment) ? (moment as Moment) : null;
}

/**
 * The parts of the kit that differ per lead. The rules that are the same for every lead (proof types, story choice,
 * strengths, moments) are in the agents' instructions instead: see `kitInstructions`.
 */
export type LeadKit = {
  readonly businessTypes: BusinessType[];
  /** Per confirmed problem signal: its moment, its harm for this business, and the facts to use. */
  readonly signalGuide: Readonly<Record<string, KitGuide & { readonly moment: Moment | null; readonly harm: HarmLevel }>>;
  /** The loss-logic cards that touch a confirmed signal. A card is usable only when its `requires` is met. */
  readonly cards: KitCard[];
  /** The only facts a message may cite: ids, approved wording, and what never to say. */
  readonly facts: LeadFact[];
};

/** Oldest research year allowed in outreach messages: drop pre-2023 studies so messages never cite outdated data (e.g. 2016). */
export const MIN_FACT_YEAR = 2023;

const YEAR_RE = /\b(19\d{2}|20\d{2})\b/g;

function yearsIn(text: string): number[] {
  return [...text.matchAll(YEAR_RE)].map((match) => Number(match[1]));
}

/** True when a fact does not rely on a pre-2023 study or require stating a pre-2023 year. */
export function isFreshFact(fact: KitFact): boolean {
  const sayYears = yearsIn(fact.say);
  if (sayYears.length > 0 && Math.max(...sayYears) < MIN_FACT_YEAR) return false;
  if (fact.mustStateYear) {
    const allYears = yearsIn(`${fact.say} ${fact.source}`);
    if (allYears.length > 0 && Math.max(...allYears) < MIN_FACT_YEAR) return false;
  }
  return true;
}

/** The slice of the kit one lead needs: its signals' guide entries, the cards that fit, and the fresh (2023+) facts they name. */
export function kitFor(problemCodes: readonly string[], segment: string | null): LeadKit {
  const types = businessTypes(segment);
  const freshId = (id: string): boolean => {
    const fact = KIT.facts[id];
    return fact !== undefined && isFreshFact(fact);
  };
  const signalGuide: Record<string, KitGuide & { moment: Moment | null; harm: HarmLevel }> = {};
  const factIds = new Set<string>(KIT.foundation.filter(freshId));
  for (const code of problemCodes) {
    const raw = KIT.guide[code] ?? { lead: [], also: [], strength: "no guide entry: no fact applies; describe the customer's moment" };
    const lead = raw.lead.filter(freshId);
    const also = raw.also.filter(freshId);
    signalGuide[code] = { ...raw, lead, also, moment: momentOf(code), harm: harmOf(code, types) };
    for (const id of [...lead, ...also.slice(0, MAX_BACKUPS)]) factIds.add(id);
  }
  const confirmed = new Set(problemCodes);
  const cards = KIT.cards.filter((card) => card.signals.some((code) => confirmed.has(code)));
  for (const card of cards) for (const id of card.supporting_facts) if (freshId(id)) factIds.add(id);
  return {
    businessTypes: types,
    signalGuide,
    cards,
    facts: [...factIds]
      .map((id) => KIT.facts[id])
      .filter((fact): fact is KitFact => fact !== undefined && isFreshFact(fact))
      .map(({ id, tier, type, claim, say, never, mustStateYear, source }) => ({ id, tier, type, claim, say, never, mustStateYear, source })),
  };
}

/** What the reviewer needs of the kit: the fact and card the draft used in full, and only an index of the other facts. */
export type ReviewKit = {
  readonly businessTypes: BusinessType[];
  readonly signalGuide: LeadKit["signalGuide"];
  /** The fact the draft cites, in full, or null. */
  readonly citedFact: LeadFact | null;
  /** The card the draft reasons from, in full, or null. */
  readonly lossCard: KitCard | null;
  /** Every other fact the writer could have cited: enough to judge whether a stronger tier fitted. */
  readonly otherFacts: { readonly id: string; readonly tier: string; readonly source: string }[];
  /** The ids of the other cards the writer had. */
  readonly otherCards: string[];
};

export function reviewKit(kit: LeadKit, citedFact: string, lossCard: string): ReviewKit {
  return {
    businessTypes: kit.businessTypes,
    signalGuide: kit.signalGuide,
    citedFact: kit.facts.find((fact) => fact.id === citedFact) ?? null,
    lossCard: kit.cards.find((card) => card.id === lossCard) ?? null,
    otherFacts: kit.facts.filter((fact) => fact.id !== citedFact).map(({ id, tier, source }) => ({ id, tier, source })),
    otherCards: kit.cards.filter((card) => card.id !== lossCard).map((card) => card.id),
  };
}

/** The parts of the kit that are the same for every lead, written once into the writer's and reviewer's instructions. */
export function kitInstructions(): string {
  const lines: string[] = [
    "# The fact kit: rules for every lead",
    "",
    `Kit version ${KIT.version} (${KIT.kitUpdated}). The per-lead part (signal guide, cards, facts) is in each task.`,
    "",
    "## Rules",
    ...KIT.rules.map((rule) => `- ${rule}`),
    ...Object.entries(KIT.libraryRules).map(([name, rule]) => `- ${name}: ${rule}`),
    "",
    "## The kinds of proof",
    ...KIT.proofTypes.map((proof) => `- **${proof.id}** (${proof.name}): word it as ${proof.wording}. ${proof.note}`),
    `- Owner check: ${KIT.ownerCheck}`,
    `- Stakes: ${KIT.stakesRule}`,
    "",
    "## Choosing the story",
    ...Object.entries(KIT.storyChoice).map(([name, text]) => `- ${name}: ${text}`),
    "",
    "## Moments",
    ...KIT.moments.list.map((moment) => `- \`${moment.id}\`: ${moment.name}`),
    ...KIT.moments.rules.map((rule) => `- ${rule}`),
    `- Example: ${KIT.moments.example}`,
    "",
    "## Strengths",
    ...KIT.strengths.rules.map((rule) => `- ${rule}`),
    ...KIT.strengths.list.map(
      (strength) =>
        `- \`${strength.code}\`: ${strength.check} Sets up: ${strength.pairs_with.join(", ")}. Shape: "${strength.line_shape}"` +
        (strength.cancels.length > 0 ? ` Cancels: ${strength.cancels.join(", ")}.` : ""),
    ),
  ];
  return lines.join("\n");
}

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

/** Every number in a text, normalised: no thousands commas, no trailing zero decimals. */
export function numbersIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(NUMBER)) {
    const plain = match[0].replace(/,/g, "").replace(/\.$/, "");
    found.add(plain);
    if (plain.includes(".")) found.add(plain.replace(/\.?0+$/, ""));
  }
  return found;
}
