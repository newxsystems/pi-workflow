// One agent turn: resolve its definition, configure its session, submit one prompt, and read finish or give_up.
import type { Context } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  configure,
  defineTask,
  LiveDoc,
  SubmissionSettled,
  type ConversationId,
  type ConversationHandle,
  type ModelRef,
  type NextTaskState,
  type SettledSubmissionRecord,
  type SignalKey,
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
import { clockStop, startClock, TimeUp, timeLeft, timeUpKey, type ClockRef, type StoppedClock } from "./agent-clock.ts";
import { agentHost, type AgentDefinition, type AgentHost } from "./agents.ts";
import { errorText } from "./bounds.ts";
import { appendEvents, opEndedEvent } from "./events.ts";
import { isEnvironmentReference, sameJson, type EnvironmentScope } from "./environments.ts";
import type { DeclaredFinish } from "./finish-tools.ts";
import { forgetOpenStep, rememberOpenStep } from "./open-steps.ts";
import { isStill, PauseGateExtension, releaseCalls } from "./pause-gate.ts";
import { executionPause, pauseKey, PauseRequested, untilResumed, type PauseState } from "./pause.ts";
import { ASK_TOOL, hasOpenQuestions, questionsKey, stepQuestions } from "./questions.ts";
import { REMINDER_TOOLS, ReminderExtension } from "./reminder-tools.ts";
import { isReminderKey } from "./reminders.ts";
import { SessionDoc, type SessionDocState } from "./session-doc.ts";
import { modelOf, valueOf } from "./settings.ts";
import { deliverAll, type Delivery } from "./signals.ts";
import {
  enqueue,
  HostLimits,
  releaseSlot,
  SLOT_RECHECK_MS,
  type SlotEntry,
  Slots,
  SlotFree,
  type SlotState,
} from "./slots.ts";
import {
  stepSubagents,
  SUBAGENT_TOOL,
  subagentAsks,
  subagentEnded,
  SubagentsChanged,
  subagentsDo,
  subagentsKey,
  type SubagentOf,
} from "./subagents.ts";
import { takeBackUnread, withEarly } from "./unread.ts";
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
  /** The field of the answer that lists files to send. */
  files?: string;
  /** The field of the answer that names a mini app. */
  miniApp?: string;
  timeoutMs: number;
  /** Set for a subagent: the step whose tool call created this one. */
  parent?: SubagentOf;
  /** Why the step cannot work at all, found when it was created; it fails with this. */
  problem?: string;
};

/** How often a pausing step looks whether its session came to rest. */
const PAUSING_RECHECK_MS = 1_000;

/**
 * A step that submitted a prompt: the next slot key it may use, the prompt it waits on, and its clock, which stands still
 * while the step waits for subagents.
 */
type Working = { n: number; attempt: number; clock: ClockRef | StoppedClock };

/** What a paused step continues with once it has a slot again. */
type Suspended = { attempt: number; leftMs: number; clocks: number };

/**
 * `n` numbers the slot keys: a key wakes one sleep only, so a step that queues again after a pause counts on.
 * `pausing` waits until the session is at rest, for a pause or an open question; then the step gives its slot back and
 * sleeps in `acquire`.
 */
export type AgentState =
  | { phase: "acquire"; n: number; back?: Suspended }
  | { phase: "ask"; n: number }
  | ({ phase: "verify" } & Working)
  | ({ phase: "read" } & Working)
  /** `pauses` is the number of pauses whose held calls were let go beside an open question; absent while a pause runs. */
  | ({ phase: "pausing"; pauses?: number } & Working);

/** The states version 1 stored; its steps slept with a fixed deadline and had no clock. */
type StateBeforeClocks =
  | { phase: "acquire"; n: number }
  | { phase: "ask" }
  | { phase: "verify"; deadline: number }
  | { phase: "read"; attempt: number; deadline: number };

/** Far above every slot key a version 1 step can have used. */
const UNUSED_SLOT_KEYS = 1_000_000_000;

