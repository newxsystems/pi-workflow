// First-message framing, customer-facing signal hints, fact filtering, assembly, and truth/voice checks.
// The AI writer chooses the commercial story, hook, positioning, and CTA from the lead's verified data; code handles
// only the greeting/sign-off frame and deterministic safety checks.

import { KIT, type LeadFact, type LeadKit } from "./kit.ts";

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

/** Outdated or pre-2023 facts kept out of first messages (e.g., 2016 mobile study, 2015/2020 Verisign surveys). */
const EXCLUDED_FIRST_FACTS: ReadonlySet<string> = new Set([
  "02-speed-01",
  "07-broken-11",
  "07-broken-07",
  "01-reach-01",
  "01-reach-02",
]);

/** Signals excluded from first-message outreach because they are unreliable from a remote server or not flaws. */
export const EXCLUDED_FIRST_SIGNALS: ReadonlySet<string> = new Set([
  "NOT_IN_MAP_PACK",
  "SERVICES_ONLY",
  "CHANNEL_FOUND",
  "STILL_NO_CHANNEL",
]);

/** "Can't ask" costs them only when the way to ask is itself broken. A rug with no price is normal in this trade. */
export function askIsBroken(evidence: string): boolean {
  return /HTTP 5\d\d|empty (grey |gray )?(modal|box|window|popup)|disabled|greyed|grayed|links? nowhere|goes nowhere|does nothing/i.test(
    evidence,
  );
}

/** Prominent customer-facing broken links qualify; lone footer social (e.g. Google+) or privacy links do not. */
export function brokenLinkIsCustomerFacing(evidence: string): boolean {
  const footerOnly =
    /plus\.google\.com|footer social|footer line reads.*Privacy Policy/i.test(evidence) &&
    !/header|main menu|homepage|home page.*tile|pricing page|ERR_TOO_MANY_REDIRECTS/i.test(evidence);
  if (footerOnly) return false;
  return /header|main menu|nav|homepage|home page|pricing page|service|ERR_TOO_MANY_REDIRECTS|HTTP 404/i.test(evidence);
}

/**
 * Visible placeholder text qualifies only when real visitors encounter it on linked customer-facing pages.
 * Unlinked WordPress default pages (/sample-page/, /hello-world/ not in the menu) and footer copyright scripts are not.
 */
export function placeholderIsCustomerFacing(evidence: string): boolean {
  if (/not in the menu|unlinked|orphan|only linked ones|sitemap only/i.test(evidence)) return false;
  if (/copyright_date_script/i.test(evidence) && !/Request For a Quote|quotelist|dvin-wcql-form/i.test(evidence)) return false;
  return true;
}

/** Whether a confirmed signal's evidence describes a customer-facing issue a visitor actually hits. */
export function signalIsCustomerFacing(code: string, evidence: string): boolean {
  if (code === "PLACEHOLDER_TEXT") return placeholderIsCustomerFacing(evidence);
  if (code === "BROKEN_LINKS") return brokenLinkIsCustomerFacing(evidence);
  if (code === "CATALOG_NO_CHECKOUT") return askIsBroken(evidence);
  return true;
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

/** Fresh, local-business-safe facts from the lead's kit that the writer may optionally cite. */
export function usableFirstFacts(kit: LeadKit): LeadFact[] {
  return kit.facts.filter(
    (fact) => !EXCLUDED_FIRST_FACTS.has(fact.id) && !/local (queries|service queries)/i.test(String(fact.never ?? "")),
  );
}

/** True when the lead has at least one saved image screenshot file that can genuinely be offered. */
export function hasScreenshots(evidenceNames: readonly string[]): boolean {
  return evidenceNames.some((name) => /\.(?:png|jpe?g|webp)$/i.test(name));
}

export type AssembleOptions = {
  readonly firstName: string | null;
  readonly main: string;
  readonly form: boolean;
  readonly senderName: string;
  readonly senderWebsite: string;
  readonly senderEmail?: string;
  readonly senderPostalAddress?: string;
};

/** The complete first message: safe greeting, the AI-written body (hook through CTA), and the sign-off block. */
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
  return `${greeting}\n\n${options.main.trim()}\n\n${signoffLines.join("\n")}`;
}

/** Word and sentence limits for the AI-written body (hook through CTA) and the assembled message. */
export const FIRST_LIMITS = { mainWords: 195, totalWords: 250, sentenceWords: 38 } as const;

