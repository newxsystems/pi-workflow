// The first message to a lead tells one short, verifiable story about its customers: one measured thing the business
// does well, the sharpest 5-second-verifiable finding we can prove, and (when the lead has another strong concrete one
// at a different step) a second finding. Code chooses the story, the single best strength, the personalized greeting,
// the give-first closing, and the human sign-off so the cheap writing model only has to write 3-5 plain sentences.

import { SIGNAL_RULES } from "../rules.ts";
import { KIT, numbersIn, type LeadFact, type LeadKit } from "./kit.ts";

export const RECIPES = [
  "broken",
  "broken-link",
  "cant-ask",
  "placeholder",
  "phone",
  "hours",
  "browse",
  "search",
  "speed",
  "no-site",
  "copy",
  "stale",
  "dated",
  "tap-to-call",
] as const;
export type Recipe = (typeof RECIPES)[number];

/** What each recipe is about, as the writer and the reviewer are told it. */
export const RECIPE_NOTES: Readonly<Record<Recipe, string>> = {
  broken: "The site does not load at all. Explain plainly that visitors cannot reach the business online.",
  "broken-link": "A prominent menu, homepage, or navigation link returns a page-not-found error, loops on an old address, or sends visitors to the wrong page. Explain plainly that customers clicking it hit a dead end instead of the page they wanted.",
  "cant-ask": "A button or link the shop put on a rug page for asking or purchasing is broken, disabled, or opens an empty box. Explain plainly that a visitor who picked a rug cannot get their question through from that page. Never mention a missing cart, checkout, or online price as a flaw.",
  placeholder: "A public customer-facing page still prints raw theme code, default template instructions, sample filler text, leftover editor notes, or 'Coming soon' placeholders where real info belongs. Quote the exact text and name the page.",
  phone: "On a phone, an inquiry form or page overflows sideways off the screen, the layout breaks, or the phone number and contact option are hidden many screens down. Explain plainly what a phone visitor struggles to see or use.",
  hours: "The opening hours on the website disagree with the hours on the Google listing. Quote both sets of hours clearly so the owner can see the exact conflict; customers who check before visiting risk arriving when the shop is closed or assuming it is closed.",
  browse: "Shoppers cannot look through the rugs on the site: photos with only codes and no names or sizes, or no rugs shown at all. Never criticize missing prices (hiding prices is normal in this trade). Back with the 2026 shopping-research fact.",
  search: "When we searched Google for their kind of business in their city, their website did not appear on the first page (or first two pages). State the exact query and back with BrightLocal's 2025 local-search survey.",
  speed: "In Google's mobile speed test, the home page takes longer than Google's 4-second 'poor' line to show its main content. State the measured seconds and the 4-second line plainly; never cite outdated 2016 studies.",
  "no-site": "The business has no website of its own: its Google listing shows no website, or the listed address opens a parked or dead domain page. Say exactly what the evidence shows a customer finds when they look the business up. Never say they cannot be found or are invisible: they are on Google, just without a site of their own. Back with the 2025 DreamHost fact.",
  copy: "Text that customers read on the site has wrong or broken English. Quote the exact words and name the page they are on. Never call the writing bad, sloppy, or unprofessional, and never rewrite it for them: the quote speaks for itself.",
  stale: "The site shows its age in plain sight: an old copyright year (sometimes beside a current one), or news, posts, or dates that are years old. Say where it sits and that it is old, in words: never write a year before 2023 (\"the copyright line at the top of your home page still shows an old year\", \"the newest post on your News page is several years old\"). Never say the business looks closed or abandoned.",
  dated: "The design looks old in ways the evidence names, such as text set as images, a photo header that fills the first screen, or old fonts and layout. Name one or two of those markers plainly. Never call the site ugly, outdated, old-fashioned, or unprofessional: describe it and let the owner judge.",
  "tap-to-call": "On a phone, the phone number on the site is plain text: tapping it does not start a call, so a visitor has to dial it by hand. Say where the number sits. Never say customers cannot call: they can, it just takes more effort.",
};

