// The six research agents. Each has its own prompt, tools and model so one type can change without the others.
import { defineAgent, modelOf, type AgentDefinition } from "../../src/index.ts";
import { COMMON_PROMPT, FIRST_REVIEWER, FIRST_WRITER, FORM_PROMPT, HARVEST_PROMPT, MAIL_PROMPT, typePrompt, WRITE_COMMON, WRITE_REVIEWER, WRITE_SELECTION, WRITE_WRITER } from "./config.ts";
import { kitInstructions } from "./outreach/kit.ts";
import { closeCity, closeSquare, crawlSquare, harvestCity, harvestStatus, splitSquare, submitLeads } from "./harvest/tools.ts";
import type { ResearchType } from "./rules.ts";
import {
  formModel, formThinking, formTurns, harvestModel, harvestThinking, harvestTurns, researchModel, researchThinking, researchTurns, supervisorModel,
  writeModel, writeThinking, writeTurns,
} from "./settings.ts";
import { findSentMessage } from "./mail/tools.ts";
import { findLeads, readLead } from "./supervisor-tools.ts";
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
  model: researchModel,
  thinking: researchThinking,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("PROFILE")}`,
  tools: [twentyAddChannel, twentyAddPerson, twentyAddSignal, twentyRetractSignal, twentySetCompany, twentyUploadEvidence],
  environmentTools: ["read", "write", "bash"],
  maxTurns: researchTurns,
});

export const businessFitResearcher = defineAgent({
  name: "researcher-business-fit",
  model: researchModel,
  thinking: researchThinking,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("BUSINESS_FIT")}`,
  tools: [twentyAddSignal, twentyRetractSignal, twentySetCompany],
  environmentTools: ["read", "write", "bash"],
  maxTurns: researchTurns,
});

export const technicalResearcher = defineAgent({
  name: "researcher-technical",
  model: researchModel,
  thinking: researchThinking,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("TECHNICAL")}`,
  tools: [twentyAddSignal, twentyRetractSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: researchTurns,
});

export const contentResearcher = defineAgent({
  name: "researcher-content",
  model: researchModel,
  thinking: researchThinking,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("CONTENT")}`,
  tools: [twentyAddSignal, twentyRetractSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: researchTurns,
});

export const designReviewResearcher = defineAgent({
  name: "researcher-design-review",
  model: researchModel,
  thinking: researchThinking,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("DESIGN_REVIEW")}`,
  tools: [twentyAddSignal, twentyRetractSignal, twentyUploadEvidence],
  environmentTools: ["read", "write", "bash"],
  maxTurns: researchTurns,
});

export const channelHuntResearcher = defineAgent({
  name: "researcher-channel-hunt",
  model: researchModel,
  thinking: researchThinking,
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("CHANNEL_HUNT")}`,
  tools: [twentyAddChannel, twentyAddPerson, twentyAddSignal, twentyRetractSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: researchTurns,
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
  const model = modelOf(RESEARCHER[type].model ?? researchModel);
  return `${model.provider}/${model.modelId}`;
}


/** The form agent has no CRM tools: the trusted workflow records what it saw. */
export const formFiller = defineAgent({
  name: "form-filler",
  model: formModel,
  thinking: formThinking,
  instructions: FORM_PROMPT,
  tools: [],
  environmentTools: ["read", "bash"],
  maxTurns: formTurns,
});


/** The writer and reviewer have no tools and no environment: the task data is their whole world. */
export const outreachWriter = defineAgent({
  name: "outreach-writer",
  model: writeModel,
  thinking: writeThinking,
  instructions: `${WRITE_COMMON}\n\n${kitInstructions()}\n\n${WRITE_SELECTION}\n\n${WRITE_WRITER}`,
  tools: [],
  environmentTools: [],
  maxTurns: writeTurns,
});

/** The first message to a lead: one recipe, one checkable finding, short instructions and a small task. */
export const firstWriter = defineAgent({
  name: "outreach-first-writer",
  model: writeModel,
  thinking: writeThinking,
  instructions: FIRST_WRITER,
  tools: [],
  environmentTools: [],
  maxTurns: writeTurns,
});

export const firstReviewer = defineAgent({
  name: "outreach-first-reviewer",
  model: writeModel,
  thinking: writeThinking,
  instructions: FIRST_REVIEWER,
  tools: [],
  environmentTools: [],
  maxTurns: writeTurns,
});

export const outreachReviewer = defineAgent({
  name: "outreach-reviewer",
  model: writeModel,
  thinking: writeThinking,
  instructions: `${WRITE_COMMON}\n\n${kitInstructions()}\n\n${WRITE_SELECTION}\n\n${WRITE_REVIEWER}`,
  tools: [],
  environmentTools: [],
  maxTurns: writeTurns,
});

/** Reads mail of strangers, so it can only look at leads; the workflow does the writing. It runs on the supervisor's model. */
export const mailReader = defineAgent({
  name: "mail-reader",
  model: supervisorModel,
  thinking: "medium",
  instructions: MAIL_PROMPT,
  tools: [findLeads, readLead, findSentMessage],
  environmentTools: [],
  maxTurns: 15,
});

/** The harvester drives the Google Maps crawl; its tools hold the rules, so it needs no environment. */
export const harvester = defineAgent({
  name: "harvester",
  model: harvestModel,
  thinking: harvestThinking,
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
  maxTurns: harvestTurns,
});
