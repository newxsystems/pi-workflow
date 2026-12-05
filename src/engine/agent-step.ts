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
  GiveUpTool,
  MAX_FAILURES,
  type AnswerDocState,
} from "./answer.ts";
import { agentHost, type AgentDefinition, type AgentHost } from "./agents.ts";
import { errorText } from "./bounds.ts";
import { appendEvents, opEndedEvent } from "./events.ts";
import { isEnvironmentReference, sameJson, type EnvironmentScope } from "./environments.ts";
import type { DeclaredFinish } from "./finish-tools.ts";
import { forgetOpenStep, rememberOpenStep } from "./open-steps.ts";
import { REMINDER_TOOLS, ReminderExtension } from "./reminder-tools.ts";
import { isReminderKey } from "./reminders.ts";
import { SessionDoc, type SessionDocState } from "./session-doc.ts";
import { enqueue, HostLimits, releaseSlot, SLOT_RECHECK_MS, type SlotEntry, Slots, SlotFree } from "./slots.ts";
import {
  narrowMcpTools,
  narrowTools,
  type AgentToolFilter,
  type McpToolEntry,
} from "./tool-filter.ts";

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
  /** The step's own narrowing of its agent's tools, stored with the request. */
  filter?: AgentToolFilter;
  timeoutMs: number;
};

export type AgentState =
  | { phase: "acquire"; n: number }
  | { phase: "ask" }
  | { phase: "verify"; deadline: number }
  | { phase: "read"; attempt: number; deadline: number };

/** The tool plan of one step: the exact extensions and tools its conversation is offered, and its ignored entries. */
type ToolPlan = {
  extensions: ReturnType<typeof extensionList>;
  tools: ToolRegistration[];
  names: string[];
  unmatched: string[];
};

function extensionList(hasEnvironment: boolean, host: AgentHost, finish: DeclaredFinish) {
  const list = hasEnvironment
    ? [finish.extension, AnswerExtension, host.hostTools, host.environmentTools]
    : [finish.extension, AnswerExtension, host.hostTools];
  return host.codemode === undefined ? list : [...list, host.codemode.extension];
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

/** The MCP servers a narrowed selection keeps; a server with no kept tool is not required. */
function mcpServers(entries: readonly McpToolEntry[]): Record<string, readonly string[]> {
  const servers: Record<string, readonly string[]> = {};
  for (const entry of entries) servers[entry.server] = [...(servers[entry.server] ?? []), entry.tool];
  return servers;
}

/** Whether the model is offered the tool: not deferred, and callable by the model and not only by scripts. */
function offered(tool: ToolRegistration): boolean {
  return tool.deferred !== true && (tool.callers === undefined || tool.callers.includes("model"));
}

function planOf(
  definition: AgentDefinition,
  hasEnvironment: boolean,
  host: AgentHost,
  finish: DeclaredFinish,
  filter: AgentToolFilter | undefined,
): ToolPlan {
  const entries = host.mcp?.entriesFor(definition) ?? [];
  // Only the agent's own host tools, reminder tools and environment tools can be narrowed; finish and give_up stay.
  const narrowable = [
    ...definition.tools,
    ...(definition.reminders ? REMINDER_TOOLS : []),
    ...(hasEnvironment ? environmentTools(definition, host) : []),
  ];
  const narrowed =
    filter?.tools === undefined ? { tools: narrowable, unmatched: [] } : narrowTools(narrowable, filter.tools);
  const narrowedMcp =
    filter?.mcp === undefined ? { entries, unmatched: [] } : narrowMcpTools(entries, filter.mcp);
  const tools = [
    ...narrowed.tools,
    finish.tool,
    GiveUpTool,
    ...(host.codemode?.tools ?? []),
    ...narrowedMcp.entries.map((entry) => entry.registration),
  ];
  return {
    extensions: [
      ...extensionList(hasEnvironment, host, finish),
      ...(definition.reminders ? [ReminderExtension] : []),
      ...(narrowedMcp.entries.length > 0 && host.mcp !== undefined ? [host.mcp.extension] : []),
    ],
    tools,
    // Only what the model is offered is recorded. A deferred MCP tool and code mode's internal `pi.codemode.models.*`
    // tools (`callers: ["tools"]`) are enabled for scripts to call, but never offered.
    names: tools.filter(offered).map((tool) => tool.name),
    unmatched: [...narrowed.unmatched, ...narrowedMcp.unmatched],
  };
}

function followUp(problem: string): string {
  return `The previous turn did not produce a usable answer: ${problem}` +
    `\nCall finish with the answer, or give_up if the step cannot be done.`;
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
};

async function prepare(
  input: AgentInput,
  session: Readonly<SessionDocState>,
  hostId: string,
  scope: EnvironmentScope,
): Promise<Prepared | { problem: string }> {
  const filter = input.filter;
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
      problem = await kind.check(environment, scope);
    } catch (error) {
      problem = errorText(error);
    }
    if (problem !== undefined) {
      return { problem: `Environment of session "${input.session}" is refused: ${problem}` };
    }
  }
  // Only the servers this step still offers are checked: a filtered-out server is not required (rule 9/I18).
  const mcpDefinition =
    filter?.mcp === undefined || host.mcp === undefined
      ? definition
      : { mcp: mcpServers(narrowMcpTools(host.mcp.entriesFor(definition), filter.mcp).entries) };
  const mcpProblem = host.mcp?.checkEnvironment(mcpDefinition, environment);
  if (mcpProblem !== undefined) {
    return { problem: `MCP of session "${input.session}" is refused: ${mcpProblem}` };
  }
  return {
    host,
    definition,
    model: definition.model ?? host.defaultModel,
    environment,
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
  await forgetOpenStep(tx, task.id);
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
  await forgetOpenStep(tx, task.id);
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
  // Resolve the host before the terminal commit; the task's runtime may refuse reads after it.
  const host = await finishHost(runtime, context);
  await runtime.commit((tx) => terminalFailed(tx, task, runtime, message, detail), context);
  host?.finishes.release(task.id);
}