/** The steps of one customer's path, in the order a message tells them. */
export const STAGES = ["find", "open", "see", "ask", "visit"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_NOTES: Readonly<Record<Stage, string>> = {
  find: "finding the business on Google",
  open: "opening its site on a phone",
  see: "looking at the pages, services, or rugs on the site",
  ask: "asking about a rug, calling, or sending an inquiry",
  visit: "checking opening hours before visiting or dropping off a rug",
};

/** The mobile load time in seconds that a SLOW_MOBILE evidence text gives first, or null. */
export function lcpSeconds(evidence: string): number | null {
  const match = evidence.replace(/\u00a0/g, " ").match(/(?:Largest Contentful Paint|\bLCP)[^0-9]{0,24}?(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)\b/i);
  return match === null ? null : Number(match[1]);
}

function speedCost(evidence: string): number {
  const seconds = lcpSeconds(evidence);
  if (seconds !== null && seconds >= 10) return 55;
  return 50;
}

/** "Can't ask" costs them only when the way to ask is itself broken. A rug with no price is normal in this trade. */
export function askIsBroken(evidence: string): boolean {
  return /HTTP 5\d\d|empty (grey |gray )?(modal|box|window|popup)|disabled|greyed|grayed|links? nowhere|goes nowhere|does nothing/i.test(evidence);
}

/**
 * Broken links qualify only when a prominent customer-facing link is affected (header/main menu, homepage card/tile,
 * pricing/service page, or redirect loop across main site links). Footer social links (e.g. Google+) or a lone footer
 * privacy link are excluded.
 */
export function brokenLinkIsCustomerFacing(evidence: string): boolean {
  const footerOnly =
    /plus\.google\.com|footer social|footer line reads.*Privacy Policy/i.test(evidence) &&
    !/header|main menu|homepage|home page.*tile|pricing page|ERR_TOO_MANY_REDIRECTS/i.test(evidence);
  if (footerOnly) return false;
  return /header|main menu|nav|homepage|home page|pricing page|service|ERR_TOO_MANY_REDIRECTS|HTTP 404/i.test(evidence);
}

/**
 * Placeholder text qualifies when it sits on a customer-facing linked page (not orphan unlinked demo pages when the
 * evidence explicitly notes they are unlinked, and not a footer copyright shortcode alone).
 */
export function placeholderIsCustomerFacing(evidence: string): boolean {
  if (/only linked ones/i.test(evidence)) return false;
  if (/copyright_date_script/i.test(evidence) && !/Request For a Quote|quotelist|dvin-wcql-form/i.test(evidence)) return false;
  return true;
}

/** Severe visible placeholders (broken shortcodes, theme instructions, shipping jokes, catalog "Coming soon", editor notes) rank highest. */
function placeholderCost(evidence: string): number {
  if (/shortcode|\[[a-z_-]+\]|Theme Setting|collect your rug|Coming soon|drafting notes|\(link to /i.test(evidence)) return 90;
  return 78;
}

/** Multi-day or open-vs-closed hours mismatches outrank minor single-day half-hour differences. */
function hoursCost(evidence: string): number {
  if (/other (?:five|six) open days match|only (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday) differs/i.test(evidence)) {
    return 60;
  }
  if (
    /all seven days|seven days differ|disagree on (?:two|three|four|five|six|seven) days|five weekdays|all five weekdays|days that differ:.*monday|monday.{0,20}friday.{0,40}close|by appointment.{0,120}(?:closed|9 am)/i.test(
      evidence,
    )
  ) {
    return 80;
  }
  return 65;
}

type OpenerRule = {
  readonly recipe: Recipe;
  readonly stage: Stage;
  /** Priority 0 to 100: concrete 5-second-verifiable issues rank above abstract speed/search metrics. */
  readonly cost: number | ((evidence: string) => number);
  /** Whether this lead's evidence makes the finding strong enough for a first message. */
  readonly usable?: (evidence: string) => boolean;
  /** False when the finding may only follow a stronger one. */
  readonly leads?: boolean;
};

/**
 * The codes that may be told in a first message, prioritized by how concrete and immediately verifiable they are
 * when a shop owner opens their own phone or browser.
 * Owner decision 2026-12-08: bad copy, an old copyright year, years-old content, a dated design, a number that cannot
 * be tapped and a slow mobile site are real problems that may open a message. They rank below every concrete bug, so
 * a lead that has one still leads with it.
 * Left out on purpose:
 * - NOT_IN_MAP_PACK: map results depend on searcher location, and checks ran outside their city.
 * - SERVICES_ONLY: it says what the business is (it sells services, no rugs), not a fault of its site.
 * - Other weight-1 technical nitpicks (STALE_IMAGES, HAND_BUILT, NO_CREDENTIALS, etc.).
 */
export const OPENER_RULES: Readonly<Record<string, OpenerRule>> = {
  SITE_DOWN: { recipe: "broken", stage: "open", cost: 100 },
  // A business with no site has no other website finding: research skips the site checks for it.
  NO_WEBSITE: { recipe: "no-site", stage: "find", cost: 90 },
  BROKEN_LINKS: { recipe: "broken-link", stage: "see", cost: 95, usable: brokenLinkIsCustomerFacing },
  CATALOG_NO_CHECKOUT: { recipe: "cant-ask", stage: "ask", cost: 92, usable: askIsBroken },
  PLACEHOLDER_TEXT: { recipe: "placeholder", stage: "see", cost: placeholderCost, usable: placeholderIsCustomerFacing },
  PHONE_LAYOUT_BROKEN: { recipe: "phone", stage: "see", cost: 88 },
  HORIZONTAL_SCROLL: { recipe: "phone", stage: "see", cost: 85 },
  CONTACT_BELOW_FOLD: { recipe: "phone", stage: "ask", cost: 83 },
  HOURS_MISMATCH: { recipe: "hours", stage: "visit", cost: hoursCost },
  GALLERY_ONLY: { recipe: "browse", stage: "see", cost: 75 },
  NO_STOCK_ONLINE: { recipe: "browse", stage: "see", cost: 75 },
  NO_TAP_TO_CALL: { recipe: "tap-to-call", stage: "ask", cost: 70 },
  BAD_COPY: { recipe: "copy", stage: "see", cost: 68 },
  NOT_ON_PAGE_ONE: { recipe: "search", stage: "find", cost: 65 },
  OLD_DATED_CONTENT: { recipe: "stale", stage: "see", cost: 64 },
  STALE_COPYRIGHT: { recipe: "stale", stage: "see", cost: 60 },
  // A different step from the copy and stale findings, so a story can pair it with one of them.
  DATED_DESIGN: { recipe: "dated", stage: "open", cost: 58 },
  // Confirmed only over Google's 4-second "poor" line (SIGNAL_RULES), which is enough to tell it.
  SLOW_MOBILE: { recipe: "speed", stage: "open", cost: speedCost },
};

/**
 * Recipes whose cost benefits from one clean, recent cited fact when leading the message.
 * Concrete bugs (broken links, broken ask buttons, live shortcodes, hours mismatches, cut-off forms) speak for
 * themselves and should NOT be padded with academic surveys.
 */
export const NEEDS_FACT: ReadonlySet<Recipe> = new Set(["browse", "search", "speed", "no-site"]);

/** Outdated or academic facts we never cite in first messages (e.g., Google's 2016 3G-era mobile study, Verisign 2015 and 2020). */
const EXCLUDED_FIRST_FACTS: ReadonlySet<string> = new Set(["02-speed-01", "07-broken-11", "07-broken-07", "01-reach-01", "01-reach-02"]);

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
  /** The facts that may back this finding's cost: approved wording, limits, source. Empty for self-evident bugs. */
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

/** The confirmed findings that may be told in a first message, strongest first, each with any applicable facts. */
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
      const ids = NEEDS_FACT.has(rule.recipe) ? [...(guide?.lead ?? []), ...(guide?.also ?? [])] : [];
      return {
        code: signal.code,
        recipe: rule.recipe,
        stage: rule.stage,
        cost: typeof rule.cost === "number" ? rule.cost : rule.cost(signal.evidence ?? ""),
        leads: rule.leads !== false,
        evidence: signal.evidence,
        evidenceFile: signal.evidenceFile,
        facts: ids
          .filter((id) => !EXCLUDED_FIRST_FACTS.has(id))
          .map((id) => facts.get(id))
          .filter((fact): fact is LeadFact => fact !== undefined && usableForLocal(fact)),
      };
    })
    .sort((left, right) => right.cost - left.cost || CODE_ORDER.indexOf(left.code) - CODE_ORDER.indexOf(right.code));
}

