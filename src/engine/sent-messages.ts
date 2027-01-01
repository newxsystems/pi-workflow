// Messages that runs send to people: how one is posted, and from which run and session it came, so a reply finds its way back.
import { defineDocFamily, type ConversationId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { Question } from "./questions.ts";

/** A text for a person, with the answers they can pick when it is a question, and the stored mini app it opens. */
export type Outgoing = { text: string; choices?: readonly string[]; miniApp?: { readonly id: string; readonly title: string } };

/** A file for a person: its name, and where its copy lies on the host while it is posted. */
export type OutgoingFile = { name: string; path: string };

/** A connection that can post messages, such as a Telegram bot. */
export type Messenger = {
  /**
   * Posts a message for a run with these tags, which may say where the run was asked for. It returns the keys under which a
   * reply will name the posted messages.
   */
  post(message: Outgoing, tags: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<readonly string[]>;
  /** Posts files for the same place, and returns the keys of their messages. */
  postFiles?(files: readonly OutgoingFile[], tags: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<readonly string[]>;
};

/** `conversationId` is null for a notice: a message of workflow code that belongs to no session. */
export type SentMessageState = {
  runId: number;
  conversationId: ConversationId | null;
  /** Set for a question: whom its answer goes to. */
  question?: Question;
};

/** One document per sent message, by its key. It never changes. */
export const SentMessage = defineDocFamily<SentMessageState, SentMessageState>({
  kind: "wf.sent-message",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

/** Records posted messages in the commit that stores that they were posted. */
export async function recordSent(
  tx: Tx,
  keys: readonly string[],
  runId: TaskId,
  conversationId: ConversationId | null,
  question?: Question,
): Promise<void> {
  const state: SentMessageState = { runId, conversationId, ...(question === undefined ? {} : { question }) };
  for (const key of keys) await tx.doc(SentMessage, key, structuredClone(state));
}
