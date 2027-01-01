// Continuing the session of another run: where that session ends, and the copy a new run goes on with.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  LiveDoc,
  ProviderDoc,
  type ConversationId,
  type EntryId,
  type Harness,
  type Storage,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { isEnvironmentReference, type EnvironmentDefinition } from "./environments.ts";
import { createSession, fillSession, SessionDoc, type SessionFacts } from "./session-doc.ts";

/** The end of a session at rest: what a copy needs. `at` is null for a session in which nothing was said. */
export type SessionEnd = {
  conversationId: ConversationId;
  at: EntryId | null;
  agent: string;
  environment: JsonValue;
  /** The source's environment gives every execution its own empty workspace, so a copy cannot find its files. */
  emptyWorkspace: boolean;
};

/** Reads the end of a session, or why it cannot be continued now. */
export async function sessionEnd(
  source: { storage: Storage; harness: Harness; environments: ReadonlyMap<string, EnvironmentDefinition> },
  conversationId: ConversationId,
): Promise<SessionEnd | { problem: string }> {
  const session = await source.harness.snapshot(SessionDoc, conversationId, BACKGROUND_CONTEXT);
  if (session === undefined || session.session === "") return { problem: `There is no session ${conversationId} to continue` };
  const at = await restsAt(source, conversationId);
  if (at === undefined) return { problem: `Session ${conversationId} is still working; continue it when its step has ended` };
  const { environment } = session;
  const kind = isEnvironmentReference(environment) ? source.environments.get(environment.kind) : undefined;
  return {
    conversationId,
    at,
    agent: session.agent ?? "default",
    environment: structuredClone(environment),
    emptyWorkspace: kind?.freshWorkspace === true,
  };
}

/**
 * The newest entry of a session at rest, or undefined while its agent works. Entries are only added, so one that is the
 * newest before and after the look at the run was the newest while the session rested, and not one from within a turn.
 */
async function restsAt(
  source: { storage: Storage; harness: Harness },
  conversationId: ConversationId,
): Promise<EntryId | null | undefined> {
  const newest = async (): Promise<EntryId | null> => {
    const page = await source.storage.scanEntries({ conversationId, order: "descending" }, 1, undefined, BACKGROUND_CONTEXT);
    return page.items[0]?.id ?? null;
  };
  let at = await newest();
  for (;;) {
    const live = await source.harness.snapshot(LiveDoc, conversationId, BACKGROUND_CONTEXT);
    if (live?.run !== undefined) return undefined;
    const now = await newest();
    if (now === at) return at;
    at = now;
  }
}

/** Why a step with these facts cannot go on with that session. */
export function continueProblem(end: SessionEnd, agent: string, environment: JsonValue): string | undefined {
  if (agent !== end.agent) return `Session ${end.conversationId} keeps agent "${end.agent}"; the step names "${agent}"`;
  if (environment === null && end.emptyWorkspace) {
    return `Session ${end.conversationId} worked in a workspace that only its own run has; name an environment to continue without it`;
  }
  return undefined;
}

/** Creates the new run's session as a copy of the source up to its end. */
export async function forkSession(tx: Tx, run: TaskId, end: SessionEnd, facts: SessionFacts): Promise<ConversationId> {
  const taken = { ...facts, environment: facts.environment ?? end.environment, continues: end.conversationId };
  const id = end.at === null ? await createSession(tx, run, taken) : await forkAt(tx, run, end.conversationId, end.at, taken);
  // The run of a reply: from now on replies go to its copy, with those that came before the copy was there.
  const source = await tx.doc(SessionDoc, end.conversationId);
  // A child run may make the copy, so the execution counts; its ID is its top-level run's.
  if (source.next?.run === facts.executionId && source.next.session === null) {
    if (source.next.early.length > 0) (await tx.doc(SessionDoc, id)).early = [...source.next.early];
    source.next = { run: source.next.run, session: id, early: [] };
  }
  return id;
}

async function forkAt(
  tx: Tx,
  run: TaskId,
  source: ConversationId,
  at: EntryId,
  facts: SessionFacts,
): Promise<ConversationId> {
  const copy = await tx.forkConversation(source, at, { ownership: { kind: "task", taskId: run } });
  // A fork's session document starts empty, like a new session's.
  await fillSession(tx, copy.id, facts);
  // Durable gives a copy a new ID for the provider. The source's own leads the provider to what it has cached of this text.
  (await tx.doc(ProviderDoc, copy.id)).sessionId = (await tx.doc(ProviderDoc, source)).sessionId;
  return copy.id;
}
