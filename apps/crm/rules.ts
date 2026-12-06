// The research rules and the planner, ported from the CRM repo's research-rules.json and research-rules.ts.
// The rules are code here on purpose: no file is read at run time.

export const RESEARCH_TYPES = ["PROFILE", "BUSINESS_FIT", "TECHNICAL", "CONTENT", "DESIGN_REVIEW", "CHANNEL_HUNT"] as const;
export type ResearchType = (typeof RESEARCH_TYPES)[number];
export type ResearchKind = "run" | "skip";

export type PlanEntry = { readonly state: "DONE" | "RUN" | "WAIT" | "SKIP"; readonly reason: string };

export type SignalRule = {
  readonly researchType: ResearchType;
  readonly needsReview: boolean;
  /**
   * How well the signal opens a first outreach message on its own, 0 to 4 (the signal base weight guide).
   * 0 never opens a message. Ordinal: never added up, and separate from the CRM's Problem and Editing scores.
   */
  readonly outreachWeight: number;
  /** May support another signal in a message body but never open one (CERT_ERROR). */
  readonly supportOnly?: true;
  /** Something the business does well: never a problem, never opens a message (weight 0). The writer may use one to set up the problem. */
  readonly strength?: true;
  /** The definition from research-rules.json: what the code means and how far a claim may go. */
  readonly notes: string;
};

/** The version of the CRM repo's research-rules.json these rules are ported from. */
export const RULES_VERSION = 3;

/**
 * Every signal this CRM knows, in the order of research-rules.json: that order breaks ties between
 * equal outreach weights, so keep it.
 */
