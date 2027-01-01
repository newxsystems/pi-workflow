// The public workflow surface: what a workflow may call, and the failure a failed operation throws.
import type { JsonValue } from "@earendil-works/chord/json";
import type { Task, TaskId, TaskOutcome } from "@earendil-works/pi-durable";
import type { Schema, Static } from "@earendil-works/pi-schema";
import type { EnvironmentReference, WorkspaceHandle } from "./environments.ts";
import type { Trigger } from "./run-doc.ts";
import type { NextMessage, PersonAnswer } from "./questions.ts";
import type { Messenger } from "./sent-messages.ts";
import type { RunTaskInput, WorkflowState } from "./state.ts";

/** What an inline step is told about its current attempt, including a handle on a session's environment. */
export type StepInfo = {
  signal: AbortSignal;
  attempt: number;
  /** The same environment a session with this reference uses; host code runs commands and moves files there. */
  workspace(reference: EnvironmentReference): Promise<WorkspaceHandle>;
};

/** Options of `ctx.step`. */
export type StepOptions = {
  attempts?: number;
  backoffMs?: number;
  timeoutMs?: number;
};

export type StepOperation = <T extends JsonValue>(
  key: string,
  fn: (info: StepInfo) => Promise<T> | T,
  options?: StepOptions,
) => Promise<T>;

/** Options of `ctx.send`: the step's own, a message, and the connection that posts it. */
export type SendOptions = StepOptions & {
  via: Messenger;
  text: string;
  /** The session of this run that a reply goes to. Without one the message is a notice, and a reply starts a new session. */
  session?: string;
  /** Files of an environment of this run, posted after the text in a step of their own, `<key>:files`. */
  files?: { from: EnvironmentReference; paths: readonly string[] };
  /** A page that the message opens with a button. It is stored first, in a step of its own, `<key>:app`. */
  miniApp?: { from: EnvironmentReference; path: string; title: string };
};

/** Options of `ctx.ask`. */
export type AskOptions = {
  via: Messenger;
  question: string;
  /** Short answers to pick from. The person can still answer in their own words; `choice` is null then. */
  choices?: readonly string[];
  /** As in `ctx.send`: the session that later replies to the question go to. */
  session?: string;
  /** Without it the run waits until somebody answers. */
  timeoutMs?: number;
};

/** Options of `ctx.nextMessage`. */
export type NextMessageOptions = {
  /** A session of this run. A reply to any message it sent counts. */
  session: string;
  /** Without it the run waits until somebody writes. */
  timeoutMs?: number;
};

/** Options of `ctx.agent`. The schema is also the answer the model is asked for. */
export type AgentOptions<S extends Schema> = {
  prompt: string;
  schema: S;
  /**
   * The agent definition's name; without it the built-in `default`. A session keeps its first agent, so later
   * steps that reuse the session must name that same agent.
   */
  agent?: string;
  /** Steps with the same session share one conversation, so a later round remembers the earlier ones. */
  session?: string;
  /** A plain environment reference stored with the session in the commit that creates it. */
  environment?: { readonly kind: string; readonly [key: string]: JsonValue };
  /**
   * Narrows the agent's host tools, environment tools and reminder tools; `[]` removes them all. `finish` and
   * `give_up` stay. Wildcards: `*` matches any run of characters.
   */
  tools?: readonly string[];
  /** Narrows the agent's MCP tools, as `<server>.<tool pattern>`; the server must match exactly. */
  mcp?: readonly string[];
  /** Tags for the session conversation, written when it is created. */
  tags?: Record<string, string>;
  /**
   * The number of a session of any run: the step's session starts as a copy of it, with everything said there. It counts
   * only for the step that creates the session. The agent must be the one of that session.
   */
  continues?: number;
  /**
   * The name of an answer field that lists files of the step's environment. An answer with a file that cannot be sent is not
   * accepted, and the agent is told why.
   */
  files?: string;
  /** The name of an answer field of the schema `MiniApp`, a page in the step's environment; checked like `files`. */
  miniApp?: string;
  /** The run calls `ctx.nextMessage` for this session after the step, so a reply that comes in between is kept for it. */
  listens?: boolean;
  /** Limit of this agent step; the default is one hour. */
  timeoutMs?: number;
};

export type AgentOperation = <S extends Schema>(key: string, options: AgentOptions<S>) => Promise<Static<S>>;

