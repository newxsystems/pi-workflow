// The first message to a lead tells one short story about its customers: one measured thing the business does well,
// the costliest finding we can prove and, when the lead has one, a second finding further along the same customer's
// path. One or two facts say how big that kind of loss is, and code adds a short introduction and an invitation to a
// call about the other issues.

import { SIGNAL_RULES } from "../rules.ts";
import { KIT, numbersIn, type LeadFact, type LeadKit } from "./kit.ts";

export const RECIPES = ["speed", "search", "phone", "broken", "cant-ask", "browse"] as const;
export type Recipe = (typeof RECIPES)[number];

/** What each recipe is about, as the writer and the reviewer are told it. */
export const RECIPE_NOTES: Readonly<Record<Recipe, string>> = {
  speed: "In Google's own mobile speed test, the home page takes many seconds to show its main content. Cost: most mobile visits are likely abandoned long before that.",
  search: "When we searched Google for their kind of business in their city, their website was not on the first page. Cost: most people who search for a business like theirs likely never see them.",
  phone: "On a phone, a page does not work properly: it slides sideways, the menu is unusable, or the first way to call or contact them is far down. Cost: phone visitors who cannot find what they need right away move on.",
  broken: "The site is down, or a main page shows code, template text or the theme's sample content where its own content should be. Cost: the visitor cannot see what they came for, or sees a site that looks unfinished.",
  "cant-ask": "A button the shop put there for asking about or buying a rug is broken: it opens an empty box, returns an error, or is disabled. Cost: the question never reaches them. Never a rug that simply shows no price: that is a normal choice in this trade.",
  browse: "Shoppers cannot look through the rugs on the site: photos with no names, sizes or pages of their own, or no rugs at all. Cost: most shoppers research online before they visit a store, and likely choose a showroom whose rugs they could look through first.",
};

