// The six research agents. Each has its own prompt, tools and model so one type can change without the others.
import { defineAgent, type AgentDefinition } from "../../src/index.ts";
import { COMMON_PROMPT, RESEARCH_MODEL, typePrompt } from "./config.ts";
import type { ResearchType } from "./rules.ts";
import { twentyAddChannel, twentyAddPerson, twentyAddSignal, twentyGetLead, twentySetCompany } from "./twenty/tools.ts";

export const profileResearcher = defineAgent({
  name: "researcher-profile",
  model: RESEARCH_MODEL,
  thinking: "high",
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("PROFILE")}`,
  tools: [twentyGetLead, twentyAddChannel, twentyAddPerson, twentyAddSignal, twentySetCompany],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const businessFitResearcher = defineAgent({
  name: "researcher-business-fit",
  model: RESEARCH_MODEL,
  thinking: "high",
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("BUSINESS_FIT")}`,
  tools: [twentyGetLead, twentyAddSignal, twentySetCompany],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const technicalResearcher = defineAgent({
  name: "researcher-technical",
  model: RESEARCH_MODEL,
  thinking: "high",
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("TECHNICAL")}`,
  tools: [twentyGetLead, twentyAddSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const contentResearcher = defineAgent({
  name: "researcher-content",
  model: RESEARCH_MODEL,
  thinking: "high",
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("CONTENT")}`,
  tools: [twentyGetLead, twentyAddSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const designReviewResearcher = defineAgent({
  name: "researcher-design-review",
  model: RESEARCH_MODEL,
  thinking: "high",
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("DESIGN_REVIEW")}`,
  tools: [twentyGetLead, twentyAddSignal],
  environmentTools: ["read", "write", "bash"],
  maxTurns: 120,
});

export const channelHuntResearcher = defineAgent({
  name: "researcher-channel-hunt",
  model: RESEARCH_MODEL,
  thinking: "high",
  instructions: `${COMMON_PROMPT}\n\n${typePrompt("CHANNEL_HUNT")}`,
  tools: [twentyGetLead, twentyAddChannel, twentyAddPerson, twentyAddSignal],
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
