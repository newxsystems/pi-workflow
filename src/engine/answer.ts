// The answer of one agent step: a per-session document, and the finish and give_up tools that write it.
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineDoc,
  defineExtension,
  defineSignal,
  defineTool,
  type TaskId,
  type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { obj, str, unknown } from "@earendil-works/pi-schema";
import { boundValue } from "./bounds.ts";
import { schemaProblem } from "./schema.ts";

/** How many failed chances (refused answers and runs without an answer together) a step accepts. */
export const MAX_FAILURES = 3;
/** Bound of a give_up's three fields together. */
export const MAX_GIVE_UP_BYTES = 16 * 1024;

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

/** The JSON value a finish argument means, including JSON text inside a string. */
function finishValue(schema: JsonValue, value: unknown): { value: JsonValue } | { problem: string } {
  let candidate = value;
  let problem = schemaProblemFor(schema, candidate);
  if (problem !== undefined && typeof candidate === "string") {
    try {
      const parsed = JSON.parse(candidate) as unknown; // the model may send JSON text in a string
      const parsedProblem = schemaProblemFor(schema, parsed);
      if (parsedProblem === undefined) {
        candidate = parsed;
        problem = undefined;
      }
    } catch {
      // The original validation problem already says what is wrong.
    }
  }
  if (problem !== undefined) return { problem };
  const bounded = boundValue(candidate, "The agent answer");
  if ("message" in bounded) return { problem: bounded.message };
  return { value: bounded.value };
}

function schemaProblemFor(schema: JsonValue, value: unknown): string | undefined {
  if (typeof schema !== "boolean" && (typeof schema !== "object" || schema === null || Array.isArray(schema))) {
    return "the step's schema is not a JSON Schema";
  }
  return schemaProblem(schema, value);
}

/** Records a failed chance; after the last one it abandons the step and wakes it. */
async function refuseAnswer(
  api: ToolExecutionApi,
  problem: string,
  context: Parameters<ToolExecutionApi["commit"]>[1],
): Promise<{ abandoned: boolean }> {
  let abandoned = false;
  await api.commit(async (tx) => {
    const doc = await tx.doc(AnswerDoc, api.conversationId);
    if (!doc.open || doc.step === null) return;
    // A step stored by an earlier version has no call map yet.
    const refusedCalls = doc.refusedCalls ?? {};
    // The call ID makes a counted refusal idempotent across a crash between the count and the tool's result.
    if (refusedCalls[api.callId] !== true) {
      refusedCalls[api.callId] = true;
      doc.refusedCalls = refusedCalls;
      doc.failures++;
      doc.lastProblem = problem;
      if (doc.failures >= MAX_FAILURES) {
        doc.abandoned = true;
        // A cast because the document stores the numeric task ID; this host wrote the agent task ID there.
        await tx.signal(doc.agentTaskId as TaskId, AnswerAbandoned, doc.signalKey, {});
      }
    }
    abandoned = doc.abandoned;
  }, context);
  return { abandoned };
}

/** The finish tool: validates against the open step's schema and terminates the model run on a valid answer. */
export const FinishTool = defineTool({
  name: "finish",
  description: "Finish the current agent step with one JSON value matching the step's JSON Schema.",
  parameters: obj({ value: unknown() }),
  replay: "safe",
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
    const schema = doc.schema;
    if (schema === null) return answerResult("There is no open agent step to finish.", true);
    const checked = finishValue(schema, args.value);
    if ("problem" in checked) {
      const { abandoned } = await refuseAnswer(api, checked.problem, context);
      const text = `Your answer was not usable: ${checked.problem}.`;
      return abandoned
        ? { ...answerResult(text, true), control: { terminate: true } }
        : answerResult(`${text} Call finish again with a corrected value.`, true);
    }
    let written = false;
    await api.commit(async (tx) => {
      const current = await tx.doc(AnswerDoc, api.conversationId);
      if (current.open === false || current.step !== doc.step || current.abandoned) return;
      current.answer = checked.value;
      current.answeredAt = api.now();
      current.lastProblem = null;
      written = true;
    }, context);
    if (!written) return answerResult("The step changed while this finish was being stored; it is ignored.", true);
    return { ...answerResult("The answer was recorded."), control: { terminate: true } };
  },
});

/** The give_up tool: fails the step with its reason and keeps the three fields in the failure detail. */
export const GiveUpTool = defineTool({
  name: "give_up",
  description: "Stop the current agent step and report why it cannot be done.",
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
    await api.commit(async (tx) => {
      const current = await tx.doc(AnswerDoc, api.conversationId);
      if (current.open === false || current.step !== doc.step || current.abandoned) return;
      current.gaveUp = { reason, attempted, evidence };
      current.gaveUpAt = api.now();
      current.answer = null;
      current.answeredAt = null;
      written = true;
    }, context);
    if (!written) return answerResult("The step changed while this give_up was being stored; it is ignored.", true);
    return { ...answerResult(`Gave up: ${reason}`), control: { terminate: true } };
  },
});

/** The extension that offers finish and give_up to every agent step. */
export const AnswerExtension = defineExtension({ name: "wf.answers", tools: [FinishTool, GiveUpTool] });
