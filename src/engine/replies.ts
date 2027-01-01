// What a person wrote back to a message of a run: it answers a question, joins the agent at work, waits for the next prompt, or
// starts a run.
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineDocFamily,
  LiveDoc,
  type ConversationHandle,
  type ConversationId,
  type TaskId,
  type TaskRecord,
  type Tx,
} from "@earendil-works/pi-durable";
import { AnswerDoc } from "./answer.ts";
import type { Workflow } from "./context.ts";
import { appendEvents } from "./events.ts";
import {
  ASK_TOOL,
  closeAll,
  closeQuestion,
  personAnswer,
  stepQuestions,
  type NextMessage,
  type PersonAnswer,
  type Question,
} from "./questions.ts";
import type { SentMessageState } from "./sent-messages.ts";
import { SessionDoc } from "./session-doc.ts";
import { deliverAll } from "./signals.ts";
import { replyText } from "./unread.ts";
import { emptyInbox, EventInbox } from "./waits.ts";

/** The session a new run goes on with, and the agent that session keeps. */
export type RepliedSession = { readonly id: ConversationId; readonly agent: string };

type AnyTaskRecord = TaskRecord<JsonValue, JsonValue, unknown>;

type ReplyTo = {
  /** The key of this message. A second delivery of it changes nothing. */
  readonly key: string;
  /** The key of the message it replies to. */
  readonly to: string;
  readonly by: string;
};

/** The person pressed the button of a choice, by its number. */
export type PressedReply = ReplyTo & { readonly choice: number };

export type WrittenReply = ReplyTo & {
  /** What the person wrote; the answer, when it goes to a question. */
  readonly words: string;
  /** The same below a quote of the message it replies to, for an agent. */
  readonly text: string;
  /** Tags of the run it starts, if it starts one. */
  readonly tags?: Record<string, string>;
  /**
   * The run that takes the reply when no agent does. `text` also holds earlier replies that no agent read. Without a session
   * the message replied to was a notice, or is not known.
   */
  readonly start: (session: RepliedSession | undefined, text: string) => { workflow: Workflow; input: JsonValue };
};

export type Reply = PressedReply | WrittenReply;

/**
 * `answered`: it went to the question. `joined`: the agent at work reads it after its current tools, or the run that waited for it
 * goes on with it. `kept`: it goes along with the session's next prompt. `known`: it was taken before. `closed`: the question
 * of the button takes no answer any more.
 * `ending`: the session's agent finishes right now; try again in a moment.
 */
export type ReplyResult =
  | { result: "answered" | "joined" | "kept" | "started" | "known"; id: TaskId }
  | { result: "closed" | "ending" };

