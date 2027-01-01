// The answer of one agent step: a per-session document, its finish and give_up tools, and the task that counts refused calls.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolCall } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  defineDoc,
  defineExtension,
  defineSignal,
  defineTask,
  defineTool,
  GenerationTask,
  hook,
  hookTask,
  ToolResultEntry,
  type ConversationId,
  type TaskId,
  type ToolExecutionApi,
  type ToolRegistration,
  type ToolTaskInput,
  type Tx,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { answerFilesProblem } from "./answer-files.ts";
import { miniAppProblem } from "./mini-app.ts";
import { boundValue, toJsonValue } from "./bounds.ts";
import { ASK_TOOL, hasOpenQuestions, stepQuestions } from "./questions.ts";
import { schemaProblem } from "./schema.ts";
import { SessionDoc } from "./session-doc.ts";
import { messageAhead, takeBackUnread } from "./unread.ts";

/** How many failed chances (refused answers and runs without an answer together) a step accepts. */
export const MAX_FAILURES = 3;
/** Bound of a give_up's three fields together. */
export const MAX_GIVE_UP_BYTES = 16 * 1024;
/** Bound of a refused call's problem text kept in the answer document. */
const MAX_PROBLEM_CHARS = 2_000;

/** A give_up call's fields, kept in the failure's detail. */
export type GiveUpDetail = { reason: string; attempted: string; evidence: string };

/** State of one session's answer document. Every step opens it, and closes it in the commit that ends the step. */
export type AnswerDocState = {
  open: boolean;
  /** The agent step operation key this answer belongs to. */
  step: string | null;
  /** The agent step task, so an abandoned step can be woken without waiting for its model run. */
  agentTaskId: number;
  /** One wait key for the abandoned signal of this step. */
  signalKey: string;
  /** The step's schema, checked inside finish. */
  schema: JsonValue | null;
  /** The field of the answer that lists files to send, when the step names one. */
  files?: string;
  /** The field of the answer that names a mini app. */
  miniApp?: string;
  /** How many chances failed, whether a refused finish or a run that ended without an answer. */
  failures: number;
  /** Tool calls already counted: a replayed call after a crash must not count a second time. */
  refusedCalls: Record<string, true>;
  /** The last failed chance: a refused finish or a normal run without finish. */
  lastProblem: string | null;
  answer: JsonValue;
  /** When a valid finish was stored; null until then. */
  answeredAt: number | null;
  gaveUp: GiveUpDetail | null;
  /** When a valid give_up was stored; null until then. */
  gaveUpAt: number | null;
  /** Set when the failure count is exhausted; the step fails with lastProblem. */
  abandoned: boolean;
};

/** The answer document of one session conversation; a new step reopens it. */
export const AnswerDoc = defineDoc<AnswerDocState>({
  kind: "wf.answer",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    open: false,
    step: null,
    agentTaskId: 0,
    signalKey: "",
    schema: null,
    failures: 0,
    refusedCalls: {},
    lastProblem: null,
    answer: null,
    answeredAt: null,
    gaveUp: null,
    gaveUpAt: null,
    abandoned: false,
  }),
  checkpointWhen: () => false,
});

/** Wakes an agent step whose model kept refusing answers, without waiting for its submission to settle. */
export const AnswerAbandoned = defineSignal({ name: "wf.answer-abandoned", version: 1, schema: obj({}) });

type ToolProblem = { message: string } | undefined;

/** A tool result for the model; none of these carry a secret, only the step's own problem text. */
function answerResult(text: string, isError = false): {
  output: [{ type: "text"; text: string }];
  isError?: boolean;
} {
  return isError ? { output: [{ type: "text", text }], isError: true } : { output: [{ type: "text", text }] };
}