/** The result of waiting for an outside event. */
export type EventResult<T = JsonValue> = { kind: "value"; value: T } | { kind: "expired" };

/** Options of a wait. */
export type WaitOptions<S extends Schema> = {
  schema?: S;
  timeoutMs?: number;
};

/** Options of `ctx.checkpoint`. An environment makes it a directory checkpoint of that workspace. */
export type CheckpointOptions = {
  /** The workspace to snapshot; a kind whose every execution gets its own, empty workspace names it. */
  environment?: EnvironmentReference;
};

export type WaitOperation = <S extends Schema = Schema<JsonValue>>(
  key: string,
  options?: WaitOptions<S>,
) => Promise<EventResult<Static<S>>>;

export type ChildOperation = <I, R extends JsonValue>(
  key: string,
  workflow: Workflow<I, R>,
  input: I,
) => Promise<R>;

/** What a running workflow sees. Every operation is durable and found again by its key. */
export type WorkflowContext = {
  readonly runId: TaskId;
  /** How this top-level run was started, or null for a child run. Stored at start, so replays see the same value. */
  readonly trigger: Readonly<Trigger> | null;
  /** Aborted when this invocation ends, including a close or a cancel. */
  readonly signal: AbortSignal;
  readonly step: StepOperation;
  readonly agent: AgentOperation;
  readonly child: ChildOperation;
  /** Sends a message to the person who asked for the run, or to the connection's own place. */
  readonly send: (key: string, options: SendOptions) => Promise<void>;
  /** Asks a person and waits for the answer. */
  readonly ask: (key: string, options: AskOptions) => Promise<EventResult<PersonAnswer>>;
  /**
   * Waits for the next message of a person in a session of this run. Its `tags` say where it was written: with `ctx.tag` the
   * next messages of the run answer it.
   */
  readonly nextMessage: (key: string, options: NextMessageOptions) => Promise<EventResult<NextMessage>>;
  readonly waitFor: WaitOperation;
  readonly sleep: (key: string, ms: number) => Promise<void>;
  /** A named point a branch can start from, and with an environment also a snapshot of that workspace. */
  readonly checkpoint: (key: string, options?: CheckpointOptions) => Promise<void>;
  /**
   * Marks this execution so its snapshot data is removed when it completes; a second call in one run does nothing.
   * A failed or cancelled run keeps its data, because that is the one most likely to be branched.
   */
  readonly discardSnapshots: () => Promise<void>;
  /** Adds or changes tags on this run; a replay writes only a changed value. */
  readonly tag: (tags: Record<string, string>) => void;
  /** One event-log entry, written once under an operation key. */
  readonly note: (key: string, data: JsonValue) => void;
};

/** A workflow definition plus the Durable task that executes it. */
export type Workflow<I = never, R extends JsonValue = JsonValue> = {
  readonly name: string;
  /** What the workflow does, in one line, for an agent that may start it. */
  readonly description?: string;
  /** Agents may look at its runs, pause and cancel them, but not start one or make one go on. */
  readonly peopleOnly?: true;
  readonly version: number;
  readonly input: Schema;
  /** Tags every run of this workflow starts with, before start tags and ctx.tag(). */
  readonly tags: Record<string, string>;
  /** Returns a formatted reason when the input does not match, or undefined when it does. */
  readonly checkInput: (value: unknown) => string | undefined;
  readonly run: (ctx: WorkflowContext, input: I) => Promise<R>;
  readonly task: Task<RunTaskInput, WorkflowState, JsonValue, object>;
};

/** A failed operation. A workflow may catch it and take another path. */
export class StepFailed extends Error {
  readonly key: string;
  readonly outcome: TaskOutcome<JsonValue>;

  constructor(key: string, outcome: TaskOutcome<JsonValue>) {
    super(`Operation "${key}" ${outcomeDescription(outcome)}`);
    this.name = "StepFailed";
    this.key = key;
    this.outcome = outcome;
  }
}

function outcomeDescription(outcome: TaskOutcome<JsonValue>): string {
  if (outcome.status === "completed") return "completed";
  if (outcome.status === "aborted") return `was cancelled${outcome.reason === undefined ? "" : `: ${outcome.reason}`}`;
  if (outcome.status === "orphaned") return `cannot resume: ${outcome.reason}`;
  if (outcome.status === "faulted") return `faulted: ${outcome.error.message}`;
  return `failed: ${outcome.error.message}`;
}
