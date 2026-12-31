// Replies of people that a session's agent has not read yet: queued behind its tools, or kept for its next prompt.
import { InboxDoc, LiveDoc, type ConversationId, type SubmissionId, type Tx } from "@earendil-works/pi-durable";
import { SessionDoc, type SessionDocState } from "./session-doc.ts";

/** How a reply reads in a session whose agent did not ask for it at that moment. */
export function replyText(text: string): string {
  return `A person replied to a message of yours:\n\n${text}`;
}

/** The next prompt of a session, with the replies that came before it went out. */
export function withEarly(session: SessionDocState, prompt: string): string {
  const early = session.early ?? [];
  if (early.length > 0) session.early = [];
  return [prompt, ...early.map(replyText)].join("\n\n");
}

/** Whether a message has come during this turn, which the agent reads only after it: queued, or handed to one of its calls. */
export async function messageCame(tx: Tx, conversationId: ConversationId): Promise<boolean> {
  if ((await tx.doc(InboxDoc, conversationId)).items.some((item) => item.mode === "steer")) return true;
  const { joined } = await tx.doc(SessionDoc, conversationId);
  const calls = ((await tx.doc(LiveDoc, conversationId)).tools ?? []).map((slot) => slot.taskId);
  return (joined ?? []).some((reply) => "call" in reply && calls.includes(reply.call));
}

/** Whether the agent will still read such a message in this step: its answer has to wait for that. */
export async function messageAhead(tx: Tx, conversationId: ConversationId): Promise<boolean> {
  const { maxTurns } = await tx.doc(SessionDoc, conversationId);
  const turns = (await tx.doc(LiveDoc, conversationId)).run?.turns ?? 0;
  // In the last turn an answer that is refused would be lost, and the message would not be read either.
  return (maxTurns === undefined || turns < maxTurns) && await messageCame(tx, conversationId);
}

/**
 * Takes back what is queued when no turn of the step will read it any more. A reply is kept for the session's next prompt or
 * the run of the next reply, so it is never lost. This reads tables; the returned function writes, after all other reads.
 */
export async function takeBackUnread(tx: Tx, conversationId: ConversationId): Promise<() => void> {
  const session = await tx.doc(SessionDoc, conversationId);
  const joined = session.joined ?? [];
  const read = await Promise.all(joined.map((reply) => inTranscript(tx, reply)));
  const unread = joined.filter((_, index) => !read[index]).map(({ text }) => text);
  const inbox = await tx.doc(InboxDoc, conversationId);
  const queued: SubmissionId[] = inbox.items.flatMap((item) => (item.mode === "steer" ? [item.id] : []));
  return () => {
    if (joined.length > 0) session.joined = [];
    if (unread.length > 0) session.early = [...unread, ...session.early ?? []];
    if (queued.length === 0) return;
    inbox.items = inbox.items.filter((item) => item.mode !== "steer");
    for (const id of queued) tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
  };
}

async function inTranscript(tx: Tx, reply: NonNullable<SessionDocState["joined"]>[number]): Promise<boolean> {
  if ("id" in reply) return (await tx.submission(reply.id))?.entry !== undefined;
  const state = (await tx.task(reply.call))?.state;
  return state?.status === "terminal" && state.outcome.status === "completed";
}