/** The open answer belongs to this step of this session. */
function toolProblem(doc: Readonly<AnswerDocState>): ToolProblem {
  if (!doc.open || doc.step === null || doc.schema === null) {
    return { message: "There is no open agent step to finish; answer in text only if no finish tool is offered." };
  }
  if (doc.abandoned) {
    return { message: `The step already failed after ${MAX_FAILURES} failed chances: ${doc.lastProblem ?? "no usable answer"}` };
  }
  return undefined;
}

/** Why a value does not match a schema, or undefined when it does. */
export function answerValueProblem(schema: JsonValue, value: unknown): string | undefined {
  if (typeof schema !== "boolean" && (typeof schema !== "object" || schema === null || Array.isArray(schema))) {
    return "the step's schema is not a JSON Schema";
  }
  return schemaProblem(schema, value);
}

/** The value after the model's own JSON text in a string is parsed, when that text matches the schema. */
export function parseAnswerValue(schema: JsonValue, value: unknown): unknown {
  if (answerValueProblem(schema, value) === undefined) return value;
  if (typeof value !== "string") return value;
  try {
    const parsed = JSON.parse(value) as unknown; // the model may send JSON text in a string
    if (answerValueProblem(schema, parsed) === undefined) return parsed;
  } catch {
    // The original validation problem already says what is wrong.
  }
  return value;
}

/** The JSON value a finish argument means, including JSON text inside a string. */
export function finishValue(schema: JsonValue, value: unknown): { value: JsonValue } | { problem: string } {
  const candidate = parseAnswerValue(schema, value);
  const problem = answerValueProblem(schema, candidate);
  if (problem !== undefined) return { problem };
  const bounded = boundValue(candidate, "The agent answer");
  if ("message" in bounded) return { problem: bounded.message };
  return { value: bounded.value };
}

const NEW_MESSAGE = "Another message came in before this; it follows now. Take it into account, then finish the step again.";
const OPEN_QUESTION = "You asked a question that is still open. Finish the step when you have read the answer.";

/** Why this step cannot end yet, though it is no fault of the answer: somebody's words are still on their way to the agent. */
async function mustWait(tx: Tx, conversationId: ConversationId, step: number): Promise<string | undefined> {
  const { tools } = await tx.doc(SessionDoc, conversationId);
  const asks = tools.includes(ASK_TOOL) && hasOpenQuestions(await stepQuestions(tx, step as TaskId)); // stored as a number
  if (asks) return OPEN_QUESTION;
  return await messageAhead(tx, conversationId) ? NEW_MESSAGE : undefined;
}

/** Records one failed chance by call ID; after the last one it abandons the step and wakes it. */
export async function refuseAnswerInTx(
  tx: Tx,
  conversationId: ConversationId,
  callId: string,
  problem: string,
): Promise<boolean> {
  const doc = await tx.doc(AnswerDoc, conversationId);
  if (!doc.open || doc.step === null || doc.abandoned) return doc.abandoned;
  // A step stored by an earlier version has no call map yet.
  const refusedCalls = doc.refusedCalls ?? {};
  // The call ID makes a counted refusal idempotent across a crash between the count and the tool's result.
  if (refusedCalls[callId] === true) return doc.abandoned;
  refusedCalls[callId] = true;
  doc.refusedCalls = refusedCalls;
  doc.failures++;
  doc.lastProblem = problem;
  if (doc.failures >= MAX_FAILURES) {
    doc.abandoned = true;
    // A cast because the document stores the numeric task ID; this host wrote the agent task ID there.
    await tx.signal(doc.agentTaskId as TaskId, AnswerAbandoned, doc.signalKey, {});
  }
  return doc.abandoned;
}

/** Records a failed chance through a tool call's API. */
async function refuseAnswer(
  api: ToolExecutionApi,
  problem: string,
  context: Parameters<ToolExecutionApi["commit"]>[1],
): Promise<{ abandoned: boolean }> {
  let abandoned = false;
  await api.commit(async (tx) => {
    abandoned = await refuseAnswerInTx(tx, api.conversationId, api.callId, problem);
  }, context);
  return { abandoned };
}