export const SIGNAL_RULES: Record<string, SignalRule> = {
  NO_WEBSITE: { researchType: "PROFILE", needsReview: false, outreachWeight: 2, notes: "no website found on the listing, in a search or from the business; makes the lead high value" },
  SITE_DOWN: { researchType: "PROFILE", needsReview: false, outreachWeight: 4, notes: "the site does not load at all; record the date and the error" },
  EMAIL_ONLY_IN_CODE: { researchType: "PROFILE", needsReview: false, outreachWeight: 0, notes: "an address exists only in the page code, not on the page; weak on its own" },
  PERMANENTLY_CLOSED: { researchType: "PROFILE", needsReview: false, outreachWeight: 0, notes: "the listing or the business itself says it is permanently closed or sold; stops all research when confirmed" },
  NO_STOCK_ONLINE: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 2, notes: "no rugs or products are shown for sale online" },
  GALLERY_ONLY: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 2, notes: "photos of rugs but no catalog and no item pages" },
  NO_ITEM_PAGES: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 2, notes: "rugs are shown but none has a page of its own" },
  CATALOG_NO_CHECKOUT: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 2, notes: "a catalog exists, but there is no checkout and no price request" },
  SERVICES_ONLY: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, notes: "the site sells services such as cleaning, repair or appraisal and no rugs" },
  NOT_OUR_BUSINESS: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, notes: "not a rug or carpet business we serve; stops all research when confirmed" },
  CHAIN_OR_FRANCHISE: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, notes: "a chain or franchise, not independent; stops all research when confirmed" },
  OUTSIDE_MARKET: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, notes: "outside the US market we serve; stops all research when confirmed" },
  SHARED_SITE: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, notes: "the site belongs to another business as well, so the scope needs a person" },
  VENDOR_BUILT_SITE: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, notes: "a web vendor built and runs the site; the owner may not control it" },
  SUPPLIER_PROVIDED_SITE: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, notes: "the supplier provides the site; the owner may not be free to change it" },
  CERT_ERROR: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 1, supportOnly: true, notes: "weak on its own, a supporting point only; describe the full-page warning and never claim most visitors leave" },
  MIXED_CONTENT: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 2, notes: "an HTTPS page loads some files over HTTP; current browsers upgrade or block them, so a photo, script or frame may not load. Name the file; never say browsers warn visitors" },
  SLOW_MOBILE: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 2, notes: "the measured mobile largest contentful paint is over 4 seconds, Google's own 'poor' line; never claim slowness at 4 seconds or less. Say 'in Google's own mobile speed test', give the seconds, and never a per-second loss rate" },
  OUTDATED_PLATFORM: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 1, notes: "the platform is many releases behind the current one" },
  LEGACY_BUILDER: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 1, notes: "built with an old site builder" },
  HAND_BUILT: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 1, notes: "pages are written by hand, with no content system" },
  HEAVY_PAGE_BUILDER: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 1, notes: "a heavy page builder slows the site down" },
  NO_VIEWPORT_TAG: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 2, notes: "the page has no viewport tag, so phones show a desktop layout" },
  HORIZONTAL_SCROLL: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 3, notes: "the page is wider than a phone screen, so it scrolls sideways" },
  NO_TAP_TO_CALL: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 3, notes: "the phone number is not tappable on a phone" },
  BROKEN_IMAGES: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 2, notes: "images fail to load" },
  BROKEN_LINKS: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 2, notes: "menu or page links lead nowhere" },
  LOW_SEO_SCORE: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 1, notes: "the SEO score is low; weak on its own" },
  STALE_COPYRIGHT: { researchType: "CONTENT", needsReview: false, outreachWeight: 1, notes: "weak: the year may update automatically" },
  STALE_IMAGES: { researchType: "CONTENT", needsReview: false, outreachWeight: 1, notes: "photos or files on the site are years old" },
  PLACEHOLDER_TEXT: { researchType: "CONTENT", needsReview: false, outreachWeight: 3, notes: "sample or filler text is still on a public page" },
  OLD_DATED_CONTENT: { researchType: "CONTENT", needsReview: false, outreachWeight: 1, notes: "news, posts or dated content are years old" },
  NO_ABOUT_PAGE: { researchType: "CONTENT", needsReview: false, outreachWeight: 1, notes: "no page says who the business is" },
  NO_CREDENTIALS: { researchType: "CONTENT", needsReview: false, outreachWeight: 1, notes: "no certifications are published; ask, never claim they lack them" },
  NO_BEFORE_AFTER: { researchType: "CONTENT", needsReview: false, outreachWeight: 3, notes: "no before-and-after photos for repair or cleaning work" },
  HOURS_MISMATCH: { researchType: "CONTENT", needsReview: false, outreachWeight: 4, notes: "the site and the listing show different opening hours" },
  PHONE_LAYOUT_BROKEN: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 4, notes: "the page is unusable on a phone; judged from the screenshot" },
  BANNER_CUT_OFF: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 2, notes: "the banner or headline is cut off on a phone; judged" },
  TEXT_TOO_SMALL: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 2, notes: "text is too small to read on a phone; judged" },
  DATED_DESIGN: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 1, notes: "the design looks old; judged, and say what looks old" },
  BAD_COPY: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 1, notes: "the wording is unclear or wrong; judged" },
  NO_CLEAR_CTA: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 2, notes: "no clear next step for a visitor; judged" },
  NOT_IN_MAP_PACK: { researchType: "PROFILE", needsReview: false, outreachWeight: 4, notes: "not in the top 3 map results when searching the listing's main category and city on Google; evidence names the query, the date and the businesses shown, with a screenshot" },
  NOT_ON_PAGE_ONE: { researchType: "PROFILE", needsReview: false, outreachWeight: 3, notes: "not in the first 10 regular results for the same search; evidence gives the query, the date, the position or 'not in the first 20', and who appears above" },
  STRONG_REVIEWS: { researchType: "PROFILE", needsReview: false, outreachWeight: 0, strength: true, notes: "strength: Google rating of 4.5 or more with 50 or more reviews; evidence gives the rating and the count" },
  RANKS_WELL: { researchType: "PROFILE", needsReview: false, outreachWeight: 0, strength: true, notes: "strength: in the top 3 map results for the main search in their city; evidence gives the query and the position" },
  SPECIALTY: { researchType: "BUSINESS_FIT", needsReview: false, outreachWeight: 0, strength: true, notes: "strength: a stated specialty or depth (antique or Oriental restoration, a rare or large inventory, a named technique); evidence quotes where it is stated" },
  NO_SERVICE_PAGES: { researchType: "CONTENT", needsReview: false, outreachWeight: 2, notes: "no page whose title or main heading names the main service, so nothing on the site matches the search; evidence lists the page titles checked" },
  NO_CITY_ON_SITE: { researchType: "CONTENT", needsReview: false, outreachWeight: 2, notes: "the home page and service pages never name the city or area served; evidence lists the pages checked" },
  LONG_CONTACT_FORM: { researchType: "CONTENT", needsReview: false, outreachWeight: 2, notes: "the only written way to ask is a form with many required fields; evidence gives the page and the field count" },
  LONG_ESTABLISHED: { researchType: "CONTENT", needsReview: false, outreachWeight: 0, strength: true, notes: "strength: the business states its founding year or years in business; evidence quotes where" },
  CONTACT_BELOW_FOLD: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 3, notes: "on the phone screenshot, the first screen shows no phone number, call button or quote button; evidence says how far down the first one is" },
  VAGUE_BUTTONS: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 2, notes: "the main buttons say things like 'Learn more' and none says what happens next ('Call', 'Get a quote'); evidence quotes the button texts" },
  FIXED_WIDTH_LAYOUT: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 2, notes: "the desktop layout is a narrow fixed-width column with wide empty margins; an objective sign of an older design" },
  NO_REAL_PHOTOS: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 2, notes: "no photos of the actual shop, team, rugs or work, only stock or decorative images; evidence names the images" },
  LOW_RES_IMAGES: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 1, notes: "the main images are visibly low resolution or tiny on a modern screen; evidence names them" },
  REAL_PHOTOS: { researchType: "DESIGN_REVIEW", needsReview: false, outreachWeight: 0, strength: true, notes: "strength: the site shows real photos of the shop, team, rugs or work; evidence names them" },
  FAST_MOBILE: { researchType: "TECHNICAL", needsReview: false, outreachWeight: 0, strength: true, notes: "strength: Google's mobile PageSpeed performance score is 90 or more (Google's 'good' band) and the measured largest contentful paint is 4 seconds or less; evidence gives the score, the seconds and the date" },
  CHANNEL_FOUND: { researchType: "CHANNEL_HUNT", needsReview: false, outreachWeight: 0, notes: "a usable email address was found, published by the business" },
  STILL_NO_CHANNEL: { researchType: "CHANNEL_HUNT", needsReview: false, outreachWeight: 0, notes: "the hunt ended with no usable email address" },
};

