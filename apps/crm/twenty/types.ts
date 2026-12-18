// The records this app reads from Twenty and the work item one research child runs.
import type { PlanEntry, ResearchKind, ResearchType } from "../rules.ts";

export type Company = {
  readonly id: string;
  readonly name: string | null;
  readonly stage: string | null;
  readonly doNotContact: boolean | null;
  /** The research switch a person turns on; off, the engine never researches the lead. */
  readonly researchOn: boolean | null;
  readonly researchComplete: boolean | null;
  readonly contactLevel: string | null;
  readonly website: string | null;
  readonly mainPhone: string | null;
  readonly placeId: string | null;
  readonly source: string | null;
  readonly sourceDetail: string | null;
  readonly address: {
    readonly addressStreet1: string | null;
    readonly addressCity: string | null;
    readonly addressState: string | null;
    readonly addressPostcode: string | null;
    readonly addressCountry: string | null;
  } | null;
  readonly segment: string | null;
  readonly metro: string | null;
  readonly mobilePagespeed: number | null;
  readonly desktopPagespeed: number | null;
  readonly outreach: string | null;
  readonly signalsToConfirm: number | null;
  readonly firstSentAt: string | null;
  readonly lives: number | null;
  readonly tier: string | null;
  readonly scoreTotal: number | null;
  readonly updatedAt: string | null;
};

export type ResearchRow = {
  readonly id: string;
  readonly companyId: string | null;
  readonly aspect: string | null;
  readonly status: string | null;
  readonly skipReason: string | null;
  readonly summary: string | null;
  readonly resultMd: string | null;
  readonly verdict: string | null;
  readonly opportunity: string | null;
  readonly checkedAt: string | null;
  readonly evidenceFiles: string | null;
  readonly foundBy: string | null;
  readonly updatedAt: string | null;
};

export type Signal = {
  readonly id: string;
  readonly companyId: string | null;
  readonly code: string | null;
  readonly status: string | null;
  readonly evidence: string | null;
  readonly evidenceFile: string | null;
  readonly researchStepId: string | null;
  readonly updatedAt: string | null;
};

export type Channel = {
  readonly id: string;
  readonly companyId: string | null;
  readonly personId: string | null;
  readonly channelType: string | null;
  readonly value: string | null;
  readonly source: string | null;
  readonly status: string | null;
  readonly usable: boolean | null;
  readonly note: string | null;
  readonly updatedAt: string | null;
};

export type Person = {
  readonly id: string;
  readonly companyId: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly jobTitle: string | null;
  readonly nameSource: string | null;
  readonly outreach: string | null;
  readonly rank: number | null;
};

/** One outbound message. A form is a company-level Touch with transport FORM. */
export type Touch = {
  readonly id: string;
  readonly companyId: string | null;
  readonly personId: string | null;
  readonly contactChannelId: string | null;
  readonly direction: string | null;
  readonly status: string | null;
  readonly transport: string | null;
  readonly life: number | null;
  readonly messageNumber: number | null;
  readonly angle: string | null;
  readonly subject: string | null;
  readonly body: string | null;
  readonly signalUsed: string[];
  readonly factUsed: string | null;
  readonly ask: string | null;
  readonly give: string | null;
  readonly evidenceRefs: string | null;
  readonly promptVersion: string | null;
  readonly sentAt: string | null;
  readonly dueAt: string | null;
  readonly approvedAt: string | null;
  /** The workspace member who approved it; Twenty's rule A1 then stamps approvedAt and queues it. */
  readonly approvedById: string | null;
  /** Why Twenty's keeper refused or changed it; empty when it had nothing to say. */
  readonly keeperNote: string | null;
  readonly blockedReason: string | null;
  readonly evidenceFiles: string | null;
  readonly updatedAt: string | null;
};

export type Lead = {
  readonly company: Company;
  readonly channels: Channel[];
  readonly people: Person[];
  readonly research: {
    aspect: string | null;
    status: string | null;
    summary: string | null;
    checkedAt: string | null;
    /** Only the PROFILE row carries its report, trimmed, so BUSINESS_FIT can read the fit hints. */
    resultMd?: string;
  }[];
  readonly signals: { code: string | null; status: string | null; evidence: string | null }[];
  readonly plan: Record<ResearchType, PlanEntry>;
  readonly today: string;
};

export type Findings = {
  readonly summary: string;
  readonly resultMd: string;
  readonly verdict: "OK" | "MINOR" | "BAD" | "BLOCKER";
  readonly opportunity: "NONE" | "NO_WEBSITE" | "REDESIGN" | "CATALOG" | "SECURITY" | "MAINTENANCE";
  readonly checkedAt: string;
  readonly evidenceFiles: string[];
};

/** One (company, research type) at one attempt, as the lead hands it to a child. */
export type WorkItem = {
  readonly companyId: string;
  readonly name: string;
  readonly type: ResearchType;
  readonly kind: ResearchKind;
  readonly attempt: number;
  readonly tags: Record<string, string>;
};