type FinishArgument = { found: true; value: JsonValue } | { found: false };

/** The `value` property of a finish call's arguments. */
function finishArguments(args: unknown): FinishArgument {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return { found: false };
  if (!Object.hasOwn(args, "value")) return { found: false };
  const record = args as Record<string, unknown>; // the Harness passes the call's JSON arguments
  const value = toJsonValue(record["value"]);
  return "problem" in value ? { found: false } : { found: true, value: value.value };
}

/** The value of one tool call, for a model-issued call and for a nested one. */
function finishCallValue(call: ToolCall): FinishArgument {
  if (call.name !== "finish" || !Object.hasOwn(call.arguments, "value")) return { found: false };
  const value = toJsonValue(call.arguments["value"]);
  return "problem" in value ? { found: false } : { found: true, value: value.value };
}

/**
 * The value the model sent, read from the call in the transcript: the Harness's validated arguments may have been
 * coerced, and the answer must be stored as the model sent it.
 */
async function rawFinishValue(api: ToolExecutionApi, context: Context): Promise<FinishArgument> {
  const record = await api.getTask(api.taskId, context);
  const input = record?.input as ToolTaskInput | undefined; // the finish call's own durable input
  if (input === undefined) return { found: false };
  if (input.kind === "nested") return finishCallValue(input.call);
  const assistant = input.assistant;
  const callId = input.callId;
  let found: FinishArgument = { found: false };
  await api.commit(async (tx) => {
    const entry = await tx.entry(AssistantEntry, assistant);
    const message = entry?.model?.[0];
    if (message === undefined || message.role !== "assistant") return;
    for (const part of message.content) {
      if (part.type === "toolCall" && part.id === callId && part.name === "finish") {
        found = finishCallValue(part);
        return;
      }
    }
  }, context);
  return found;
}

/** Parses JSON text in a string before the Harness's argument check, so the schema can decide on the value. */
function prepareFinishArguments(schema: JsonValue, args: unknown): unknown {
  const current = finishArguments(args);
  if (!current.found) return args;
  const checked = finishValue(schema, current.value);
  if ("problem" in checked) return args;
  const record = args as Record<string, unknown>; // the arguments are a JSON object with a value
  return { ...record, value: checked.value };
}

/** The argument schema of one step's finish: value means inside the tool what the step's schema means alone. */
type FinishParameters = {
  type: "object";
  properties: { value: JsonValue };
  required: string[];
  additionalProperties: false;
};

/**
 * The parameter schema with the step schema under `value`. A schema with a `$ref` and without `$id` gets one on the
 * same base directory pi-schema uses for a root schema, so its local and relative `$ref`s resolve as they do alone
 * rather than against the wrapper. A schema without `$ref` stays exactly as declared: some providers refuse `$id`.
 */
function finishParameters(schema: JsonValue, id: string): FinishParameters {
  let value = schema;
  if (
    typeof schema === "object" &&
    schema !== null &&
    !Array.isArray(schema) &&
    !Object.hasOwn(schema, "$id") &&
    containsRef(schema)
  ) {
    value = { ...schema, $id: id };
  }
  return { type: "object", properties: { value }, required: ["value"], additionalProperties: false };
}

/** Whether a JSON Schema uses `$ref` anywhere; only then can a new root `$id` change its meaning. */
function containsRef(value: JsonValue): boolean {
  if (Array.isArray(value)) return value.some(containsRef);
  if (typeof value !== "object" || value === null) return false;
  if (Object.hasOwn(value, "$ref")) return true;
  return Object.values(value).some(containsRef);
}

/** Why what the answer wants to send, files or a mini app, cannot be sent. */
async function sendProblem(
  answer: JsonValue,
  { files, miniApp }: Readonly<AnswerDocState>,
  api: ToolExecutionApi,
  context: Context,
): Promise<string | undefined> {
  return (files === undefined ? undefined : await answerFilesProblem(answer, files, api.env, context)) ??
    (miniApp === undefined ? undefined : await miniAppProblem(answer, miniApp, api.env, context));
}

