// The durable session document: what one agent conversation is, kept in that conversation itself.
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  defineDoc,
  type ConversationId,
  type ModelRef,
  type SubmissionId,
  type TaskId,
  type ToolExecutionApi,
  type Tx,
} from "@earendil-works/pi-durable";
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
  /**
   * Set while the open step has given its slot back, for a pause or a question: the session's tool calls stay held, and its
   * subagents get no place, until it has one again.
   */
  held?: boolean;
  /** How often held calls were let go; it names the signal the next held call waits for. */
  releases?: number;
  /** The session this one began as a copy of (MN1). */
  continues?: ConversationId;
  /** A step of this session was created and has not sent its prompt yet. */
  promptAhead?: boolean;
  /** The most turns the open step's agent may take. */
  maxTurns?: number;
  /**
   * Replies of people for the agent at work in the open step (ME1): queued as a submission, or handed to a call of the ask
   * tool in place of an answer (MQ1).
   */
  joined?: ({ id: SubmissionId; text: string } | { call: TaskId; text: string })[];
  /** The open step has given its slot back at least once, so calls may wait until it lets them go. */
  suspended?: boolean;
  /** Replies that no agent has read yet; they go along with the next prompt of this session, or with the next reply. */
  early?: string[];
  /**
   * The run that the last reply to this session at rest started, and its copy of this session once it made it. `early` holds
   * the replies for that copy until then.
   */
  next?: { run: TaskId; session: ConversationId | null; early: string[] };
  /**
   * The run waits, or will wait, for the next message in this session (MC1). `key` is its open wait; without one a reply is kept
   * in `early`, and `last` says who wrote the newest reply.
   */
  listens?: { key: string | null; last?: { by: string; tags: Record<string, string> } };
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

/** The facts of a session that never change, except that a first step may add the environment. */
export type SessionFacts = Pick<
  SessionDocState,
  "executionId" | "runId" | "session" | "agent" | "tags" | "environment" | "continues"
>;

/** Creates a session: a conversation owned by its run, with its facts. */
export async function createSession(tx: Tx, run: TaskId, facts: SessionFacts): Promise<ConversationId> {
  const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: run } });
  await fillSession(tx, conversation.id, facts);
  return conversation.id;
}

/** Writes the facts of a session in the commit that creates its conversation. */
export async function fillSession(tx: Tx, conversationId: ConversationId, facts: SessionFacts): Promise<void> {
  const session = await tx.doc(SessionDoc, conversationId);
  session.executionId = facts.executionId;
  session.runId = facts.runId;
  session.session = facts.session;
  session.agent = facts.agent;
  session.tags = facts.tags;
  session.environment = facts.environment;
  if (facts.continues !== undefined) session.continues = facts.continues;
}

/** Where a host tool runs: the execution, run, session, agent and tags of its session conversation. */
export async function sessionOf(
  api: ToolExecutionApi,
  context: Context,
): Promise<Readonly<SessionDocState> | undefined> {
  return api.snapshot(SessionDoc, api.conversationId, context);
}