/** The steps of one customer's path, in the order a message tells them. */
export const STAGES = ["find", "open", "see", "ask"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_NOTES: Readonly<Record<Stage, string>> = {
  find: "finding the business on Google",
  open: "opening its site on a phone",
  see: "looking at the rugs or the service on the site",
  ask: "asking about a rug, calling or booking",
};

/** The mobile load time in seconds that a SLOW_MOBILE evidence text gives first, or null. */
export function lcpSeconds(evidence: string): number | null {
  const match = evidence.replace(/ /g, " ").match(/(?:Largest Contentful Paint|\bLCP)[^0-9]{0,24}?(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)\b/i);
  return match === null ? null : Number(match[1]);
}

/** Slower is costlier: twenty seconds loses far more visits than five. */
function speedCost(evidence: string): number {
  const seconds = lcpSeconds(evidence);
  if (seconds === null) return 75;
  if (seconds >= 10) return 90;
  return seconds >= 6 ? 75 : 50;
}

/** "Can't ask" costs them only when the way to ask is itself broken. A rug with no price is normal in this trade. */
export function askIsBroken(evidence: string): boolean {
  return /HTTP 5\d\d|empty (grey |gray )?(modal|box|window|popup)|disabled|greyed|grayed|links? nowhere|goes nowhere|does nothing/i.test(evidence);
}

type OpenerRule = {
  readonly recipe: Recipe;
  readonly stage: Stage;
  /** How much the finding likely costs them, 0 to 100: the openers are told costliest first. */
  readonly cost: number | ((evidence: string) => number);
  /** Whether this lead's evidence makes the finding costly enough to tell. */
  readonly usable?: (evidence: string) => boolean;
  /** False when the finding may only follow a costlier one: template text alone is too small to lead with. */
  readonly leads?: boolean;
};

/**
 * The codes that may be told in a first message, each with its step on the customer's path and how costly it is.
 * Ties keep this order. Left out on purpose:
 * - NOT_IN_MAP_PACK: the map results depend on where the searcher stands, and the check ran from outside their city.
 * - NO_TAP_TO_CALL: phones turn a plain number into a link by themselves, so the owner can disprove it.
 * - BROKEN_LINKS: on these leads it is a footer or side link, not a main page.
 * - HOURS_MISMATCH, typos, old dates and design opinions: real, but small. They are among the "more issues" for the call.
 */
export const OPENER_RULES: Readonly<Record<string, OpenerRule>> = {
  SITE_DOWN: { recipe: "broken", stage: "open", cost: 100 },
  SLOW_MOBILE: { recipe: "speed", stage: "open", cost: speedCost },
  NOT_ON_PAGE_ONE: { recipe: "search", stage: "find", cost: 85 },
  GALLERY_ONLY: { recipe: "browse", stage: "see", cost: 70 },
  NO_STOCK_ONLINE: { recipe: "browse", stage: "see", cost: 70 },
  PHONE_LAYOUT_BROKEN: { recipe: "phone", stage: "see", cost: 65 },
  HORIZONTAL_SCROLL: { recipe: "phone", stage: "see", cost: 65 },
  CONTACT_BELOW_FOLD: { recipe: "phone", stage: "ask", cost: 60 },
  PLACEHOLDER_TEXT: { recipe: "broken", stage: "see", cost: 60, leads: false },
  CATALOG_NO_CHECKOUT: { recipe: "cant-ask", stage: "ask", cost: 55, usable: askIsBroken },
};

/** Recipes whose cost must be backed by a cited fact whenever the kit has one for the finding. */
export const NEEDS_FACT: ReadonlySet<Recipe> = new Set(["speed", "search", "phone", "browse"]);

const CODE_ORDER = Object.keys(OPENER_RULES);

export type Opener = {
  readonly code: string;
  /** False when it may only be the second finding of a story. */
  readonly leads: boolean;
  readonly recipe: Recipe;
  readonly stage: Stage;
  readonly cost: number;
  readonly evidence: string | null;
  readonly evidenceFile: string | null;
  /** The facts that may back this finding's cost: approved wording, limits, source. */
  readonly facts: LeadFact[];
};

/** A fact whose own limits keep it away from a local business's searches is not offered for one. */
function usableForLocal(fact: LeadFact): boolean {
  return !/local (queries|service queries)/i.test(String(fact.never ?? ""));
}

/** The problem codes a confirmed strength makes untrue to argue: a shop in the map results is not "hard to find". */
export function cancelledBy(strengthCodes: readonly string[]): Set<string> {
  const cancelled = new Set<string>();
  for (const strength of KIT.strengths.list) {
    if (strengthCodes.includes(strength.code)) for (const code of strength.cancels) cancelled.add(code);
  }
  if (strengthCodes.includes("FAST_MOBILE")) cancelled.add("SLOW_MOBILE");
  return cancelled;
}

type SignalLike = { readonly code: string; readonly evidence: string | null; readonly evidenceFile: string | null };

/** The confirmed findings that may be told in a first message, costliest first, each with the facts that may back it. */
export function openersOf(signals: readonly SignalLike[], usedLeads: readonly string[], kit: LeadKit, strengthCodes: readonly string[] = []): Opener[] {
  const facts = new Map(kit.facts.map((fact) => [fact.id, fact]));
  const cancelled = cancelledBy(strengthCodes);
  return signals
    .filter((signal) => {
      const rule = OPENER_RULES[signal.code];
      if (rule === undefined || usedLeads.includes(signal.code) || cancelled.has(signal.code)) return false;
      return rule.usable === undefined || rule.usable(signal.evidence ?? "");
    })
    .map((signal) => {
      const rule = OPENER_RULES[signal.code]!;
      const guide = kit.signalGuide[signal.code];
      // Broken pages and buttons have no study that measures their loss: the quoted page is the proof, and a study
      // about something else (spelling, "research online") would weaken it.
      const ids = NEEDS_FACT.has(rule.recipe) ? [...(guide?.lead ?? []), ...(guide?.also ?? [])] : [];
      return {
        code: signal.code,
        recipe: rule.recipe,
        stage: rule.stage,
        cost: typeof rule.cost === "number" ? rule.cost : rule.cost(signal.evidence ?? ""),
        leads: rule.leads !== false,
        evidence: signal.evidence,
        evidenceFile: signal.evidenceFile,
        facts: ids.map((id) => facts.get(id)).filter((fact): fact is LeadFact => fact !== undefined && usableForLocal(fact)),
      };
    })
    .sort((left, right) => right.cost - left.cost || CODE_ORDER.indexOf(left.code) - CODE_ORDER.indexOf(right.code));
}

/**
 * The findings a first message tells: the costliest, and the costliest at another step of the customer's path, so
 * the second makes the same loss bigger ("hard to find, and slow for the few who do"). Two findings at the same step
 * say the same thing twice, so a lead with one step gets one finding. Costliest first.
 */
export function storyOf(openers: readonly Opener[]): Opener[] {
  const lead = openers.find((opener) => opener.leads);
  if (lead === undefined) return [];
  const second = openers.find((opener) => opener !== lead && opener.stage !== lead.stage);
  return second === undefined ? [lead] : [lead, second];
}

/** The story's findings in the order a customer meets them, the order the message tells them. */
export function tellingOrder<T extends { readonly stage: Stage }>(story: readonly T[]): T[] {
  return [...story].sort((left, right) => STAGES.indexOf(left.stage) - STAGES.indexOf(right.stage));
}

type StrengthRule = {
  /** Lower is stronger: the order the strengths are offered in. */
  readonly rank: number;
  /** The steps it contradicts: a shop Google shows first is not "hard to find", a fast page is not "slow". */
  readonly clashes: readonly Stage[];
  readonly use: string;
};

/** The strengths a first message may open with. Real photos and specialty are left out: they are the shop's own claim. */
export const STRENGTH_RULES: Readonly<Record<string, StrengthRule>> = {
  RANKS_WELL: {
    rank: 1,
    clashes: ["find"],
    use: "Google already shows them near the top of the map for their search. The site then loses the people Google sends. Say it as our search: the exact query, quoted, and the position.",
  },
  STRONG_REVIEWS: {
    rank: 2,
    clashes: [],
    use: "Their customers rate them highly. Give the rating and the number of Google reviews exactly as the evidence gives them. The site then fails the people who read those reviews.",
  },
  FAST_MOBILE: {
    rank: 3,
    clashes: ["open"],
    use: "Their home page is fast on a phone. Give the score out of 100 in Google's own mobile speed test. Best before a finding about what visitors then cannot see or do.",
  },
  LONG_ESTABLISHED: {
    rank: 4,
    clashes: [],
    use: "How long they have been in business, as the evidence quotes it. The weakest strength: choose it only when no other is offered.",
  },
};

export type UsableStrength = { readonly code: string; readonly evidence: string; readonly use: string };

/** The confirmed strengths that fit this story, strongest first. */
export function strengthsFor(strengths: readonly { readonly code: string; readonly evidence: string | null }[], story: readonly Opener[]): UsableStrength[] {
  const stages = new Set(story.map((opener) => opener.stage));
  return strengths
    .filter((strength) => {
      const rule = STRENGTH_RULES[strength.code];
      return rule !== undefined && (strength.evidence ?? "").trim() !== "" && !rule.clashes.some((stage) => stages.has(stage));
    })
    .sort((left, right) => STRENGTH_RULES[left.code]!.rank - STRENGTH_RULES[right.code]!.rank)
    .map((strength) => ({ code: strength.code, evidence: strength.evidence ?? "", use: STRENGTH_RULES[strength.code]!.use }));
}

/** Findings that do not count as an issue to show them: a question to ask, or a check we cannot stand behind yet. */
const NOT_COUNTED: ReadonlySet<string> = new Set(["NO_CREDENTIALS", "NO_TAP_TO_CALL", "NOT_IN_MAP_PACK"]);

/** How many other confirmed problems the call can cover: every real problem the message does not tell. */
export function moreIssues(problemCodes: readonly string[], used: readonly string[]): number {
  return problemCodes.filter((code) => {
    const rule = SIGNAL_RULES[code];
    return rule !== undefined && rule.strength !== true && rule.outreachWeight >= 1 && !NOT_COUNTED.has(code) && !used.includes(code);
  }).length;
}

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
}