/** The finish tool of one step schema: its value is that schema, and the answer is stored as the model sent it. */
export function finishTool(schema: JsonValue, hash: string): ToolRegistration {
  const parameters = finishParameters(schema, `https://json-schema.invalid/wf-finish-${hash}.json`);
  return {
    name: "finish",
    description:
      "End the current agent step with the answer. Call it to finish the step; value must match the step's JSON " +
      "Schema in this tool's parameters. Use give_up instead when the step cannot be done.",
    parameters,
    replay: "safe",
    prepareArguments(args) {
      return prepareFinishArguments(schema, args);
    },
    async execute(args, api, context) {
      const doc = await api.snapshot(AnswerDoc, api.conversationId, context);
      if (doc === undefined) return answerResult("There is no open agent step to finish.", true);
      const problem = toolProblem(doc);
      if (problem !== undefined) {
        // A step already abandoned stays abandoned on a replayed call, without counting again.
        return doc.abandoned
          ? { ...answerResult(problem.message, true), control: { terminate: true } }
          : answerResult(problem.message, true);
      }
      const stored = doc.schema;
      if (stored === null) return answerResult("There is no open agent step to finish.", true);
      const raw = await rawFinishValue(api, context);
      const fallback = finishArguments(args);
      const value = raw.found ? raw.value : fallback.found ? fallback.value : undefined;
      if (value === undefined) return answerResult("The finish call carried no value; call finish with one.", true);
      const checked = finishValue(stored, value);
      const answer = "problem" in checked ? null : checked.value;
      const unusable = "problem" in checked ? checked.problem : await sendProblem(answer, doc, api, context);
      if (unusable !== undefined) {
        const { abandoned } = await refuseAnswer(api, unusable, context);
        const text = `Your answer was not usable: ${unusable}.`;
        return abandoned
          ? { ...answerResult(text, true), control: { terminate: true } }
          : answerResult(`${text} Call finish again with a corrected value.`, true);
      }
      let written = false;
      let wait: string | undefined;
      await api.commit(async (tx) => {
        const current = await tx.doc(AnswerDoc, api.conversationId);
        if (current.open === false || current.step !== doc.step || current.abandoned) return;
        wait = await mustWait(tx, api.conversationId, current.agentTaskId);
        if (wait !== undefined) return;
        const takeBack = await takeBackUnread(tx, api.conversationId);
        takeBack();
        current.answer = answer;
        current.answeredAt = api.now();
        current.lastProblem = null;
        written = true;
      }, context);
      if (wait !== undefined) return answerResult(wait, true);
      if (!written) return answerResult("The step changed while this finish was being stored; it is ignored.", true);
      return { ...answerResult("The answer was recorded."), control: { terminate: true } };
    },
  };
}