export type ResearchTypeRule = {
  readonly waitsFor: readonly ResearchType[];
  readonly skipIf: readonly string[];
  readonly runOnlyIf: "NO_WRITTEN_CHANNEL" | null;
};

export const RESEARCH_RULES: Record<ResearchType, ResearchTypeRule> = {
  PROFILE: { waitsFor: [], skipIf: [], runOnlyIf: null },
  BUSINESS_FIT: { waitsFor: ["PROFILE"], skipIf: [], runOnlyIf: null },
  TECHNICAL: { waitsFor: ["BUSINESS_FIT"], skipIf: ["NO_WEBSITE", "SITE_DOWN"], runOnlyIf: null },
  CONTENT: { waitsFor: ["BUSINESS_FIT"], skipIf: ["NO_WEBSITE", "SITE_DOWN"], runOnlyIf: null },
  DESIGN_REVIEW: { waitsFor: ["BUSINESS_FIT"], skipIf: ["NO_WEBSITE", "SITE_DOWN"], runOnlyIf: null },
  CHANNEL_HUNT: { waitsFor: ["BUSINESS_FIT"], skipIf: [], runOnlyIf: "NO_WRITTEN_CHANNEL" },
};

export const STOP_ALL_WHEN_CONFIRMED = [
  "PERMANENTLY_CLOSED",
  "NOT_OUR_BUSINESS",
  "CHAIN_OR_FRANCHISE",
  "OUTSIDE_MARKET",
] as const;

export type ResearchRowLike = { aspect: string | null; status: string | null };
export type SignalLike = { code: string | null; status: string | null };
export type ChannelLike = { channelType: string | null; usable: boolean | null };

export type PlanInput = {
  research: readonly ResearchRowLike[];
  signals: readonly SignalLike[];
  channels: readonly ChannelLike[];
  contactLevel: string | null;
};

export function isResearchType(value: string | undefined): value is ResearchType {
  return value !== undefined && RESEARCH_TYPES.some((type) => type === value);
}

export function isSignalCode(value: string | undefined): value is string {
  return value !== undefined && Object.hasOwn(SIGNAL_RULES, value);
}

