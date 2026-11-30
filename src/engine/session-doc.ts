// The durable session document: what one agent conversation is, kept in that conversation itself.
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { defineDoc, type ModelRef, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Context } from "@earendil-works/chord/context";

/** Facts of one session conversation, written in the commit that creates it and in each step that configures it. */
export type SessionDocState = {
  executionId: number;
  runId: number;
  session: string;
  /** The agent definition's name; the built-in default is stored as "default". */
  agent: string | null;
  tags: Record<string, string>;
  /** The model and thinking this session's last configured step used. */
  model: ModelRef | null;
  thinking: ModelThinkingLevel | null;
  /** The tool names the last configured step offered to the model. */
  tools: string[];
  /** The plain environment reference this session was created with, or null. */
  environment: JsonValue;
  /** The host id that configured the last step; a changed id means a later process start. */
  hostId: string;
  /** The agent operation key of the last step that configured this session; a reminder records it. */
  step: string;
};

/** One document per session conversation. */
export const SessionDoc = defineDoc<SessionDocState>({
  kind: "wf.session",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    executionId: 0,
    runId: 0,
    session: "",
    agent: null,
    tags: {},
    model: null,
    thinking: null,
    tools: [],
    environment: null,
    hostId: "",
    step: "",
  }),
  checkpointWhen: () => false,
});


/** Where a host tool runs: the execution, run, session, agent and tags of its session conversation. */
export async function sessionOf(
  api: ToolExecutionApi,
  context: Context,
): Promise<Readonly<SessionDocState> | undefined> {
  return api.snapshot(SessionDoc, api.conversationId, context);
}