/** The give_up tool: fails the step with its reason and keeps the three fields in the failure detail. */
export const GiveUpTool = defineTool({
  name: "give_up",
  description:
    "End the current agent step as impossible. Use it only when the step cannot be done; give the reason, what was " +
    "attempted, and the evidence.",
  parameters: obj({ reason: str(), attempted: str(), evidence: str() }),
  replay: "safe",
  async execute(args, api, context) {
    const doc = await api.snapshot(AnswerDoc, api.conversationId, context);
    if (doc === undefined) return answerResult("There is no open agent step to give up.", true);
    const problem = toolProblem(doc);
    if (problem !== undefined) return answerResult(problem.message, true);
    const reason = args.reason.trim();
    const attempted = args.attempted.trim();
    const evidence = args.evidence.trim();
    if (reason === "" || attempted === "" || evidence === "") {
      return answerResult("give_up needs a reason, what was attempted, and evidence; none may be empty.", true);
    }
    const bytes = Buffer.byteLength(reason + attempted + evidence, "utf8");
    if (bytes > MAX_GIVE_UP_BYTES) {
      return answerResult(`give_up's reason, attempted and evidence together must be at most ${MAX_GIVE_UP_BYTES} bytes.`, true);
    }
    let written = false;
    let wait: string | undefined;
    await api.commit(async (tx) => {
      const current = await tx.doc(AnswerDoc, api.conversationId);
      if (current.open === false || current.step !== doc.step || current.abandoned) return;
      wait = await mustWait(tx, api.conversationId, current.agentTaskId);
      if (wait !== undefined) return;
      const takeBack = await takeBackUnread(tx, api.conversationId);
      takeBack();
      current.gaveUp = { reason, attempted, evidence };
      current.gaveUpAt = api.now();
      current.answer = null;
      current.answeredAt = null;
      written = true;
    }, context);
    if (wait !== undefined) return answerResult(wait, true);
    if (!written) return answerResult("The step changed while this give_up was being stored; it is ignored.", true);
    return { ...answerResult(`Gave up: ${reason}`), control: { terminate: true } };
  },
});

/** One call the Harness refused before the finish tool ran. */
export type RefusedFinishCall = { callId: string; problem: string };

/** Input of the task that counts a round's invalid finish calls: they are answers the model tried to give. */
export type InvalidFinishInput = { calls: RefusedFinishCall[] };

/** What an afterTools task completes with: end the run when the finish limit was reached. */
export type InvalidFinishDecision = { terminate?: true };

/** Counts Harness-refused finish calls in the commit that ends the round; the finish limit can end the run early. */
export const InvalidFinishTask = defineTask<InvalidFinishInput, { phase: "count" }, InvalidFinishDecision>({
  name: "wf.invalid-finish",
  version: 1,
  initial: () => ({ phase: "count" }),
  phases: {
    count: (task, runtime, context) =>
      runtime.commit(async (tx) => {
        const doc = await tx.doc(AnswerDoc, runtime.conversationId);
        let abandoned = false;
        if (doc.open && doc.step !== null) {
          abandoned = doc.abandoned;
          for (const call of task.input.calls) {
            if (abandoned) break;
            abandoned = await refuseAnswerInTx(tx, runtime.conversationId, call.callId, call.problem);
          }
        }
        return {
          status: "terminal",
          outcome: { status: "completed", result: abandoned ? { terminate: true } : {} },
        };
      }, context),
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
});

/** Keeps a refused call's problem small enough for the answer document. */
function boundedProblem(text: string): string {
  return text.length <= MAX_PROBLEM_CHARS ? text : `${text.slice(0, MAX_PROBLEM_CHARS)}…`;
}

/** After a tool round, asks for the counting task for each finish call the Harness refused as invalid_arguments. */
export const RefusedFinishHook = hook(GenerationTask, {
  async afterTools(_assistant, results, api, context) {
    const calls: RefusedFinishCall[] = [];
    for (const id of results) {
      const entry = await api.entry(ToolResultEntry, id, context);
      if (entry === undefined) continue;
      const result = entry.model?.[0];
      if (result === undefined || result.role !== "toolResult" || result.toolName !== "finish") continue;
      const invalid = entry.data.diagnostics.find(
        (diagnostic) => diagnostic.code === "invalid_arguments" && diagnostic.severity === "error",
      );
      if (invalid === undefined) continue;
      calls.push({ callId: result.toolCallId, problem: boundedProblem(invalid.message) });
    }
    if (calls.length === 0) return undefined;
    return { tasks: [hookTask(InvalidFinishTask, { calls })] };
  },
});

/**
 * The fixed extension every step selects: give_up and the hook that counts refused finish calls. Conversations
 * configured before M5b selected this name too, so an open old step keeps give_up; its finish tool is gone.
 */
export const AnswerExtension = defineExtension({
  name: "wf.answers",
  tools: [GiveUpTool],
  hooks: [RefusedFinishHook],
});