/** One document per reply that was taken, by the reply's key. */
const TakenReply = defineDocFamily<{ runId: number }, { runId: number }>({
  kind: "wf.taken-reply",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

export type ReplyHost = {
  now(): number;
  /** Starts the reply's run in this commit. */
  start(tx: Tx, reply: WrittenReply, session: RepliedSession | undefined, text: string): Promise<TaskId>;
  /** Delivers to a wait of any run; false when it takes no value any more. */
  deliver(tx: Tx, run: TaskId, key: string, answer: PersonAnswer | NextMessage): Promise<boolean>;
  /** Whether this host has the workflow version of the run; without it the run does not go on. */
  serves(run: AnyTaskRecord): boolean;
};

/**
 * Takes a reply, given the record of the message it replies to and the newest continuation of that message's session, both as
 * read before this commit; undefined when a newer continuation was made meanwhile. One commit looks and acts, so replies
 * that come together are taken one after the other.
 */
export async function takeReply(
  tx: Tx,
  host: ReplyHost,
  reply: Reply,
  sent: Readonly<SentMessageState> | undefined,
  newest: ConversationHandle | undefined,
): Promise<ReplyResult | undefined> {
  const taken = await tx.doc(TakenReply, reply.key, { runId: 0 });
  if (taken.runId !== 0) return { result: "known", id: taken.runId as TaskId }; // a stored run ID
  const result = await answer(tx, host, reply, sent) ??
    ("choice" in reply
      ? { result: "closed" as const }
      : newest === undefined
        ? { result: "started" as const, id: await host.start(tx, reply, undefined, reply.text) }
        : await takeSessionReply(tx, host, reply, newest));
  if (result !== undefined && "id" in result) taken.runId = result.id;
  return result;
}

/** Hands the reply to the question it replies to; undefined when that was no question, or it is closed. */
async function answer(
  tx: Tx,
  host: ReplyHost,
  reply: Reply,
  sent: Readonly<SentMessageState> | undefined,
): Promise<ReplyResult | undefined> {
  if (sent?.question === undefined) return undefined;
  const id = sent.runId as TaskId; // a stored run ID
  const said = answerOf(reply, sent.question);
  if (said === undefined) return undefined;
  if (sent.question.kind === "wait") {
    return await host.deliver(tx, id, sent.question.key, said) ? { result: "answered", id } : undefined;
  }
  const { step, call } = sent.question;
  const [run, stepTask] = [await tx.task(id), await tx.task(step)];
  const questions = await stepQuestions(tx, step);
  if (run === undefined || !isLive(run) || !isLive(stepTask) || questions.calls[String(call)] !== null) return undefined;
  await deliverAll(tx, closeQuestion(questions, step, call, { kind: "answered", answer: said }));
  if (sent.conversationId !== null) await tellReceived(tx, host, reply, run, sent.conversationId);
  return { result: "answered", id };
}

function answerOf(reply: Reply, question: Question): PersonAnswer | undefined {
  if ("words" in reply) return personAnswer(question.choices, reply.words, reply.by);
  const choice = question.choices[reply.choice];
  return choice === undefined ? undefined : { text: choice, choice, by: reply.by };
}

async function takeSessionReply(
  tx: Tx,
  host: ReplyHost,
  reply: WrittenReply,
  newest: ConversationHandle,
): Promise<ReplyResult | undefined> {
  const session = await tx.doc(SessionDoc, newest.id);
  const { next } = session;
  if (next !== undefined && next.session !== null) return undefined;
  const run = await tx.task(session.runId as TaskId); // a stored run ID
  if (run === undefined) throw new Error(`Session ${newest.id} belongs to no run`);
  const nextRun = next === undefined ? undefined : await tx.task(next.run);
  const answerDoc = await tx.doc(AnswerDoc, newest.id);
  const working = (await tx.doc(LiveDoc, newest.id)).run !== undefined;
  const open = isLive(run) && answerDoc.open && answerDoc.answeredAt === null && answerDoc.gaveUpAt === null && !answerDoc.abandoned;

  // An earlier reply started a run that has not made its copy of this session yet; the copy takes what is kept for it.
  if (next !== undefined && nextRun !== undefined && isLive(nextRun)) {
    next.early.push(reply.text);
    await tellReceived(tx, host, reply, run, newest.id);
    return { result: "kept", id: nextRun.id };
  }
  const from = { by: reply.by, tags: { ...reply.tags } };
  // Should no agent read this reply, it becomes the next message, and the answer to that goes to the newest one.
  if (session.listens !== undefined) session.listens = { ...session.listens, last: from };
  if (open && working) {
    const step = answerDoc.agentTaskId as TaskId; // stored as a number
    const said: PersonAnswer = { text: reply.text, choice: null, by: reply.by };
    const closed = session.tools.includes(ASK_TOOL) ? closeAll(await stepQuestions(tx, step), step, said) : undefined;
    if (closed !== undefined) {
      // Behind an open question the reply would wait unread, so it takes the place of the answer.
      await deliverAll(tx, closed.tell);
      session.joined = [...session.joined ?? [], { call: closed.call, text: reply.text }];
    } else {
      const id = await newest.submit(tx, { type: "input", content: replyText(reply.text), whenBusy: "steer" });
      session.joined = [...session.joined ?? [], { id, text: reply.text }];
    }
    await tellReceived(tx, host, reply, run, newest.id);
    return { result: "joined", id: run.id };
  }
  if (open || (isLive(run) && session.promptAhead === true)) {
    session.early = [...session.early ?? [], reply.text];
    await tellReceived(tx, host, reply, run, newest.id);
    return { result: "kept", id: run.id };
  }
  const { listens } = session;
  if (listens !== undefined && isLive(run) && host.serves(run)) {
    if (listens.key === null) {
      session.early = [...session.early ?? [], reply.text];
      await tellReceived(tx, host, reply, run, newest.id);
      return { result: "kept", id: run.id };
    }
    // Only a reminder's turn leaves unread replies beside an open wait. A wait whose time is up takes none.
    const text = [...session.early ?? [], reply.text].join("\n\n");
    if (await host.deliver(tx, run.id, listens.key, { text, ...from })) {
      session.early = [];
      session.listens = { key: null };
      return { result: "joined", id: run.id };
    }
  }
  if (working) return { result: "ending" };
  const texts = [...session.early ?? [], ...next?.early ?? [], reply.text];
  const id = await host.start(tx, reply, { id: newest.id, agent: session.agent ?? "default" }, texts.join("\n\n"));
  session.early = [];
  session.next = { run: id, session: null, early: [] };
  return { result: "started", id };
}

/**
 * The wait `key` of a run opens for the next message in this session; called in the commit that creates it, ahead of it.
 * Replies that were kept until now are its message at once.
 */
export async function listen(tx: Tx, conversationId: ConversationId, key: string, inboxKey: string): Promise<void> {
  const session = await tx.doc(SessionDoc, conversationId);
  const { early = [], listens } = session;
  if (early.length === 0) {
    session.listens = { key };
    return;
  }
  const inbox = await tx.doc(EventInbox, inboxKey, emptyInbox());
  const { by = null, tags = {} } = listens?.last ?? {};
  inbox.empty = false;
  inbox.delivered = true;
  inbox.by = by;
  inbox.value = { text: early.join("\n\n"), by, tags: { ...tags } };
  session.early = [];
  session.listens = { key: null };
}

function isLive(task: AnyTaskRecord | undefined): boolean {
  return task !== undefined && task.state.status !== "terminal" && task.state.status !== "completing";
}

async function tellReceived(tx: Tx, host: ReplyHost, reply: Reply, run: AnyTaskRecord, id: ConversationId): Promise<void> {
  const { session } = await tx.doc(SessionDoc, id);
  await appendEvents(tx, run.conversationId, [
    { at: host.now(), runId: run.id, type: "message.received", key: session, by: reply.by },
  ]);
}