/** The host that owns this step, read from the host limits document while the step is still live. */
async function finishHost(
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  context: Context,
): Promise<AgentHost | undefined> {
  const limits = await runtime.snapshot(HostLimits, context);
  return limits === undefined ? undefined : agentHost(limits.hostId);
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
        const queue: SlotEntry[] = [];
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
        // A signal key serves one wait, so every recheck sleeps on a new key. A recheck keeps its place; a reminder turn
        // joins ahead of ordinary steps, so a due reminder does not wait behind the whole backlog.
        const entry: SlotEntry = isReminderKey(task.input.key)
          ? { id: task.id, key: `slot-${n}`, reminder: true }
          : { id: task.id, key: `slot-${n}` };
        const position = queue.findIndex((candidate) => candidate.id === task.id);
        slots.queue =
          position === -1
            ? enqueue(queue, entry)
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
      const prepared = await prepare(task.input, session, limits.hostId, {
        databaseId: limits.databaseId ?? "",
        executionId: session.executionId,
        conversationId: task.input.conversationId,
      });
      if ("problem" in prepared) {
        await failStep(task, runtime, context, prepared.problem);
        return;
      }
      // A previous run in this session may still be finishing its tools; wait so no old finish can see the new answer.
      await conversation.waitForIdle(context);
      const now = runtime.now();
      const deadline = now + task.input.timeoutMs;
      // The extension is registered before the commit that selects it, so the model is never offered a name that is skipped.
      const finish = prepared.host.finishes.adopt(task.id, task.input.schema);
      const plan = planOf(prepared.definition, prepared.environment !== null, prepared.host, finish, task.input.filter);
      await runtime.commit(async (tx) => {
        const current = await tx.doc(SessionDoc, task.input.conversationId);
        current.agent = prepared.definition.name;
        current.model = { ...prepared.model };
        current.thinking = prepared.definition.thinking;
        current.tools = [...plan.names];
        current.environment = copyJson(prepared.environment);
        current.hostId = limits.hostId;
        current.step = task.input.key;
        await configure(tx, task.input.conversationId, {
          model: prepared.model,
          thinkingLevel: prepared.definition.thinking,
          extensions: plan.extensions,
          tools: plan.tools,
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
        // The open step and its tool selection are one commit; a restart can declare finish from either.
        await rememberOpenStep(tx, task.id, task.input.schema);
        await conversation.submit(tx, {
          type: "input",
          content: task.input.prompt,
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

      const host = await finishHost(runtime, context);
      let ended = false;
      await runtime.commit(async (tx) => {
        const doc = await tx.doc(AnswerDoc, task.input.conversationId);
        const now = runtime.now();
        if (doc.answeredAt !== null && doc.answeredAt <= checkpoint.deadline) {
          ended = true;
          return terminalCompleted(tx, task, runtime, copyJson(doc.answer));
        }
        if (doc.gaveUpAt !== null && doc.gaveUpAt <= checkpoint.deadline && doc.gaveUp !== null) {
          const gaveUp = doc.gaveUp;
          ended = true;
          return terminalFailed(tx, task, runtime, gaveUp.reason, {
            reason: gaveUp.reason,
            attempted: gaveUp.attempted,
            evidence: gaveUp.evidence,
          });
        }
        if (doc.abandoned) {
          ended = true;
          return terminalFailed(tx, task, runtime, doc.lastProblem ?? "The agent gave no usable answer");
        }
        if (expired || now >= checkpoint.deadline) {
          ended = true;
          return terminalFailed(
            tx,
            task,
            runtime,
            `Agent step "${task.input.key}" did not finish before its time limit of ${task.input.timeoutMs} ms`,
          );
        }
        const problem = await runProblem(tx, settled, doc);
        if (problem.kind === "failed") {
          ended = true;
          return terminalFailed(tx, task, runtime, problem.message);
        }
        doc.failures++;
        doc.lastProblem = problem.message;
        if (doc.failures >= MAX_FAILURES) {
          ended = true;
          return terminalFailed(tx, task, runtime, problem.message);
        }
        const next = checkpoint.attempt + 1;
        const nextKey = `answer-${next}`;
        await conversation.submit(tx, {
          type: "input",
          content: followUp(problem.message),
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
      if (ended) host?.finishes.release(task.id);
    },
  },
  abort: async (task, runtime, context) => {
    // The session conversation, not this step, owns the model turn: stop it and wait until it is idle first.
    const conversation = await runtime.conversation(task.input.conversationId, context);
    if (conversation !== undefined) await conversation.abort(context);
    const host = await finishHost(runtime, context);
    await runtime.commit(async (tx) => {
      await closeAnswer(tx, task.input.conversationId, task.input.key);
      await forgetOpenStep(tx, task.id);
      await releaseSlot(tx, task.id);
      await appendEvents(tx, runtime.conversationId, [
        opEndedEvent(runtime.now(), task.input.runId, task.input.key, "aborted", null),
      ]);
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context);
    host?.finishes.release(task.id);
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
