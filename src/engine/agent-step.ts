// One agent turn: resolve its definition, configure its session, submit one prompt, and read finish or give_up.
import type { Context } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import {
  AssistantEntry,
  configure,
  defineTask,
  SubmissionSettled,
  type ConversationId,
  type ConversationHandle,
  type ModelRef,
  type NextTaskState,
  type SettledSubmissionRecord,
  type TaskRuntime,
  type TaskId,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import type { RunningTask } from "@earendil-works/pi-durable";
import {
  AnswerAbandoned,
  AnswerDoc,
  AnswerExtension,
  FinishTool,
  GiveUpTool,
  MAX_FAILURES,
  type AnswerDocState,
} from "./answer.ts";
import { agentHost, type AgentDefinition, type AgentHost } from "./agents.ts";
import { boundValue, errorText } from "./bounds.ts";
import { appendEvents, opEndedEvent } from "./events.ts";
import { isEnvironmentReference, sameJson } from "./environments.ts";
import { schemaProblem } from "./schema.ts";
import { SessionDoc, type SessionDocState } from "./session-doc.ts";
import { HostLimits, releaseSlot, SLOT_RECHECK_MS, Slots, SlotFree } from "./slots.ts";

/** The default limit of one agent step. */
export const DEFAULT_AGENT_TIMEOUT_MS = 60 * 60 * 1_000;
export type AgentInput = {
  conversationId: ConversationId;
  prompt: string;
  schema: JsonValue;
  /** The execution this turn belongs to. */
  executionId: number;
  /** The run whose operation created this turn. */
  runId: number;
  key: string;
  session: string;
  /** The agent named by the step, or null for the built-in default. */
  agent: string | null;
  /** The environment named by the step, or null to keep the session's environment. */
  environment: JsonValue;
  timeoutMs: number;
};

export type AgentState =
  | { phase: "acquire"; n: number }
  | { phase: "ask" }
  | { phase: "verify"; deadline: number }
  | { phase: "read"; attempt: number; deadline: number };

/** The tool plan of one step: the exact extensions and tools its conversation is offered. */
type ToolPlan = {
  extensions: ReturnType<typeof extensionList>;
  tools: ToolRegistration[];
  names: string[];
};

function extensionList(hasEnvironment: boolean, host: AgentHost) {
  return hasEnvironment
    ? [AnswerExtension, host.hostTools, host.environmentTools]
    : [AnswerExtension, host.hostTools];
}

function environmentTools(definition: AgentDefinition, host: AgentHost): ToolRegistration[] {
  const available = new Map((host.environmentTools.tools ?? []).map((tool) => [tool.name, tool]));
  const tools: ToolRegistration[] = [];
  for (const name of definition.environmentTools) {
    const tool = available.get(name);
    if (tool !== undefined) tools.push(tool);
  }
  return tools;
}

function planOf(definition: AgentDefinition, hasEnvironment: boolean, host: AgentHost): ToolPlan {
  const tools = [
    ...definition.tools,
    FinishTool,
    GiveUpTool,
    ...(hasEnvironment ? environmentTools(definition, host) : []),
  ];
  return {
    extensions: extensionList(hasEnvironment, host),
    tools,
    names: tools.map((tool) => tool.name),
  };
}

function promptWithSchema(prompt: string, schema: JsonValue): string {
  return `${prompt}\n\nUse the finish tool with a JSON value matching this JSON Schema:\n${JSON.stringify(schema)}` +
    `\nIf the step cannot be completed, use give_up with a reason, what was attempted, and evidence.`;
}

function followUp(problem: string, schema: JsonValue): string {
  return `The previous turn did not produce a usable answer: ${problem}` +
    `\nCall finish again with a JSON value matching this JSON Schema:\n${JSON.stringify(schema)}` +
    `\nIf the step cannot be completed, use give_up with a reason, what was attempted, and evidence.`;
}

function environmentCwd(environment: JsonValue): string | undefined {
  if (typeof environment !== "object" || environment === null || Array.isArray(environment)) return undefined;
  const cwd = environment["cwd"];
  return typeof cwd === "string" ? cwd : undefined;
}

/** The agent and environment this step uses, or the reason it cannot. */
function resolveSession(
  session: Readonly<SessionDocState>,
  input: AgentInput,
): { agent: string; environment: JsonValue } | { problem: string } {
  const agent = input.agent ?? "default";
  if (session.agent !== null && agent !== session.agent) {
    return { problem: `Session "${input.session}" keeps agent "${session.agent}"; step "${input.key}" names "${agent}"` };
  }
  if (input.environment !== null && !sameJson(input.environment, session.environment)) {
    return {
      problem:
        session.environment === null
          ? `Session "${input.session}" was created without an environment; step "${input.key}" cannot attach one`
          : `Session "${input.session}" keeps its own environment; step "${input.key}" names another one`,
    };
  }
  return { agent, environment: input.environment ?? session.environment };
}

/** The host, definition, tools and environment a step will use, checked before its prompt is submitted. */
type Prepared = {
  host: AgentHost;
  definition: AgentDefinition;
  model: ModelRef;
  environment: JsonValue;
  plan: ToolPlan;
};

async function prepare(
  input: AgentInput,
  session: Readonly<SessionDocState>,
  hostId: string,
): Promise<Prepared | { problem: string }> {
  const host = agentHost(hostId);
  if (host === undefined) {
    return { problem: `The host that owns agent step "${input.key}" is not open` };
  }
  const resolved = resolveSession(session, input);
  if ("problem" in resolved) return resolved;
  const definition = host.definitions.get(resolved.agent);
  if (definition === undefined) {
    return { problem: `Agent "${resolved.agent}" is not defined in this host` };
  }
  const environment = resolved.environment;
  if (environment !== null) {
    if (!isEnvironmentReference(environment)) {
      return { problem: `The environment of session "${input.session}" is not a plain environment reference` };
    }
    const kind = host.environments.get(environment.kind);
    if (kind === undefined) {
      return { problem: `Environment kind "${environment.kind}" is not provided by this host` };
    }
    let problem: string | undefined;
    try {
      problem = await kind.check(environment);
    } catch (error) {
      problem = errorText(error);
    }
    if (problem !== undefined) {
      return { problem: `Environment of session "${input.session}" is refused: ${problem}` };
    }
  }
  return {
    host,
    definition,
    model: definition.model ?? host.defaultModel,
    environment,
    plan: planOf(definition, environment !== null, host),
  };
}

/** Closes the answer document if it still belongs to this step. */
function closeAnswer(tx: Tx, conversationId: ConversationId, step: string): Promise<void> {
  return (async () => {
    const doc = await tx.doc(AnswerDoc, conversationId);
    if (doc.step === step) doc.open = false;
  })();
}

async function terminalFailed(
  tx: Tx,
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  message: string,
  detail?: JsonValue,
): Promise<NextTaskState<AgentState, JsonValue>> {
  await closeAnswer(tx, task.input.conversationId, task.input.key);
  await releaseSlot(tx, task.id);
  await appendEvents(tx, runtime.conversationId, [
    opEndedEvent(runtime.now(), task.input.runId, task.input.key, "failed", message),
  ]);
  return {
    status: "terminal",
    outcome: { status: "failed", error: { message, ...(detail === undefined ? {} : { detail }) } },
  };
}

async function terminalCompleted(
  tx: Tx,
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  value: JsonValue,
): Promise<NextTaskState<AgentState, JsonValue>> {
  await closeAnswer(tx, task.input.conversationId, task.input.key);
  await releaseSlot(tx, task.id);
  await appendEvents(tx, runtime.conversationId, [
    opEndedEvent(runtime.now(), task.input.runId, task.input.key, "completed", null),
  ]);
  return { status: "terminal", outcome: { status: "completed", result: value } };
}

async function failStep(
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  context: Context,
  message: string,
  detail?: JsonValue,
): Promise<void> {
  await runtime.commit((tx) => terminalFailed(tx, task, runtime, message, detail), context);
}

async function finishStep(
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  context: Context,
  value: JsonValue,
): Promise<void> {
  await runtime.commit((tx) => terminalCompleted(tx, task, runtime, value), context);
}

/** A run that did not finish: an operational failure, or a normal run that simply did not call finish. */
type RunProblem = { kind: "failed"; message: string } | { kind: "no_finish"; message: string };

/** Reads the settled submission and the answer document's problem text. */
async function runProblem(
  tx: Tx,
  settled: SettledSubmissionRecord | undefined,
  doc: Readonly<AnswerDocState>,
): Promise<RunProblem> {
  if (settled === undefined) {
    return { kind: "failed", message: doc.lastProblem ?? "The agent did not answer: its submission was lost" };
  }
  if (settled.status !== "done") {
    const detail = settled.detail === undefined ? "" : ` (${JSON.stringify(settled.detail)})`;
    return { kind: "failed", message: `The agent did not answer: ${settled.reason}${detail}` };
  }
  if (settled.answer === undefined) {
    return { kind: "failed", message: doc.lastProblem ?? "The agent did not answer: its answer entry is missing" };
  }
  const entry = await tx.entry(AssistantEntry, settled.answer);
  const message = entry?.model?.[0];
  if (message === undefined || message.role !== "assistant") {
    return { kind: "failed", message: doc.lastProblem ?? "The agent did not answer: the answer entry has no assistant message" };
  }
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    return { kind: "failed", message: `The agent did not answer: ${message.errorMessage ?? message.stopReason}` };
  }
  return { kind: "no_finish", message: doc.lastProblem ?? "The agent did not call finish" };
}