function fromVersion1(state: StateBeforeClocks): AgentState {
  if (state.phase === "acquire") return state;
  if (state.phase === "ask") return { phase: "ask", n: UNUSED_SLOT_KEYS };
  const clock: ClockRef = { id: null, k: 0, dueAt: state.deadline, downMs: 0 };
  return { phase: state.phase, n: UNUSED_SLOT_KEYS, attempt: state.phase === "read" ? state.attempt : 1, clock };
}

/** The tool plan of one step: the exact extensions and tools its conversation is offered, and its ignored entries. */
type ToolPlan = {
  extensions: ReturnType<typeof extensionList>;
  tools: ToolRegistration[];
  names: string[];
  unmatched: string[];
};

function extensionList(hasEnvironment: boolean, host: AgentHost, finish: DeclaredFinish) {
  const list = hasEnvironment
    ? [finish.extension, AnswerExtension, PauseGateExtension, host.hostTools, host.environmentTools]
    : [finish.extension, AnswerExtension, PauseGateExtension, host.hostTools];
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
  input: AgentInput,
): ToolPlan {
  const { filter } = input;
  // A subagent lives no longer than its parent's step: it gets no reminders, and no subagents of its own (D15).
  const reminders = definition.reminders && input.parent === undefined;
  const subagents = input.parent === undefined ? host.subagents.get(definition.name) : undefined;
  const entries = host.mcp?.entriesFor(definition) ?? [];
  // The agent's own host, reminder, subagent and environment tools can be narrowed; finish and give_up stay.
  const narrowable = [
    ...definition.tools,
    ...(reminders ? REMINDER_TOOLS : []),
    ...(subagents?.tools ?? []),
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
      ...(reminders ? [ReminderExtension] : []),
      ...(subagents === undefined ? [] : [subagents]),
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
  thinking: ModelThinkingLevel;
  maxTurns: number;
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
    // A setting is read here, once per step: a change counts from the next step on.
    model: modelOf(definition.model ?? host.defaultModel),
    thinking: valueOf(definition.thinking),
    maxTurns: valueOf(definition.maxTurns),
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

/** The clock of a step that has one. */
function clockOf(state: AgentState): ClockRef | StoppedClock | undefined {
  return "clock" in state ? state.clock : undefined;
}

/** Where a step gets its slot: from the host's slots, or, as a subagent, from the places of its parent's step (D15). */
async function slotsOf(tx: Tx, input: AgentInput): Promise<{ slots: SlotState; limit: number }> {
  if (input.parent !== undefined) return { slots: await stepSubagents(tx, input.parent.step), limit: input.parent.atOnce };
  const { agents } = await tx.doc(HostLimits);
  return { slots: await tx.doc(Slots), limit: Number.isInteger(agents) && agents >= 1 ? agents : 1 };
}

/** The conversation with the events of the execution: a subagent's step lives in its parent's session instead. */
function recordsOf(
  input: AgentInput,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
): ConversationId {
  return input.parent?.records ?? runtime.conversationId;
}

/** What every end of a step does: its answer closes, its clock stops, its slot goes to the next turn, its parent hears. */
async function stopStep(
  tx: Tx,
  task: Pick<RunningTask<AgentInput, AgentState, JsonValue>, "id" | "input" | "state">,
): Promise<void> {
  const { parent } = task.input;
  const session = await tx.doc(SessionDoc, task.input.conversationId);
  if (session.promptAhead === true) session.promptAhead = false;
  const takeBack = await takeBackUnread(tx, task.input.conversationId);
  await closeAnswer(tx, task.input.conversationId, task.input.key);
  await forgetOpenStep(tx, task.id);
  const stopped = await clockStop(tx, clockOf(task.state.checkpoint));
  const { slots } = await slotsOf(tx, task.input);
  const next = await releaseSlot(tx, slots, task.id);
  const heard = parent === undefined ? [] : subagentEnded(await stepSubagents(tx, parent.step), task.id, parent.step);
  await deliverAll(tx, [...stopped, ...next, ...heard]);
  takeBack();
}

/**
 * Parks a working step until its answer, its time limit, a pause or a question to a person. A pause that is already set or
 * a question that is open sends it to pausing; without one, calls that were held are let go here, because this commit knows
 * the step has its slot. The clock is stopped here while subagents work for the step, and goes on after the last one.
 */
async function awaitAnswer(
  tx: Tx,
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  working: Working,
): Promise<NextTaskState<AgentState, JsonValue>> {
  const { n, attempt } = working;
  const pause = await executionPause(tx, task.input.executionId);
  const { tools, suspended } = await tx.doc(SessionDoc, task.input.conversationId);
  const people = await peopleOf(tx, task.id, tools);
  const { downMs } = await tx.doc(HostLimits);
  const now = runtime.now();
  const leftMs = timeLeft(working.clock, downMs ?? 0, now);
  const runs = !("leftMs" in working.clock) && working.clock.id !== null;
  if (pause.paused) {
    return { status: "running", checkpoint: { phase: "pausing", n, attempt, clock: working.clock } };
  }
  if (people.wait) {
    const held = pause.n > 0 ? await releaseCalls(tx, task.input.conversationId) : [];
    await deliverAll(tx, held);
    // Another tool may still work beside the question; that is the step's own time.
    const clock = runs ? working.clock : await startClock(tx, task.id, runtime.conversationId, working.clock.k + 1, leftMs, now);
    const checkpoint = { phase: "pausing", n, attempt, clock, pauses: pause.n } as const;
    // A call that was let go looks at rest until it has started, so the step gives it a moment before it looks.
    return held.length === 0
      ? { status: "running", checkpoint }
      : { status: "sleeping", checkpoint, until: now + PAUSING_RECHECK_MS };
  }
  const answer = await tx.doc(AnswerDoc, task.input.conversationId);
  const subagents = tools.includes(SUBAGENT_TOOL) ? await stepSubagents(tx, task.id) : undefined;
  const waits = subagents !== undefined && subagentsDo(subagents) === "work";
  const mayHold = pause.n > 0 || suspended === true;
  const released = mayHold ? await releaseCalls(tx, task.input.conversationId) : [];
  await deliverAll(tx, [...released, ...waits ? await clockStop(tx, working.clock) : []]);
  let clock = working.clock;
  if (waits) clock = { k: clock.k, leftMs };
  else if (!runs) clock = await startClock(tx, task.id, runtime.conversationId, clock.k + 1, leftMs, now);
  return {
    status: "sleeping",
    checkpoint: { phase: "read", n, attempt, clock },
    // No `until`: it would close the answer's key when it passes (see agent-clock.ts).
    signals: [
      SubmissionSettled.key(`answer-${attempt}`),
      AnswerAbandoned.key(answer.signalKey),
      TimeUp.key(timeUpKey(clock)),
      PauseRequested.key(pauseKey(pause.n + 1)),
      ...people.signals,
    ],
  };
}

/**
 * Whether a step waits only for people: a question of its own or of a subagent is open, and no subagent works. The signals
 * tell it when that changes.
 */
async function peopleOf(
  tx: Tx,
  step: TaskId,
  tools: readonly string[],
): Promise<{ wait: boolean; signals: SignalKey<object>[] }> {
  const questions = tools.includes(ASK_TOOL) ? await stepQuestions(tx, step) : undefined;
  const subagents = tools.includes(SUBAGENT_TOOL) ? await stepSubagents(tx, step) : undefined;
  const others = subagents === undefined ? "nothing" : subagentsDo(subagents);
  return {
    wait: others === "ask" || (others === "nothing" && questions !== undefined && hasOpenQuestions(questions)),
    signals: [
      ...(questions === undefined ? [] : [questionsKey(questions)]),
      ...(subagents === undefined ? [] : [SubagentsChanged.key(subagentsKey(subagents.changes + 1))]),
    ],
  };
}

/** Tells the parent of a subagent that it waits for a person, or no longer does; nothing when the parent knows. */
async function tellParent(tx: Tx, task: { id: TaskId; input: AgentInput }, asking: boolean): Promise<Delivery[]> {
  const { parent } = task.input;
  return parent === undefined ? [] : subagentAsks(await stepSubagents(tx, parent.step), task.id, parent.step, asking);
}

/**
 * Parks a step that has no slot and wants none now: it waits for people, or its execution is paused. Undefined when it
 * wants one.
 */
async function untilWanted(
  tx: Tx,
  task: { id: TaskId; input: AgentInput },
  pause: PauseState,
  checkpoint: Extract<AgentState, { phase: "acquire" }>,
): Promise<NextTaskState<AgentState, JsonValue> | undefined> {
  // Only a step that has worked can wait for people.
  if (checkpoint.back !== undefined) {
    const { tools } = await tx.doc(SessionDoc, task.input.conversationId);
    const people = await peopleOf(tx, task.id, tools);
    if (people.wait) return { status: "sleeping", checkpoint, signals: people.signals };
  }
  return pause.paused ? untilResumed(pause, task.id, checkpoint) : undefined;
}

/** Parks a step at rest without a slot and with its clock stopped; a resume or an answer sends it back to the queue. */
async function suspend(
  tx: Tx,
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  pause: PauseState,
  working: Working,
): Promise<NextTaskState<AgentState, JsonValue>> {
  const limits = await tx.doc(HostLimits);
  const session = await tx.doc(SessionDoc, task.input.conversationId);
  session.held = true;
  session.suspended = true;
  const asking = (await peopleOf(tx, task.id, session.tools)).wait;
  const stopped = await clockStop(tx, working.clock);
  const { slots } = await slotsOf(tx, task.input);
  const next = await releaseSlot(tx, slots, task.id);
  await deliverAll(tx, [...stopped, ...next, ...asking ? await tellParent(tx, task, true) : []]);
  const back: Suspended = {
    attempt: working.attempt,
    leftMs: timeLeft(working.clock, limits.downMs ?? 0, runtime.now()),
    clocks: working.clock.k + 1,
  };
  const checkpoint = { phase: "acquire", n: working.n, back } as const;
  return await untilWanted(tx, task, pause, checkpoint) ?? { status: "running", checkpoint };
}

async function terminalFailed(
  tx: Tx,
  task: RunningTask<AgentInput, AgentState, JsonValue>,
  runtime: TaskRuntime<AgentInput, AgentState, JsonValue, object>,
  message: string,
  detail?: JsonValue,
): Promise<NextTaskState<AgentState, JsonValue>> {
  await stopStep(tx, task);
  await appendEvents(tx, recordsOf(task.input, runtime), [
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
  await stopStep(tx, task);
  await appendEvents(tx, recordsOf(task.input, runtime), [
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
  // Version 2 added the clock, the pause and the slot key count (MP1).
  version: 2,
  initial: () => ({ phase: "acquire", n: 0 }),
  migrate: (input, checkpoint) => ({
    input: input as AgentInput, // the input did not change
    checkpoint: fromVersion1(checkpoint as StateBeforeClocks), // only version 1 is older
  }),
  phases: {
    acquire: (task, runtime, context) =>
      runtime.commit(async (tx) => {
        const { n, back } = task.state.checkpoint;
        const pause = await executionPause(tx, task.input.executionId);
        const { slots, limit: places } = await slotsOf(tx, task.input);
        // A subagent lives in its parent's session. While the parent has no slot, there is no place for it either.
        const parentHeld = task.input.parent !== undefined && (await tx.doc(SessionDoc, runtime.conversationId)).held === true;
        const limit = parentHeld ? 0 : places;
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
        const parked = await untilWanted(tx, task, pause, { phase: "acquire", n, ...(back === undefined ? {} : { back }) });
        if (parked !== undefined) {
          // Such a step neither holds a slot nor keeps others waiting behind it.
          const others = queue.filter((entry) => entry.id !== task.id);
          slots.holders = holders.filter((holder) => holder !== task.id);
          slots.queue = others;
          const next = others[0];
          if (next !== undefined && slots.holders.length < limit) {
            await deliverAll(tx, [{ id: next.id, token: SlotFree, key: next.key }]);
          }
          return parked;
        }
        // Its own commit: the parent hears that this subagent wants to work again before it asks for a place. The next
        // number only makes the checkpoint a new one, which Durable demands of every commit.
        const tell = await tellParent(tx, task, false);
        if (tell.length > 0) {
          await deliverAll(tx, tell);
          return { status: "running", checkpoint: { ...task.state.checkpoint, n: n + 1 } };
        }
        /** The step has a slot: ask its first prompt, or go on with the one it was paused on. */
        const work = async (): Promise<NextTaskState<AgentState, JsonValue>> => {
          if (back === undefined) return { status: "running", checkpoint: { phase: "ask", n } };
          const session = await tx.doc(SessionDoc, task.input.conversationId);
          session.held = false;
          const now = runtime.now();
          const clock = await startClock(tx, task.id, runtime.conversationId, back.clocks, back.leftMs, now);
          // The read phase finds an answer that came before the pause, or lets the held calls go and waits.
          return { status: "running", checkpoint: { phase: "read", n, attempt: back.attempt, clock } };
        };
        if (holders.includes(task.id)) {
          slots.holders = holders;
          slots.queue = queue.filter((entry) => entry.id !== task.id);
          return work();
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
          return work();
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
          checkpoint: { phase: "acquire", n: n + 1, ...(back === undefined ? {} : { back }) },
          signals: [SlotFree.key(entry.key)],
          until: runtime.now() + SLOT_RECHECK_MS,
        };
      }, context),
    ask: async (task, runtime, context) => {
      if (task.input.problem !== undefined) {
        await failStep(task, runtime, context, task.input.problem);
        return;
      }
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
      // The extension is registered before the commit that selects it, so the model is never offered a name that is skipped.
      const finish = prepared.host.finishes.adopt(task.id, task.input.schema);
      const plan = planOf(prepared.definition, prepared.environment !== null, prepared.host, finish, task.input);
      let paused = false;
      await runtime.commit(async (tx) => {
        const pause = await executionPause(tx, task.input.executionId);
        if (pause.paused) {
          paused = true;
          const { slots } = await slotsOf(tx, task.input);
          await deliverAll(tx, await releaseSlot(tx, slots, task.id));
          return untilResumed(pause, task.id, { phase: "acquire", n: task.state.checkpoint.n });
        }
        const current = await tx.doc(SessionDoc, task.input.conversationId);
        current.agent = prepared.definition.name;
        current.model = { ...prepared.model };
        current.thinking = prepared.thinking;
        current.tools = [...plan.names];
        current.environment = copyJson(prepared.environment);
        current.hostId = limits.hostId;
        current.step = task.input.key;
        current.held = false;
        current.suspended = false;
        current.promptAhead = false;
        current.maxTurns = prepared.maxTurns;
        await configure(tx, task.input.conversationId, {
          model: prepared.model,
          thinkingLevel: prepared.thinking,
          extensions: plan.extensions,
          tools: plan.tools,
          instructions: prepared.definition.instructions,
          maxTurns: prepared.maxTurns,
          cwd: environmentCwd(prepared.environment) ?? null,
        });
        const answer = await tx.doc(AnswerDoc, task.input.conversationId);
        answer.open = true;
        answer.step = task.input.key;
        answer.agentTaskId = task.id;
        answer.signalKey = `abandoned-${task.id}`;
        answer.schema = task.input.schema;
        if (task.input.files === undefined) delete answer.files;
        else answer.files = task.input.files;
        if (task.input.miniApp === undefined) delete answer.miniApp;
        else answer.miniApp = task.input.miniApp;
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
          content: withEarly(current, task.input.prompt),
          requestId: `agent-${task.id}-1`,
          notify: { taskId: task.id, key: "answer-1" },
        });
        const clock = await startClock(tx, task.id, runtime.conversationId, 0, task.input.timeoutMs, runtime.now());
        return { status: "running", checkpoint: { phase: "verify", n: task.state.checkpoint.n, attempt: 1, clock } };
      }, context);
      if (paused) prepared.host.finishes.release(task.id);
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
      const park = async (): Promise<void> => {
        await runtime.commit((tx) => awaitAnswer(tx, task, runtime, checkpoint), context);
      };
      // An accepted answer stands even if this process now resolves another definition.
      if (answer.answeredAt !== null) {
        await park();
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
      await park();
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
      // Only a step that was asleep at the upgrade to version 2 can find its answer key expired.
      const expired =
        (signalState !== undefined && "expired" in signalState) ||
        (await runtime.readSignal(TimeUp, timeUpKey(checkpoint.clock), context)) !== undefined;
      if (expired || before.abandoned) await conversation.abort(context);
      if (settled === undefined && !expired && !before.abandoned) {
        // A pause, or a wake without news: keep waiting on the same submission; no prompt is sent again.
        await runtime.commit((tx) => awaitAnswer(tx, task, runtime, checkpoint), context);
        return;
      }

      const host = await finishHost(runtime, context);
      let ended = false;
      await runtime.commit(async (tx) => {
        const doc = await tx.doc(AnswerDoc, task.input.conversationId);
        // What was stored before this commit handles the time limit came in time.
        if (doc.answeredAt !== null) {
          ended = true;
          return terminalCompleted(tx, task, runtime, copyJson(doc.answer));
        }
        if (doc.gaveUpAt !== null && doc.gaveUp !== null) {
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
        if (expired) {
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
        // A reply that came at the end of the turn has started the next one: the agent works on, so this was no failed chance.
        const goesOn = (await tx.doc(LiveDoc, task.input.conversationId)).run !== undefined;
        const last = !goesOn && doc.failures + 1 >= MAX_FAILURES;
        const pause = await executionPause(tx, task.input.executionId);
        // A follow-up is a new prompt: it waits for the resume, and this phase then finds the same settled run again.
        if (!last && !goesOn && pause.paused) return suspend(tx, task, runtime, pause, checkpoint);
        if (!goesOn) {
          doc.failures++;
          doc.lastProblem = problem.message;
        }
        if (last) {
          ended = true;
          return terminalFailed(tx, task, runtime, problem.message);
        }
        const next = checkpoint.attempt + 1;
        const nextKey = `answer-${next}`;
        await conversation.submit(tx, {
          type: "input",
          content: withEarly(await tx.doc(SessionDoc, task.input.conversationId), followUp(problem.message)),
          whenBusy: "steer",
          requestId: `agent-${task.id}-${next}`,
          notify: { taskId: task.id, key: nextKey },
        });
        return { status: "running", checkpoint: { ...checkpoint, attempt: next } };
      }, context);
      if (ended) host?.finishes.release(task.id);
    },
    pausing: async (task, runtime, context) => {
      const { n, attempt, clock, pauses } = task.state.checkpoint;
      const working: Working = { n, attempt, clock };
      // An answer or the time limit ends the step as usual, also while it is being paused.
      const settled = await runtime.readSignal(SubmissionSettled, `answer-${attempt}`, context);
      const timeUp = await runtime.readSignal(TimeUp, timeUpKey(clock), context);
      await runtime.commit(async (tx) => {
        const answer = await tx.doc(AnswerDoc, task.input.conversationId);
        if (settled !== undefined || timeUp !== undefined || answer.abandoned) {
          return { status: "running", checkpoint: { phase: "read", ...working } };
        }
        const pause = await executionPause(tx, task.input.executionId);
        const { tools } = await tx.doc(SessionDoc, task.input.conversationId);
        // After a resume the step parks afresh, also for an open question: calls may be held, and its clock may stand still.
        const afresh = pauses !== pause.n || !(await peopleOf(tx, task.id, tools)).wait;
        if (!pause.paused && afresh) return awaitAnswer(tx, task, runtime, working);
        if (isStill(await tx.doc(LiveDoc, task.input.conversationId))) return suspend(tx, task, runtime, pause, working);
        // No signals here: this sleep's `until` would close their keys.
        return {
          status: "sleeping",
          checkpoint: { ...task.state.checkpoint },
          until: runtime.now() + PAUSING_RECHECK_MS,
        };
      }, context);
    },
  },
  abort: async (task, runtime, context) => {
    // The session conversation, not this step, owns the model turn: stop it and wait until it is idle first.
    const conversation = await runtime.conversation(task.input.conversationId, context);
    if (conversation !== undefined) await conversation.abort(context);
    const host = await finishHost(runtime, context);
    await runtime.commit(async (tx) => {
      await stopStep(tx, task);
      await appendEvents(tx, recordsOf(task.input, runtime), [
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