function runs(text: string, size: number): Set<string> {
  const list = tokens(text);
  const out = new Set<string>();
  for (let index = 0; index + size <= list.length; index++) out.add(list.slice(index, index + size).join(" "));
  return out;
}

/**
 * The "likely" sentences copied from the prompt's examples. That sentence must be written for this business; the
 * required framings ("in Google's own mobile speed test", "when we searched") and a fact's approved wording are free to
 * repeat, so only sentences saying what it likely means for them are compared, and runs a fact allows are ignored.
 */
export function copiedFromExamples(main: string, examples: string, allowed: string): string[] {
  const fromFacts = runs(allowed, 6);
  const fromExamples = runs(examples, 6);
  return sentences(main)
    .filter((sentence) => /\blikely\b/i.test(sentence))
    .filter((sentence) => ![...runs(sentence, 6)].some((run) => fromFacts.has(run)))
    .filter((sentence) => [...runs(sentence, 6)].some((run) => fromExamples.has(run)));
}

/** Whether the message opens with this strength: its first sentence shares a number or four words in a row with the evidence. */
export function opensWith(main: string, evidence: string): boolean {
  const first = sentences(main)[0] ?? "";
  const evidenceNumbers = numbersIn(evidence);
  if ([...numbersIn(first)].some((number) => evidenceNumbers.has(number))) return true;
  const evidenceRuns = runs(evidence, 4);
  return [...runs(first, 4)].some((run) => evidenceRuns.has(run));
}

