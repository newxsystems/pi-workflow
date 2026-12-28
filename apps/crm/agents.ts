// The six research agents. Each has its own prompt, tools and model so one type can change without the others.
import { defineAgent, type AgentDefinition } from "../../src/index.ts";
import { COMMON_PROMPT, FIRST_REVIEWER, FIRST_WRITER, FORM_MODEL, FORM_PROMPT, HARVEST_MODEL, HARVEST_PROMPT, RESEARCH_MODEL, RESEARCH_THINKING, typePrompt, WRITE_MODEL, WRITE_COMMON, WRITE_REVIEWER, WRITE_SELECTION, WRITE_WRITER } from "./config.ts";
import { kitInstructions } from "./outreach/kit.ts";
import { closeCity, closeSquare, crawlSquare, harvestCity, harvestStatus, splitSquare, submitLeads } from "./harvest/tools.ts";
import type { ResearchType } from "./rules.ts";
import {
  twentyAddChannel,
  twentyAddPerson,
  twentyAddSignal,
  twentyRetractSignal,
  twentySetCompany,
  twentyUploadEvidence,
} from "./twenty/tools.ts";

export const profileResearcher = defineAgent({
  name: "researcher-profile",
  model: RESEARCH_MODEL,
  thinking: RESEARCH_THINKING,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("PROFILE")}`,
  tools: [twentyAddChannel, twentyAddPerson, twentyAddSignal, twentyRetractSignal, twentySetCompany, twentyUploadEvidence],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const businessFitResearcher = defineAgent({
  name: "researcher-business-fit",
  model: RESEARCH_MODEL,
  thinking: RESEARCH_THINKING,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("BUSINESS_FIT")}`,
  tools: [twentyAddSignal, twentyRetractSignal, twentySetCompany],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const technicalResearcher = defineAgent({
  name: "researcher-technical",
  model: RESEARCH_MODEL,
  thinking: RESEARCH_THINKING,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("TECHNICAL")}`,
  tools: [twentyAddSignal, twentyRetractSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const contentResearcher = defineAgent({
  name: "researcher-content",
  model: RESEARCH_MODEL,
  thinking: RESEARCH_THINKING,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("CONTENT")}`,
  tools: [twentyAddSignal, twentyRetractSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const designReviewResearcher = defineAgent({
  name: "researcher-design-review",
  model: RESEARCH_MODEL,
  thinking: RESEARCH_THINKING,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("DESIGN_REVIEW")}`,
  tools: [twentyAddSignal, twentyRetractSignal, twentyUploadEvidence],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const channelHuntResearcher = defineAgent({
  name: "researcher-channel-hunt",
  model: RESEARCH_MODEL,
  thinking: RESEARCH_THINKING,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("CHANNEL_HUNT")}`,
  tools: [twentyAddChannel, twentyAddPerson, twentyAddSignal, twentyRetractSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const RESEARCHER = {
  PROFILE: profileResearcher,
  BUSINESS_FIT: businessFitResearcher,
  TECHNICAL: technicalResearcher,
  CONTENT: contentResearcher,
  DESIGN_REVIEW: designReviewResearcher,
  CHANNEL_HUNT: channelHuntResearcher,
} satisfies Record<ResearchType, AgentDefinition>;

export const RESEARCH_AGENTS: readonly AgentDefinition[] = [
  profileResearcher,
  businessFitResearcher,
  technicalResearcher,
  contentResearcher,
  designReviewResearcher,
  channelHuntResearcher,
];

/** The model recorded in `foundBy`, after any per-agent override. */
export function modelLabel(type: ResearchType): string {
  const model = RESEARCHER[type].model ?? RESEARCH_MODEL;
  return `${model.provider}/${model.modelId}`;
}


/** The form agent has no CRM tools: the trusted workflow records what it saw. */
export const formFiller = defineAgent({
  name: "form-filler",
  model: FORM_MODEL,
  thinking: "high",
  instructions: FORM_PROMPT,
  tools: [],
  environmentTools: ["read", "bash"],
  maxTurns: 60,
});


/** The writer and reviewer have no tools and no environment: the task data is their whole world. */
export const outreachWriter = defineAgent({
  name: "outreach-writer",
  model: WRITE_MODEL,
  thinking: "high",
  instructions: `${WRITE_COMMON}\n\n${kitInstructions()}\n\n${WRITE_SELECTION}\n\n${WRITE_WRITER}`,
  tools: [],
  environmentTools: [],
  maxTurns: 20,
});

/** The first message to a lead: one recipe, one checkable finding, short instructions and a small task. */
export const firstWriter = defineAgent({
  name: "outreach-first-writer",
  model: WRITE_MODEL,
  thinking: "high",
  instructions: FIRST_WRITER,
  tools: [],
  environmentTools: [],
  maxTurns: 20,
});

export const firstReviewer = defineAgent({
  name: "outreach-first-reviewer",
  model: WRITE_MODEL,
  thinking: "high",
  instructions: FIRST_REVIEWER,
  tools: [],
  environmentTools: [],
  maxTurns: 20,
});

export const outreachReviewer = defineAgent({
  name: "outreach-reviewer",
  model: WRITE_MODEL,
  thinking: "high",
  instructions: `${WRITE_COMMON}\n\n${kitInstructions()}\n\n${WRITE_SELECTION}\n\n${WRITE_REVIEWER}`,
  tools: [],
  environmentTools: [],
  maxTurns: 20,
});

/** The harvester drives the Google Maps crawl; its tools hold the rules, so it needs no environment. */
export const harvester = defineAgent({
  name: "harvester",
  model: HARVEST_MODEL,
  thinking: "high",
  instructions: HARVEST_PROMPT,
  tools: [
    harvestStatus,
    harvestCity,
    closeCity,
    crawlSquare,
    splitSquare,
    closeSquare,
    submitLeads,
  ],
  reminders: true,
  maxTurns: 600,
});