/** Judged signals start PROPOSED; measured ones are a fact on creation. */
export function signalDefaultStatus(code: string): "PROPOSED" | "CONFIRMED" {
  const rule = SIGNAL_RULES[code];
  return rule?.needsReview === true ? "PROPOSED" : "CONFIRMED";
}

export function allowedSignals(type: ResearchType): string[] {
  return Object.entries(SIGNAL_RULES)
    .filter(([, rule]) => rule.researchType === type)
    .map(([code]) => code);
}

/** The channels a stranger can write to: the channel hunt runs only when none of them is usable. */
const WRITTEN_CHANNEL_TYPES = new Set(["EMAIL", "CONTACT_FORM", "FACEBOOK_PAGE", "INSTAGRAM", "LINKEDIN", "WHATSAPP"]);

function hasStatus(rows: readonly ResearchRowLike[], type: ResearchType, status: string): boolean {
  return rows.some((row) => row.aspect === type && row.status === status);
}

function typeDone(rows: readonly ResearchRowLike[], type: ResearchType): boolean {
  return hasStatus(rows, type, "DONE") || hasStatus(rows, type, "SKIPPED");
}

function statusSet(signals: readonly SignalLike[], status: string): Set<string> {
  return new Set(signals.filter((signal) => signal.status === status).map((signal) => String(signal.code)));
}

/**
 * What the engine should do next for one lead, for every research type. Ported from
 * `crm/app/src/research/research-rules.ts`; keep the order of the checks: the written-way check
 * decides whether the channel hunt is needed at all, so it comes after that type's waits-for.
 */
export function researchPlan(input: PlanInput): Record<ResearchType, PlanEntry> {
  const { research, signals, channels } = input;
  const confirmed = statusSet(signals, "CONFIRMED");
  const proposed = statusSet(signals, "PROPOSED");
  const hasWrittenChannel = channels.some(
    (channel) => channel.usable === true && WRITTEN_CHANNEL_TYPES.has(channel.channelType ?? ""),
  );
  const stopped = STOP_ALL_WHEN_CONFIRMED.find((code) => confirmed.has(code));
  const pendingStop = STOP_ALL_WHEN_CONFIRMED.find((code) => proposed.has(code));

  const decide = (type: ResearchType): PlanEntry => {
    if (typeDone(research, type)) {
      return { state: "DONE", reason: hasStatus(research, type, "DONE") ? "done" : "skipped" };
    }
    if (stopped !== undefined) return { state: "SKIP", reason: `stopped: ${stopped} confirmed` };
    if (pendingStop !== undefined) return { state: "WAIT", reason: `waiting for a person to confirm ${pendingStop}` };
    const rule = RESEARCH_RULES[type];
    const skipCode = rule.skipIf.find((code) => confirmed.has(code));
    if (skipCode !== undefined) {
      return { state: "SKIP", reason: `${skipCode} (${SIGNAL_RULES[skipCode]?.researchType ?? "unknown"})` };
    }
    const waitingFor = rule.waitsFor.find((waited) => !typeDone(research, waited));
    if (waitingFor !== undefined) return { state: "WAIT", reason: `waiting for ${waitingFor}` };
    if (rule.runOnlyIf === "NO_WRITTEN_CHANNEL" && hasWrittenChannel) {
      return { state: "SKIP", reason: "not needed: a written contact way exists" };
    }
    return { state: "RUN", reason: "ready" };
  };

  const entries = RESEARCH_TYPES.map((type) => [type, decide(type)] as const);
  // Every research type is present exactly once.
  return Object.fromEntries(entries) as Record<ResearchType, PlanEntry>;
}

/**
 * Signal codes in the order the outreach writer should consider them: outreach weight descending, ties
 * in rules-file order. Ranking only: which signal opens, and whether its evidence carries the claim, is
 * the writer's call under the signal selection rules in its prompt.
 */
export function byOutreachWeight(codes: readonly string[]): string[] {
  const order = Object.keys(SIGNAL_RULES);
  return [...codes].sort(
    (a, b) =>
      (SIGNAL_RULES[b]?.outreachWeight ?? -1) - (SIGNAL_RULES[a]?.outreachWeight ?? -1) || order.indexOf(a) - order.indexOf(b),
  );
}