/**
 * The 1-2 findings a first message tells: the sharpest verifiable finding, plus a second strong finding at a
 * different step of the customer's path. Concrete bugs (cost >= 80) only pair with another concrete finding (>= 70)
 * so we never dilute a great catch with a weak speed or search claim.
 */
export function storyOf(openers: readonly Opener[]): Opener[] {
  const lead = openers.find((opener) => opener.leads);
  if (lead === undefined) return [];
  const minSecond = lead.cost >= 80 ? 70 : lead.cost >= 75 ? 65 : 55;
  const second = openers.find((opener) => opener !== lead && opener.stage !== lead.stage && opener.cost >= minSecond);
  return second === undefined ? [lead] : [lead, second];
}

/** The story's findings in the order a customer meets them, the order the message tells them. */
export function tellingOrder<T extends { readonly stage: Stage }>(story: readonly T[]): T[] {
  return [...story].sort((left, right) => STAGES.indexOf(left.stage) - STAGES.indexOf(right.stage));
}

type StrengthRule = {
  /** Lower is stronger: code pre-picks the single best fitting strength for the writer. */
  readonly rank: number;
  /** The steps it contradicts: a shop Google shows first is not "hard to find". */
  readonly clashes: readonly Stage[];
  readonly use: string;
};

/**
 * The positive facts a first message may open with. FAST_MOBILE is excluded on purpose: opening with a speed score
 * feels unnatural to rug shop owners.
 */
