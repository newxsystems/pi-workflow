// The research rules and the planner, ported from the CRM repo's research-rules.json and research-rules.ts.
// The rules are code here on purpose: no file is read at run time.

export const RESEARCH_TYPES = ["PROFILE", "BUSINESS_FIT", "TECHNICAL", "CONTENT", "DESIGN_REVIEW", "CHANNEL_HUNT"] as const;
export type ResearchType = (typeof RESEARCH_TYPES)[number];
export type ResearchKind = "run" | "skip";

export type PlanEntry = { readonly state: "DONE" | "RUN" | "WAIT" | "SKIP"; readonly reason: string };

export type SignalRule = { readonly researchType: ResearchType; readonly needsReview: boolean };

/** Every signal this CRM knows, with the research type that may record it. */
export const SIGNAL_RULES: Record<string, SignalRule> = {
  NO_WEBSITE: { researchType: "PROFILE", needsReview: false },
  SITE_DOWN: { researchType: "PROFILE", needsReview: false },
  EMAIL_ONLY_IN_CODE: { researchType: "PROFILE", needsReview: false },
  PERMANENTLY_CLOSED: { researchType: "PROFILE", needsReview: false },
  NO_STOCK_ONLINE: { researchType: "BUSINESS_FIT", needsReview: false },
  GALLERY_ONLY: { researchType: "BUSINESS_FIT", needsReview: false },
  NO_ITEM_PAGES: { researchType: "BUSINESS_FIT", needsReview: false },
  CATALOG_NO_CHECKOUT: { researchType: "BUSINESS_FIT", needsReview: false },
  SERVICES_ONLY: { researchType: "BUSINESS_FIT", needsReview: false },
  NOT_OUR_BUSINESS: { researchType: "BUSINESS_FIT", needsReview: false },
  CHAIN_OR_FRANCHISE: { researchType: "BUSINESS_FIT", needsReview: false },
  OUTSIDE_MARKET: { researchType: "BUSINESS_FIT", needsReview: false },
  SHARED_SITE: { researchType: "BUSINESS_FIT", needsReview: false },
  VENDOR_BUILT_SITE: { researchType: "BUSINESS_FIT", needsReview: false },
  SUPPLIER_PROVIDED_SITE: { researchType: "BUSINESS_FIT", needsReview: false },
  CERT_ERROR: { researchType: "TECHNICAL", needsReview: false },
  MIXED_CONTENT: { researchType: "TECHNICAL", needsReview: false },
  SLOW_MOBILE: { researchType: "TECHNICAL", needsReview: false },
  OUTDATED_PLATFORM: { researchType: "TECHNICAL", needsReview: false },
  LEGACY_BUILDER: { researchType: "TECHNICAL", needsReview: false },
  HAND_BUILT: { researchType: "TECHNICAL", needsReview: false },
  HEAVY_PAGE_BUILDER: { researchType: "TECHNICAL", needsReview: false },
  NO_VIEWPORT_TAG: { researchType: "TECHNICAL", needsReview: false },
  NO_TAP_TO_CALL: { researchType: "TECHNICAL", needsReview: false },
  BROKEN_IMAGES: { researchType: "TECHNICAL", needsReview: false },
  BROKEN_LINKS: { researchType: "TECHNICAL", needsReview: false },
  LOW_SEO_SCORE: { researchType: "TECHNICAL", needsReview: false },
  STALE_COPYRIGHT: { researchType: "CONTENT", needsReview: false },
  STALE_IMAGES: { researchType: "CONTENT", needsReview: false },
  PLACEHOLDER_TEXT: { researchType: "CONTENT", needsReview: false },
  OLD_DATED_CONTENT: { researchType: "CONTENT", needsReview: false },
  NO_ABOUT_PAGE: { researchType: "CONTENT", needsReview: false },
  NO_CREDENTIALS: { researchType: "CONTENT", needsReview: false },
  NO_BEFORE_AFTER: { researchType: "CONTENT", needsReview: false },
  HOURS_MISMATCH: { researchType: "CONTENT", needsReview: false },
  PHONE_LAYOUT_BROKEN: { researchType: "DESIGN_REVIEW", needsReview: false },
  BANNER_CUT_OFF: { researchType: "DESIGN_REVIEW", needsReview: false },
  HORIZONTAL_SCROLL: { researchType: "DESIGN_REVIEW", needsReview: false },
  TEXT_TOO_SMALL: { researchType: "DESIGN_REVIEW", needsReview: false },
  DATED_DESIGN: { researchType: "DESIGN_REVIEW", needsReview: false },
  BAD_COPY: { researchType: "DESIGN_REVIEW", needsReview: false },
  NO_CLEAR_CTA: { researchType: "DESIGN_REVIEW", needsReview: false },
  CHANNEL_FOUND: { researchType: "CHANNEL_HUNT", needsReview: false },
  STILL_NO_CHANNEL: { researchType: "CHANNEL_HUNT", needsReview: false },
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
