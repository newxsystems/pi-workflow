// The ask tool: an agent asks a person and sleeps until the answer, without a slot and without using up its time.
import {
  defineTool,
  InboxDoc,
  type TaskId,
  type ToolExecutionApi,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { AnswerDoc } from "./answer.ts";
import { errorText } from "./bounds.ts";
import { callHold } from "./pause-gate.ts";
import { answeredKey, ASK_TOOL, openQuestion, StepQuestions, stepQuestions, type CallEnd } from "./questions.ts";
import { RunDoc } from "./run-doc.ts";
import { recordSent, type Messenger } from "./sent-messages.ts";
import { sessionOf } from "./session-doc.ts";
import { deliverAll } from "./signals.ts";
import { messageCame } from "./unread.ts";

const MESSAGE_FIRST = "The person has just written another message, which follows. Ask again when you still need to.";

type AskArgs = { question: string; choices?: string[] };

export function askTool(messenger: Messenger, where: string) {
  return defineTool({
    name: ASK_TOOL,
    description:
      `Ask the person this work is for a question on ${where} and wait for the answer, which can take long. Ask only what ` +
      "you cannot find out or decide yourself. The person sees only the question, so say what it is about. Write plain " +
      "text, no Markdown. choices are short answers to pick from; the person can always answer in their own words.",
    parameters: obj({
      question: str({ minLength: 1 }),
      choices: opt(arr(str({ minLength: 1, maxLength: 60 }), { maxItems: 10 })),
    }),
    // A rerun finds the question that the first run stored; one that was only just posted is asked again.
    replay: "safe",
    // A script keeps its own time limit and stays in memory; a person can take far longer.
    callers: ["model"],
    async execute(args, api, context) {
      const answer = await api.snapshot(AnswerDoc, api.conversationId, context);
      if (answer === undefined || answer.agentTaskId === 0) return said("This tool needs an open agent step.", true);
      const step = answer.agentTaskId as TaskId; // stored as a number
      const end = (await api.snapshot(StepQuestions, String(step), context))?.calls[String(api.taskId)];
      if (end === undefined) {
        const problem = await ask(messenger, args, step, api, context);
        if (problem !== undefined) return said(problem, true);
      }
      if (end === undefined || end === null) return { sleep: { signals: [answeredKey()] } };
      // The answer is there, but the model goes on only when the step has a slot again.
      const hold = await callHold(api, context);
      if (hold !== undefined) return { sleep: { signals: [hold] } };
      return said(endText(end));
    },
  });
}

/** Posts the question and stores that this call waits for its answer. */
async function ask(
  messenger: Messenger,
  args: AskArgs,
  step: TaskId,
  api: ToolExecutionApi,
  context: Context,
): Promise<string | undefined> {
  const session = await sessionOf(api, context);
  const run = session === undefined ? undefined : await api.getTask(session.runId as TaskId, context); // a stored run ID
  if (run === undefined) return "This session belongs to no run; nothing was asked.";
  const doc = await api.snapshot(RunDoc, run.conversationId, String(run.id), context);
  const queued = (await api.snapshot(InboxDoc, api.conversationId, context))?.items.some((item) => item.mode === "steer");
  if (queued === true) return MESSAGE_FIRST;
  const choices = args.choices ?? [];
  let keys: readonly string[];
  try {
    keys = await messenger.post({ text: args.question, choices }, doc?.tags ?? {}, context.abortSignal);
  } catch (error) {
    return `The question was not sent: ${errorText(error)}`;
  }
  return api.commit(async (tx) => {
    const answer = await tx.doc(AnswerDoc, api.conversationId);
    if (await messageCame(tx, api.conversationId)) {
      // It would wait unread behind the question. A reply to the question now goes to the session.
      await recordSent(tx, keys, run.id, api.conversationId);
      return MESSAGE_FIRST;
    }
    if (!answer.open || answer.answeredAt !== null || answer.gaveUpAt !== null) {
      // Another call of the same turn has finished the step: nobody waits for this answer.
      await recordSent(tx, keys, run.id, api.conversationId);
      return "The step has already finished.";
    }
    await deliverAll(tx, openQuestion(await stepQuestions(tx, step), step, api.taskId));
    await recordSent(tx, keys, run.id, api.conversationId, { kind: "call", step, call: api.taskId, choices });
    return undefined;
  }, context);
}

function endText(end: CallEnd): string {
  if (end.kind === "elsewhere") return "The person wrote something else instead of an answer; another question of yours got it.";
  const { text } = end.answer;
  return end.kind === "answered" ? `The answer: ${text}` : `The person did not answer this question, but wrote:\n\n${text}`;
}

function said(text: string, isError = false): ToolExecutionResult {
  return { output: [{ type: "text", text }], ...(isError ? { isError } : {}) };
}