export const STRENGTH_RULES: Readonly<Record<string, StrengthRule>> = {
  RANKS_WELL: {
    rank: 1,
    clashes: ["find"],
    use: "Google already shows them near the top of the map for their local search. State the exact query in quotes and their position plainly (first, third, or only result).",
  },
  STRONG_REVIEWS: {
    rank: 2,
    clashes: [],
    use: "Their customers rate them highly on Google. Give the exact rating and review count from the evidence.",
  },
  LONG_ESTABLISHED: {
    rank: 3,
    clashes: [],
    use: "How long they have been in business, stated naturally (e.g. 'With 23+ years in business' or 'Since 1978, ...'). Never write 'Your About page says' or quote marketing adjectives.",
  },
  REAL_PHOTOS: {
    rank: 4,
    clashes: [],
    use: "They show real photos of their own showroom or rugs (not stock images). State plainly what the photos show.",
  },
};

export type UsableStrength = { readonly code: string; readonly evidence: string; readonly use: string };

/** Code pre-picks the single best confirmed strength that fits this story (0 or 1 item) so the writer never has to choose. */
export function strengthsFor(strengths: readonly { readonly code: string; readonly evidence: string | null }[], story: readonly Opener[]): UsableStrength[] {
  const stages = new Set(story.map((opener) => opener.stage));
  const best = strengths
    .filter((strength) => {
      const rule = STRENGTH_RULES[strength.code];
      return rule !== undefined && (strength.evidence ?? "").trim() !== "" && !rule.clashes.some((stage) => stages.has(stage));
    })
    .sort((left, right) => STRENGTH_RULES[left.code]!.rank - STRENGTH_RULES[right.code]!.rank)[0];
  if (best === undefined) return [];
  return [{ code: best.code, evidence: best.evidence ?? "", use: STRENGTH_RULES[best.code]!.use }];
}

/** What the screenshot a message may offer shows: their own site, the Google results, or none exists. */
export type Screenshot = "site" | "search" | "none";

/**
 * The screenshot the story can genuinely offer: an image the research saved, named by a finding's evidence file or
 * evidence text. The word "screenshot" alone proves nothing ("No screenshot: the failure is not a visible page").
 * A search finding's image shows the Google results, not their site.
 */
export function storyScreenshot(
  used: readonly { readonly recipe: Recipe; readonly evidence: string | null; readonly evidenceFile: string | null }[],
  evidenceNames: readonly string[],
): Screenshot {
  const images = evidenceNames.filter((name) => /\.(?:png|jpe?g|webp)$/i.test(name));
  const shown = used.filter((finding) =>
    images.some((name) => (finding.evidenceFile ?? "").includes(name) || (finding.evidence ?? "").includes(name)),
  );
  if (shown.some((finding) => finding.recipe !== "search")) return "site";
  return shown.length > 0 ? "search" : "none";
}

/** Findings that do not count as an issue to show them: a question to ask, or a check we cannot stand behind yet. */
const NOT_COUNTED: ReadonlySet<string> = new Set(["NO_CREDENTIALS", "NO_TAP_TO_CALL", "NOT_IN_MAP_PACK"]);