/** Words and phrases that make a first message sound like spam, developer jargon, or fabricated math. */
const BANNED: readonly [RegExp, string][] = [
  [/near me|search .{0,40} on your phone|see who (comes up|appears)/i, "asking them to run a search"],
  [
    /map pack|\bSEO\b|\bLCP\b|largest contentful|viewport|shortcode|tel: ?link|\bCTA\b|above the fold|below the fold|\bCLS\b|core web vitals|PageSpeed|Lighthouse|\borganic\b|scrollWidth|clientWidth|HTTP [45]\d\d|ERR_TOO_MANY_REDIRECTS|\b301\b|\bpx\b/i,
    "web jargon",
  ],
  [/clearly trust|great (shop|reviews|work)|beautiful|impressive|love your|amazing|stunning|excellent|wonderful|fantastic|congratulations/i, "empty flattery"],
  [/\d+(\.\d+)?% of (your|their) (visitors|customers|traffic|sales|buyers|callers)/i, "a study percentage turned into their own visitors"],
  [/\$\s?\d|\bdollars?\b/i, "an invented dollar figure we cannot know"],
  [/hope (this|you)|reach(ing)? out|just following|touch base|quick question|revolutioni[sz]e|\belevate\b/i, "a stock pitch phrase"],
  [/\bLSA\b|\bNN\/?g\b/, "initials an owner will not know: write the source's full name"],
  [/\btoday\b|\brecently\b|this (week|morning)/i, "saying when we checked"],
  [/\b(glorious|premier|finest|exclusive|world[- ]class|best in|number one)\b|#1\b/i, "marketing puffery"],
  [/add to cart|checkout|shopping cart|\bno cart\b/i, "a missing cart or checkout: rug shops rarely sell online, so the owner will dismiss it"],
  [/\b(?:no|without|missing|or) (?:online )?prices\b/i, "mentioning missing prices: rug shops hide prices on purpose, so the owner will dismiss it"],
  [/your (?:about page|site) (?:says|counts|states)\b/i, "robotic auditor phrasing ('Your About page says' / 'Your site counts')"],
  [/\b(?:competitor|competitors|rivals?)\b/i, "mentioning competitors (not supported in first messages right now)"],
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

/** The readability and anti-spam rules on the writer's body and the assembled message. */
export function readabilityIssues(main: string, full: string): string[] {
  const issues: string[] = [];
  const count = words(main);
  if (count > FIRST_LIMITS.mainWords) issues.push(`Your body has ${count} words; keep it to ${FIRST_LIMITS.mainWords} or fewer.`);
  if (words(full) > FIRST_LIMITS.totalWords) issues.push(`The whole message has ${words(full)} words; it must stay under ${FIRST_LIMITS.totalWords}.`);
  for (const sentence of sentences(main)) {
    if (words(sentence) > FIRST_LIMITS.sentenceWords) {
      issues.push(`This sentence has ${words(sentence)} words; split or shorten it to ${FIRST_LIMITS.sentenceWords} or fewer: "${sentence}"`);
    }
  }
  const unquoted = main.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"|“[^”]*”/g, "");
  const questionCount = (unquoted.match(/\?/g) ?? []).length;
  if (questionCount > 2) issues.push("Ask at most one or two natural questions, not a list of questions.");
  if (/^\s*(hi|hello|dear|hey)\b/i.test(main)) issues.push("Do not write a greeting: code adds the greeting.");
  if (/(?:^|\n)\s*(?:best|thanks|cheers|regards|sincerely)[,\s]*\n*\s*amir\b|(?:^|\n)\s*amir\s*$/i.test(main)) {
    issues.push("Do not add a sign-off: code appends Amir's signature block.");
  }
  if (/websites for rug businesses/i.test(main)) {
    issues.push("Do not repeat the signature tagline 'websites for rug businesses': code appends the signature block.");
  }
  if (/\*\*|^\s*[-*•]\s+/m.test(main)) issues.push("Use plain prose paragraphs only: no bullet lists or markdown bold.");
  if (/[;!—]/.test(unquoted)) {
    issues.push("No semicolons, em-dashes, or exclamation marks outside direct quotes from their site.");
  }
  for (const [pattern, what] of BANNED) {
    const match = unquoted.match(pattern);
    if (match) issues.push(`Remove ${what}: "${match[0]}".`);
  }
  return issues;
}