export const AgentStep = defineTask<AgentInput, AgentState, JsonValue>({
  name: "wf.agent",
  version: 1,
  initial: () => ({ phase: "acquire", n: 0 }),
  phases: {
    acquire: (task, runtime, context) =>
      runtime.commit(async (tx) => {
        const n = task.state.checkpoint.n;
        const host = await tx.doc(HostLimits);
        const slots = await tx.doc(Slots);
        const holders: TaskId[] = [];
        for (const holder of slots.holders) {
          const record = await tx.task(holder);
          if (record !== undefined && record.state.status !== "terminal") holders.push(holder);
        }
        const queue: { id: TaskId; key: string }[] = [];
        for (const entry of slots.queue) {
          const record = await tx.task(entry.id);
          if (record !== undefined && record.state.status !== "terminal") queue.push(entry);
        }
        const limit = Number.isInteger(host.agents) && host.agents >= 1 ? host.agents : 1;
        if (holders.includes(task.id)) {
          slots.holders = holders;
          slots.queue = queue.filter((entry) => entry.id !== task.id);
          return { status: "running", checkpoint: { phase: "ask" } };
        }
        const first = queue[0];
        if (holders.length < limit && (first === undefined || first.id === task.id)) {
          const remaining = queue.filter((entry) => entry.id !== task.id);
          // A second free slot should also wake its next turn instead of waiting for its deadline.
          const next = remaining[0];
          if (next !== undefined && holders.length + 1 < limit) {
            await tx.signal(next.id, SlotFree, next.key, {});
          }
          slots.holders = [...holders, task.id];
          slots.queue = remaining;
          return { status: "running", checkpoint: { phase: "ask" } };
        }
        // A slot is free but its next turn is asleep: wake it and stay behind it in the durable queue.
        if (holders.length < limit && first !== undefined) {
          await tx.signal(first.id, SlotFree, first.key, {});
        }
        // A signal key serves one wait, so every recheck sleeps on a new key. A recheck keeps its place.
        const entry = { id: task.id, key: `slot-${n}` };
        const position = queue.findIndex((candidate) => candidate.id === task.id);
        slots.queue =
          position === -1
            ? [...queue, entry]
            : queue.map((candidate) => (candidate.id === task.id ? entry : candidate));
        return {
          status: "sleeping",
          checkpoint: { phase: "acquire", n: n + 1 },
          signals: [SlotFree.key(entry.key)],
          until: runtime.now() + SLOT_RECHECK_MS,
        };
      }, context),
    ask: async (task, runtime, context) => {
      const conversation = await conversationOf(task, runtime, context);
      const session = await runtime.snapshot(SessionDoc, task.input.conversationId, context);
      if (session === undefined) {
        await failStep(task, runtime, context, `Session "${task.input.session}" has no session document`);
        return;
      }
      const limits = await runtime.snapshot(HostLimits, context);
      if (limits === undefined || limits.hostId === "") {
        await failStep(task, runtime, context, "The host limits document has no host id");
        return;
      }
      const prepared = await prepare(task.input, session, limits.hostId);
      if ("problem" in prepared) {
        await failStep(task, runtime, context, prepared.problem);
        return;
      }
      // A previous run in this session may still be finishing its tools; wait so no old finish can see the new answer.
      await conversation.waitForIdle(context);
      const now = runtime.now();
      const deadline = now + task.input.timeoutMs;
      await runtime.commit(async (tx) => {
        const current = await tx.doc(SessionDoc, task.input.conversationId);
        current.agent = prepared.definition.name;
        current.model = { ...prepared.model };
        current.thinking = prepared.definition.thinking;
        current.tools = [...prepared.plan.names];
        current.environment = copyJson(prepared.environment);
        current.hostId = limits.hostId;
        await configure(tx, task.input.conversationId, {
          model: prepared.model,
          thinkingLevel: prepared.definition.thinking,
          extensions: prepared.plan.extensions,
          tools: prepared.plan.tools,
          instructions: prepared.definition.instructions,
          maxTurns: prepared.definition.maxTurns,
          cwd: environmentCwd(prepared.environment) ?? null,
        });
        const answer = await tx.doc(AnswerDoc, task.input.conversationId);
        answer.open = true;
        answer.step = task.input.key;
        answer.agentTaskId = task.id;
        answer.signalKey = `abandoned-${task.id}`;
        answer.schema = task.input.schema;
        answer.failures = 0;
        answer.refusedCalls = {};
        answer.lastProblem = null;
        answer.answer = null;
        answer.answeredAt = null;
        answer.gaveUp = null;
        answer.gaveUpAt = null;
        answer.abandoned = false;
        await conversation.submit(tx, {
          type: "input",
          content: promptWithSchema(task.input.prompt, task.input.schema),
          requestId: `agent-${task.id}-1`,
          notify: { taskId: task.id, key: "answer-1" },
        });
        return { status: "running", checkpoint: { phase: "verify", deadline } };
      }, context);
    },
    verify: async (task, runtime, context) => {
      const checkpoint = task.state.checkpoint;
      const conversation = await conversationOf(task, runtime, context);
      const answer = await runtime.snapshot(AnswerDoc, task.input.conversationId, context);
      if (answer === undefined) {
        await conversation.abort(context);
        await failStep(task, runtime, context, "The session has no answer document");
        return;
      }
      const sleep = async (signalKey: string): Promise<void> => {
        await runtime.commit(() => ({
          status: "sleeping",
          checkpoint: { phase: "read", attempt: 1, deadline: checkpoint.deadline },
          signals: [SubmissionSettled.key("answer-1"), AnswerAbandoned.key(signalKey)],
          until: checkpoint.deadline,
        }), context);
      };
      // An accepted answer stands even if this process now resolves another definition.
      if (answer.answeredAt !== null && answer.answeredAt <= checkpoint.deadline) {
        await sleep(answer.signalKey);
        return;
      }
      const session = await runtime.snapshot(SessionDoc, task.input.conversationId, context);
      if (session === undefined) {
        await conversation.abort(context);
        await failStep(task, runtime, context, "The session document disappeared while configuring the step");
        return;
      }
      const limits = await runtime.snapshot(HostLimits, context);
      if (limits === undefined || limits.hostId === "") {
        await conversation.abort(context);
        await failStep(task, runtime, context, "The host limits document has no host id");
        return;
      }
      // The same process start must resolve exactly what ask stored. A later start may have changed the definition.
      if (limits.hostId === session.hostId) {
        const host = agentHost(limits.hostId);
        if (host === undefined) {
          await conversation.abort(context);
          await failStep(task, runtime, context, `The host that owns agent step "${task.input.key}" is not open`);
          return;
        }
        let offered: string[];
        try {
          offered = (await host.agentOf(task.input.conversationId, context)).tools.map((tool) => tool.name);
        } catch (error) {
          await conversation.abort(context);
          await failStep(task, runtime, context, `The configured agent could not be resolved: ${errorText(error)}`);
          return;
        }
        if (!sameNames(offered, session.tools)) {
          await conversation.abort(context);
          await failStep(
            task,
            runtime,
            context,
            `The session was offered [${offered.join(", ")}]; step "${task.input.key}" needs exactly [${session.tools.join(", ")}]`,
          );
          return;
        }
      }
      await sleep(answer.signalKey);
    },
    read: async (task, runtime, context) => {
      const checkpoint = task.state.checkpoint;
      const key = `answer-${checkpoint.attempt}`;
      const conversation = await conversationOf(task, runtime, context);
      const signalState = await runtime.readSignal(SubmissionSettled, key, context);
      const settled = signalState !== undefined && "value" in signalState ? signalState.value : undefined;
      const before = await runtime.snapshot(AnswerDoc, task.input.conversationId, context);
      if (before === undefined) {
        await failStep(task, runtime, context, "The session has no answer document");
        return;
      }
      const expired = signalState !== undefined && "expired" in signalState;
      if (expired || before.abandoned) await conversation.abort(context);
      if (settled === undefined && !expired && !before.abandoned) {
        // A wake without a submission or a deadline keeps waiting on the same submission; no prompt is sent again.
        await runtime.commit(() => ({
          status: "sleeping",
          checkpoint,
          signals: [SubmissionSettled.key(key), AnswerAbandoned.key(before.signalKey)],
          until: checkpoint.deadline,
        }), context);
        return;
      }

      await runtime.commit(async (tx) => {
        const doc = await tx.doc(AnswerDoc, task.input.conversationId);
        const now = runtime.now();
        if (doc.answeredAt !== null && doc.answeredAt <= checkpoint.deadline) {
          return terminalCompleted(tx, task, runtime, copyJson(doc.answer));
        }
        if (doc.gaveUpAt !== null && doc.gaveUpAt <= checkpoint.deadline && doc.gaveUp !== null) {
          const gaveUp = doc.gaveUp;
          return terminalFailed(tx, task, runtime, gaveUp.reason, {
            reason: gaveUp.reason,
            attempted: gaveUp.attempted,
            evidence: gaveUp.evidence,
          });
        }
        if (doc.abandoned) {
          return terminalFailed(tx, task, runtime, doc.lastProblem ?? "The agent gave no usable answer");
        }
        if (expired || now >= checkpoint.deadline) {
          return terminalFailed(
            tx,
            task,
            runtime,
            `Agent step "${task.input.key}" did not finish before its time limit of ${task.input.timeoutMs} ms`,
          );
        }
        const problem = await runProblem(tx, settled, doc);
        if (problem.kind === "failed") return terminalFailed(tx, task, runtime, problem.message);
        doc.failures++;
        doc.lastProblem = problem.message;
        if (doc.failures >= MAX_FAILURES) return terminalFailed(tx, task, runtime, problem.message);
        const next = checkpoint.attempt + 1;
        const nextKey = `answer-${next}`;
        await conversation.submit(tx, {
          type: "input",
          content: followUp(problem.message, task.input.schema),
          requestId: `agent-${task.id}-${next}`,
          notify: { taskId: task.id, key: nextKey },
        });
        return {
          status: "sleeping",
          checkpoint: { phase: "read", attempt: next, deadline: checkpoint.deadline },
          signals: [SubmissionSettled.key(nextKey), AnswerAbandoned.key(doc.signalKey)],
          until: checkpoint.deadline,
        };
      }, context);
    },
  },
  abort: async (task, runtime, context) => {
    // The session conversation, not this step, owns the model turn: stop it and wait until it is idle first.
    const conversation = await runtime.conversation(task.input.conversationId, context);
    if (conversation !== undefined) await conversation.abort(context);
    await runtime.commit(async (tx) => {
      await closeAnswer(tx, task.input.conversationId, task.input.key);
      await releaseSlot(tx, task.id);
      await appendEvents(tx, runtime.conversationId, [
        opEndedEvent(runtime.now(), task.input.runId, task.input.key, "aborted", null),
      ]);
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context);
  },
});

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index]);
}

async function conversationOf(
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  context: Context,
): Promise<ConversationHandle> {
  const conversation = await runtime.conversation(task.input.conversationId, context);
  if (conversation === undefined) throw new Error(`The agent's conversation ${task.input.conversationId} is gone`);
  return conversation;
}
