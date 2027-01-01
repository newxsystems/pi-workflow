// Questions that an agent step has asked a person: which calls wait, and what tells the step and its calls about an answer.
import { defineDocFamily, defineSignal, type SignalKey, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { map, nullable, obj, str, type Static } from "@earendil-works/pi-schema";
import type { Delivery } from "./signals.ts";

export const ASK_TOOL = "ask";

/** What a person answered. `choice` is null when the text is none of the choices. */
export const PersonAnswer = obj({ text: str(), choice: nullable(str()), by: str() });
export type PersonAnswer = Static<typeof PersonAnswer>;

/** What a person wrote next in a session. Several messages when more than one came; `by` is null when that is not known. */
export const NextMessage = obj({ text: str(), by: nullable(str()), tags: map(str()) });
export type NextMessage = Static<typeof NextMessage>;

/** Whom an answer goes to: one call of the ask tool, or a wait of workflow code. */
export type Question = { choices: string[] } & (
  | { kind: "call"; step: TaskId; call: TaskId }
  | { kind: "wait"; key: string }
);

/**
 * How a call ended: with an answer, with another message the person wrote instead, or because that message went to another
 * call of the same step.
 */
export type CallEnd = { kind: "answered" | "instead"; answer: PersonAnswer } | { kind: "elsewhere" };

export type StepQuestionsState = {
  /** Every call of the tool by its task; null while its question is open. */
  calls: Record<string, CallEnd | null>;
  /** Grows when the first question opens and when the last one closes; it names the signal that tells the step. */
  changes: number;
};

/** One document per agent step that has the tool, by the step's task ID. */
export const StepQuestions = defineDocFamily<StepQuestionsState, StepQuestionsState>({
  kind: "wf.step-questions",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: (value, _ops, { deltasSinceBase }) => deltasSinceBase > Object.keys(value.calls).length + 8,
});

const QuestionsChanged = defineSignal({ name: "wf.questions-changed", version: 1, schema: obj({}) });
const Answered = defineSignal({ name: "wf.answered", version: 1, schema: obj({}) });

/** What a call sleeps on until its question is closed. */
export function answeredKey(): SignalKey<object> {
  return Answered.key("answer");
}

/** What a step sleeps on until its first question opens, or its last one closes. */
export function questionsKey(questions: Readonly<StepQuestionsState>): SignalKey<object> {
  return QuestionsChanged.key(changeKey(questions.changes + 1));
}

function changeKey(changes: number): string {
  return `questions-${changes}`;
}

export function stepQuestions(tx: Tx, step: TaskId): Promise<StepQuestionsState> {
  return tx.doc(StepQuestions, String(step), { calls: {}, changes: 0 });
}

export function hasOpenQuestions(questions: Readonly<StepQuestionsState>): boolean {
  return Object.values(questions.calls).some((end) => end === null);
}

/** Opens the question of one call; the first one tells the step, which then gives its slot back. */
export function openQuestion(questions: StepQuestionsState, step: TaskId, call: TaskId): Delivery[] {
  const first = !hasOpenQuestions(questions);
  questions.calls[String(call)] = null;
  return first ? [changed(questions, step)] : [];
}

/** Closes one open question; the last one lets the step queue for a slot again. */
export function closeQuestion(questions: StepQuestionsState, step: TaskId, call: TaskId, end: CallEnd): Delivery[] {
  questions.calls[String(call)] = end;
  const closed: Delivery = { id: call, token: Answered, key: "answer" };
  return hasOpenQuestions(questions) ? [closed] : [closed, changed(questions, step)];
}

/** Closes every open question of a step, because the person wrote something else, which one of the calls gets. */
export function closeAll(
  questions: StepQuestionsState,
  step: TaskId,
  answer: PersonAnswer,
): { call: TaskId; tell: Delivery[] } | undefined {
  const open = Object.keys(questions.calls).filter((call) => questions.calls[call] === null);
  const calls = open.map((call) => Number(call) as TaskId); // the keys are task IDs
  const call = calls[0];
  if (call === undefined) return undefined;
  const tell = calls.flatMap((one) =>
    closeQuestion(questions, step, one, one === call ? { kind: "instead", answer } : { kind: "elsewhere" }));
  return { call, tell };
}

function changed(questions: StepQuestionsState, step: TaskId): Delivery {
  questions.changes++;
  return { id: step, token: QuestionsChanged, key: changeKey(questions.changes) };
}

/** An answer in a person's words; a text that is one of the choices counts as that choice. */
export function personAnswer(choices: readonly string[], text: string, by: string): PersonAnswer {
  const said = text.trim().toLowerCase();
  return { text, choice: choices.find((choice) => choice.trim().toLowerCase() === said) ?? null, by };
}