/** The closing paragraph: who we are and the invitation, short, always at the end. One per lead, so a batch varies. */
const CLOSINGS: readonly ((more: number) => string)[] = [
  (more) => `We're newxsystems, a small web studio. We found ${more} more issues on your site and can walk you through them on a short call. Would that be useful?`,
  (more) => `This is newxsystems, a web design studio for small businesses. There are ${more} more issues on your site we'd like to show you. Could we set up a short call?`,
  (more) => `We're newxsystems, and we build websites for small businesses. We found ${more} other issues on your site as well. Would a short call to go through them help?`,
  (more) => `I'm writing from newxsystems, a small web studio. Your site has ${more} more issues we can show you on a short call or in a meeting. Would you be open to that?`,
];
const CLOSING_FEW = "We're newxsystems, a small web studio, and we'd be glad to walk you through what we found on a short call. Would that be useful?";

export function closingFor(companyId: string, more: number): string {
  if (more < 2) return CLOSING_FEW;
  let hash = 0;
  for (const char of companyId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return CLOSINGS[hash % CLOSINGS.length]!(more);
}

/** The whole message: a greeting, the writer's part, the closing and the sign-off. */
export function assemble(main: string, closing: string): string {
  return `Hi,\n\n${main.trim()}\n\n${closing}\n\nnewxsystems`;
}

/** The limits of the writer's part (the greeting, closing and sign-off are added by code) and of the whole message. */
export const FIRST_LIMITS = { mainWords: 115, totalWords: 155, sentenceWords: 30 } as const;

/** Words and phrases that make a first message read like a stock pitch, or that overstate what we know. */
const BANNED: readonly [RegExp, string][] = [
  [/near me|search .{0,40} on your phone|see who (comes up|appears)/i, "asking them to run a search"],
  [/map pack|\bSEO\b|\bLCP\b|largest contentful|viewport|shortcode|tel: ?link|\bCTA\b|above the fold|below the fold|\bCLS\b|core web vitals|PageSpeed|Lighthouse|\borganic\b/i, "web jargon"],
  [/clearly trust|great (shop|reviews|work)|beautiful|impressive|love your|amazing|stunning|excellent|wonderful|fantastic|congratulations/i, "a compliment"],
  [/\d+(\.\d+)?% of (your|their) (visitors|customers|traffic|sales|buyers|callers)/i, "a study's percentage turned into their own visitors"],
  [/revenue|\$\s?\d|dollars|lost sales/i, "money we cannot know"],
  [/hope (this|you)|reach(ing)? out|just following|touch base|quick question/i, "a stock pitch phrase"],
  [/\bLSA\b|\bNN\/?g\b/, "initials an owner will not know: write the source's full name"],
  [/\btoday\b|\brecently\b|this (week|morning)/i, "when we checked"],
  [/\b(glorious|premier|finest|exclusive|world[- ]class|best in|number one)\b|#1\b/i, "their own marketing words quoted back to them: say it plainly, with the year or the number of years"],
  [/add to cart|checkout|shopping cart|\bno cart\b/i, "a missing cart or checkout: rug shops rarely sell online, so the owner will dismiss it"],
];

function sentences(text: string): string[] {
  return text
    .replace(/"[^"]*"|“[^”]*”/g, (quote) => quote.replace(/[.!?]/g, ""))
    .replace(/(\d)\.(\d)/g, "$1,$2")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

export function words(text: string): number {
  return text.trim() === "" ? 0 : text.trim().split(/\s+/).length;
}

/** The readability rules: the writer's part, then the whole message. */
export function readabilityIssues(main: string, full: string): string[] {
  const issues: string[] = [];
  const count = words(main);
  if (count > FIRST_LIMITS.mainWords) issues.push(`Your part has ${count} words; keep it to ${FIRST_LIMITS.mainWords} or fewer.`);
  if (words(full) > FIRST_LIMITS.totalWords) issues.push(`The whole message has ${words(full)} words; it must stay under ${FIRST_LIMITS.totalWords}.`);
  for (const sentence of sentences(main)) {
    if (words(sentence) > FIRST_LIMITS.sentenceWords) {
      issues.push(`This sentence has ${words(sentence)} words; split or shorten it to ${FIRST_LIMITS.sentenceWords} or fewer: "${sentence}"`);
    }
  }
  if (main.includes("?")) issues.push("Your part asks no question: the closing that code adds asks the only one.");
  if (/newxsystems/i.test(main)) issues.push("Do not introduce us or sign off: code adds the introduction, the invitation and the sign-off at the end.");
  if (/^\s*(hi|hello|dear|hey)\b/i.test(main)) issues.push("Do not write a greeting: code adds \"Hi,\".");
  if (/[;!]|\(|\)/.test(main.replace(/\[[^\]]*\]/g, ""))) issues.push("No semicolons, brackets or exclamation marks.");
  for (const [pattern, what] of BANNED) {
    const match = main.match(pattern);
    if (match) issues.push(`Remove ${what}: "${match[0]}".`);
  }
  return issues;
}