/** Kept for compatibility/analytics: how many other non-cancelled confirmed problems exist beyond the body. */
export function moreIssues(problemCodes: readonly string[], used: readonly string[], strengthCodes: readonly string[] = []): number {
  const cancelled = cancelledBy(strengthCodes);
  return problemCodes.filter((code) => {
    const rule = SIGNAL_RULES[code];
    return (
      rule !== undefined &&
      rule.strength !== true &&
      rule.outreachWeight >= 1 &&
      !NOT_COUNTED.has(code) &&
      !cancelled.has(code) &&
      !used.includes(code)
    );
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
 * Sentences copied from the prompt's examples. Only the impact/consequence sentences are checked, ignoring approved
 * fact wording so the model writes the business consequence in its own words.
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

export type ClosingOptions = {
  readonly companyId: string;
  readonly form: boolean;
  readonly screenshot: Screenshot;
  /** The business has no website: nothing on "your site" to point at. */
  readonly noSite: boolean;
  readonly senderEmail?: string;
};

function pickVariant<T>(companyId: string, variants: readonly T[]): T {
  let hash = 0;
  for (const char of companyId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return variants[hash % variants.length]!;
}

/**
 * Give-first, zero-spam closing assembled by code.
 * On contact forms, explicitly invites the owner to email us back (naming senderEmail when configured).
 * Never promises a screenshot unless one actually exists for the finding, and never says "Your site has N more issues".
 */
export function closingFor(options: ClosingOptions): string {
  const email = (options.senderEmail ?? "").trim();
  const emailCue = email ? `email me at ${email}` : "email me back";
  const replyCue = email ? `email me at ${email}` : "reply by email";
  if (options.noSite) {
    // Nothing on a site to screenshot or fix: offer the notes on what a customer finds instead.
    const cue = options.form ? `just ${replyCue}` : `just reply "yes"`;
    return pickVariant(options.companyId, [
      `I noted what a customer finds when they look your business up on Google. If you'd like me to send the notes over, ${cue}, no strings attached.`,
      `I wrote down exactly what shows up when someone searches for your business. If you'd like the notes, ${cue}, no strings attached.`,
    ]);
  }
  if (options.form) {
    if (options.screenshot === "search") {
      return pickVariant(options.companyId, [
        `I saved a screenshot of those Google results with the exact search. If you'd like me to send it over, just ${replyCue}, no strings attached.`,
        `I kept a screenshot of that Google search and the exact query. Just ${emailCue} if you'd like me to send them over, no strings attached.`,
      ]);
    }
    if (options.screenshot === "site") {
      return pickVariant(options.companyId, [
        `I took a quick screenshot of this while looking at your site. If you'd like me to send it over with the exact page details so whoever handles your site can fix it, just ${replyCue}, no strings attached.`,
        `I saved a screenshot and the exact details while checking your site. Just ${emailCue} if you'd like me to send them over, no strings attached.`,
        `I captured a quick screenshot of this on your site. Want me to send it over along with the exact links so your team can fix it? Just ${replyCue}, no strings attached.`,
      ]);
    }
    return pickVariant(options.companyId, [
      `I wrote down the exact links and details so whoever manages your site can fix this quickly. If you'd like me to send them over, just ${replyCue}, no strings attached.`,
      `I noted the exact pages and links while checking your site. Just ${emailCue} if you'd like me to send the notes over, no strings attached.`,
    ]);
  }
  if (options.screenshot === "search") {
    return pickVariant(options.companyId, [
      `I saved a screenshot of those Google results with the exact search. Reply "yes" if you'd like me to send it over, no strings attached.`,
      `I kept a screenshot of that Google search and the exact query. Want me to send them over? Just reply "yes", no strings attached.`,
    ]);
  }
  if (options.screenshot === "site") {
    return pickVariant(options.companyId, [
      `I took a quick screenshot of this while looking at your site. Reply "yes" if you'd like me to send it over with the exact page details, no strings attached.`,
      `I saved a screenshot and the exact details so whoever manages your site can fix this quickly. Want me to send them over? Just reply "yes", no strings attached.`,
    ]);
  }
  return pickVariant(options.companyId, [
    `I wrote down the exact links and details so whoever manages your site can fix this quickly. Reply "yes" if you'd like me to send them over, no strings attached.`,
    `I noted the exact pages and links while checking your site. Want me to send the notes over? Just reply "yes", no strings attached.`,
  ]);
}

export type AssembleOptions = {
  readonly firstName: string | null;
  readonly main: string;
  readonly closing: string;
  readonly form: boolean;
  readonly senderName: string;
  readonly senderWebsite: string;
  readonly senderEmail?: string;
  readonly senderPostalAddress?: string;
};

/** The whole message: simple "Hi," on contact forms (or personal greeting on emails), writer's part, closing, sign-off. */
export function assemble(options: AssembleOptions): string {
  const greeting = options.form ? "Hi," : options.firstName ? `Hi ${options.firstName},` : "Hi there,";
  const email = (options.senderEmail ?? "").trim();
  const postal = (options.senderPostalAddress ?? "").trim();
  const sigParts = ["newxsystems", "websites for rug businesses", options.senderWebsite];
  if (options.form && email) sigParts.push(email);
  if (!options.form && postal) sigParts.push(postal);
  const signoffLines = [options.senderName, sigParts.join(" · ")];
  if (!options.form) {
    signoffLines.push('If you\'d rather not hear from me, just reply "no" and I won\'t write again.');
  }
  return `${greeting}\n\n${options.main.trim()}\n\n${options.closing.trim()}\n\n${signoffLines.join("\n")}`;
}

/** The limits of the writer's part (the greeting, closing and sign-off are added by code) and of the whole message. */
export const FIRST_LIMITS = { mainWords: 115, totalWords: 185, sentenceWords: 32 } as const;

/** Words and phrases that make a first message read like a stock pitch, jargon, or overstatement. */
const BANNED: readonly [RegExp, string][] = [
  [/near me|search .{0,40} on your phone|see who (comes up|appears)/i, "asking them to run a search"],
  [
    /map pack|\bSEO\b|\bLCP\b|largest contentful|viewport|shortcode|tel: ?link|\bCTA\b|above the fold|below the fold|\bCLS\b|core web vitals|PageSpeed|Lighthouse|\borganic\b|scrollWidth|clientWidth|HTTP [45]\d\d|ERR_TOO_MANY_REDIRECTS|\b301\b|\bpx\b/i,
    "web jargon",
  ],
  [/clearly trust|great (shop|reviews|work)|beautiful|impressive|love your|amazing|stunning|excellent|wonderful|fantastic|congratulations/i, "a compliment"],
  [/\d+(\.\d+)?% of (your|their) (visitors|customers|traffic|sales|buyers|callers)/i, "a study's percentage turned into their own visitors"],
  [/revenue|\$\s?\d|dollars|lost sales/i, "money we cannot know"],
  [/hope (this|you)|reach(ing)? out|just following|touch base|quick question/i, "a stock pitch phrase"],
  [/\bLSA\b|\bNN\/?g\b/, "initials an owner will not know: write the source's full name"],
  [/\btoday\b|\brecently\b|this (week|morning)/i, "when we checked"],
  [/\b(glorious|premier|finest|exclusive|world[- ]class|best in|number one)\b|#1\b/i, "their own marketing words quoted back to them: say it plainly, with the year or the number of years"],
  [/add to cart|checkout|shopping cart|\bno cart\b/i, "a missing cart or checkout: rug shops rarely sell online, so the owner will dismiss it"],
  [/\b(?:no|without|missing|or) (?:online )?prices\b/i, "mentioning missing prices: rug shops hide prices on purpose, so the owner will dismiss it"],
  [/your (?:about page|site) (?:says|counts|states)\b/i, "robotic auditor phrasing ('Your About page says' / 'Your site counts'): state the business history naturally"],
];

function sentences(text: string): string[] {
  return text
    .replace(/"[^"]*"|“[^”]*”/g, (quote) => {
      // Keep a terminal period/question/exclamation right before the closing quote so American-style
      // quoted sentence endings (`...Inc." Next sentence`) still split cleanly into separate sentences.
      const inner = quote.slice(1, -1);
      const terminal = inner.match(/[.!?]+$/)?.[0] ?? "";
      const cleaned = inner.replace(/[.!?]/g, "");
      return `${quote[0]}${cleaned}${quote.at(-1)}${terminal}`;
    })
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
  // A quote from their site may end in a question mark: a `copy` finding quotes a heading as the site prints it.
  if (main.replace(/"[^"]*"/g, "").includes("?")) issues.push("Your part asks no question: the closing that code adds asks the only one.");
  if (/newxsystems/i.test(main)) issues.push("Do not introduce us or sign off: code adds the closing and sign-off at the end.");
  if (/^\s*(hi|hello|dear|hey)\b/i.test(main)) issues.push("Do not write a greeting: code adds the greeting.");
  if (/[;!—]|\(|\)/.test(main.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, ""))) {
    issues.push("No semicolons, em-dashes, parentheses, or exclamation marks outside quotes from their site.");
  }
  for (const [pattern, what] of BANNED) {
    const match = main.match(pattern);
    if (match) issues.push(`Remove ${what}: "${match[0]}".`);
  }
  return issues;
}
