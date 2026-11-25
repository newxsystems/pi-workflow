// Spike: a workflow framework on pi-durable. A workflow is plain async code; every durable operation it awaits is a child
// task found again by its key, so the code reruns from the top on each wake and only unfinished operations are waited on.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { compile, obj, unknown } from "@earendil-works/pi-schema";
import {
	AssistantEntry,
	type ConversationId,
	configure,
	defineDoc,
	defineSignal,
	defineTask,
	type ModelRef,
	SubmissionSettled,
	type Task,
	type TaskId,
	type TaskOutcome,
	type Tx,
} from "@earendil-works/pi-durable";

// ─── Agent step: one prompt to one conversation, with a capacity slot and a schema-checked answer ───────────────────

export const limits = { agents: 2 };

const Slots = defineDoc<{ holders: TaskId[]; queue: { id: TaskId; key: string }[] }>({
	kind: "wf.slots",
	version: 1,
	scope: "session",
	initial: () => ({ holders: [], queue: [] }),
	checkpointWhen: () => false,
});
const SlotFree = defineSignal({ name: "wf.slot-free", version: 1, schema: obj({}) });

type AgentInput = { conversationId: ConversationId; prompt: string; schema: JsonValue };
type AgentState =
	| { phase: "acquire"; n: number }
	| { phase: "ask"; attempt: number; message: string }
	| { phase: "read"; attempt: number };

async function release(tx: Tx, id: TaskId): Promise<void> {
	const slots = await tx.doc(Slots);
	slots.holders = slots.holders.filter((holder) => holder !== id);
	const next = slots.queue.shift();
	if (next !== undefined) await tx.signal(next.id, SlotFree, next.key, {});
}

const AgentStep = defineTask<AgentInput, AgentState, JsonValue>({
	name: "wf.agent",
	version: 1,
	initial: () => ({ phase: "acquire", n: 0 }),
	phases: {
		// Parks in a durable queue while all slots are taken. The deadline covers a holder that died without releasing.
		acquire: (task, runtime, context) =>
			runtime.commit(async (tx) => {
				const n = task.state.checkpoint.n;
				const slots = await tx.doc(Slots);
				const live: TaskId[] = [];
				for (const id of slots.holders) {
					const status = (await tx.task(id))?.state.status;
					if (status !== undefined && status !== "terminal") live.push(id);
				}
				slots.holders = live;
				if (live.includes(task.id) || live.length < limits.agents) {
					if (!live.includes(task.id)) slots.holders.push(task.id);
					slots.queue = slots.queue.filter((entry) => entry.id !== task.id);
					return { status: "running", checkpoint: { phase: "ask", attempt: 1, message: task.input.prompt } };
				}
				const key = `slot-${n}`;
				slots.queue = [...slots.queue.filter((entry) => entry.id !== task.id), { id: task.id, key }];
				return {
					status: "sleeping",
					checkpoint: { phase: "acquire", n: n + 1 },
					signals: [SlotFree.key(key)],
					until: runtime.now() + 10_000,
				};
			}, context),
		// A rerun finds the same submission.
		ask: async (task, runtime, context) => {
			const { attempt, message } = task.state.checkpoint;
			const conversation = await runtime.conversation(task.input.conversationId, context);
			if (conversation === undefined) throw new Error("The agent's conversation is gone");
			const key = `answer-${attempt}`;
			// 1.6.0 has no admit() here: the request ID makes a rerun find the same submission, and an answer that comes
			// before the sleep is kept in the task and wakes it at once.
			await conversation.submit(
				{
					type: "input",
					content: message,
					whenBusy: "followUp",
					requestId: `${task.id}:${attempt}`,
					notify: { taskId: task.id, key },
				},
				context,
			);
			await runtime.commit(
				() => ({ status: "sleeping", checkpoint: { phase: "read", attempt }, signals: [SubmissionSettled.key(key)] }),
				context,
			);
		},
		read: async (task, runtime, context) => {
			const { attempt } = task.state.checkpoint;
			const state = await runtime.readSignal(SubmissionSettled, `answer-${attempt}`, context);
			const settled = state !== undefined && "value" in state ? state.value : undefined;
			await runtime.commit(async (tx) => {
				const fail = async (message: string) => {
					await release(tx, task.id);
					return { status: "terminal", outcome: { status: "failed", error: { message } } } as const;
				};
				if (settled?.type !== "input" || settled.status !== "done")
					return fail(`The agent did not answer: ${settled?.status === "unanswered" ? settled.reason : "lost"}`);
				const entry = await tx.entry(AssistantEntry, settled.answer);
				const answer = entry?.model?.[0] as AssistantMessage | undefined;
				const text = (answer?.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
				let value: JsonValue | undefined;
				let problem = "";
				try {
					value = JSON.parse(text) as JsonValue;
					const validator = compile(task.input.schema as never);
					if (!validator.check(value))
						problem = validator.errors(value).map((error) => `${error.path || "/"}: ${error.message}`).join("; ");
				} catch (error) {
					problem = String(error);
				}
				if (problem !== "") {
					if (attempt >= 3) return fail(`Unusable answer after ${attempt} attempts: ${problem}`);
					const message = `Your answer was not usable (${problem}). Reply with only the corrected JSON.\n${task.input.prompt}`;
					return { status: "running", checkpoint: { phase: "ask", attempt: attempt + 1, message } };
				}
				await release(tx, task.id);
				return { status: "terminal", outcome: { status: "completed", result: value! } };
			}, context);
		},
	},
	abort: (task, runtime, context) =>
		runtime.commit(async (tx) => {
			await release(tx, task.id);
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context),
});

// ─── Waiting for an outside event (approval, callback) or for time ──────────────────────────────────────────────────

export const Event = defineSignal({ name: "wf.event", version: 1, schema: obj({ value: unknown() }) });
export type EventResult = { kind: "value"; value: JsonValue } | { kind: "expired" };

const WaitForEvent = defineTask<{ label: string; timeoutMs: number | null }, { phase: "wait" } | { phase: "done" }, EventResult>({
	name: "wf.wait",
	version: 1,
	initial: () => ({ phase: "wait" }),
	phases: {
		wait: (task, runtime, context) =>
			runtime.commit(
				() => ({
					status: "sleeping",
					checkpoint: { phase: "done" },
					signals: [Event.key("event")],
					...(task.input.timeoutMs === null ? {} : { until: runtime.now() + task.input.timeoutMs }),
				}),
				context,
			),
		done: async (_task, runtime, context) => {
			const state = await runtime.readSignal(Event, "event", context);
			const result: EventResult =
				state !== undefined && "value" in state
					? { kind: "value", value: state.value.value as JsonValue }
					: { kind: "expired" };
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
		},
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

const Timer = defineTask<{ ms: number }, { phase: "wait" } | { phase: "done" }, null>({
	name: "wf.timer",
	version: 1,
	initial: () => ({ phase: "wait" }),
	phases: {
		wait: (task, runtime, context) =>
			runtime.sleepUntil(runtime.now() + task.input.ms, { phase: "done" }, context),
		done: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

// ─── Workflows ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type AgentOptions = {
	prompt: string;
	schema: object;
	/** Steps with the same session share one conversation, so a later round remembers the earlier ones. */
	session?: string;
	instructions?: string;
	model?: ModelRef;
};
export type WorkflowContext = {
	/** Run host code once; the result is stored. At least once across a crash, so make effects idempotent. */
	step<T extends JsonValue>(key: string, fn: () => Promise<T> | T): Promise<T>;
	agent<T>(key: string, options: AgentOptions): Promise<T>;
	waitFor(key: string, options?: { timeoutMs?: number }): Promise<EventResult>;
	sleep(key: string, ms: number): Promise<void>;
	child<I extends JsonValue, R extends JsonValue>(key: string, workflow: Workflow<I, R>, input: I): Promise<R>;
};
type WorkflowState = { phase: "run"; steps: Record<string, TaskId>; sessions: Record<string, ConversationId> };
export type Workflow<I extends JsonValue, R extends JsonValue> = {
	readonly name: string;
	readonly task: Task<I, WorkflowState, R, object>;
};

export class StepFailed extends Error {
	readonly outcome: TaskOutcome<JsonValue>;
	constructor(key: string, outcome: TaskOutcome<JsonValue>) {
		super(`Step "${key}" ${outcome.status}: ${outcome.error?.message ?? outcome.reason ?? ""}`);
		this.outcome = outcome;
	}
}

export function defineWorkflow<I extends JsonValue, R extends JsonValue>(definition: {
	name: string;
	version: number;
	run(ctx: WorkflowContext, input: I): Promise<R>;
}): Workflow<I, R> {
	type Create = (tx: Tx, sessions: Record<string, ConversationId>) => Promise<TaskId>;
	const task = defineTask<I, WorkflowState, R>({
		name: `wf.run.${definition.name}`,
		version: definition.version,
		initial: () => ({ phase: "run", steps: {}, sessions: {} }),
		phases: {
			run: async (task, runtime, context) => {
				const { steps, sessions } = task.state.checkpoint;
				const outcomes = new Map<string, TaskOutcome<JsonValue> | undefined>();
				for (const [key, id] of Object.entries(steps)) {
					const state = (await runtime.getTask(id as TaskId<JsonValue>, context))?.state;
					outcomes.set(key, state?.status === "terminal" ? state.outcome : undefined);
				}
				const owned = { ownership: { kind: "task", taskId: task.id } } as const;
				const used = new Set<string>();
				const create = new Map<string, Create>();
				const live: TaskId[] = [];
				const inflight = new Set<Promise<unknown>>();
				let activity = 0;
				const claim = (key: string) => {
					if (used.has(key)) throw new Error(`Step key "${key}" is used twice`);
					used.add(key);
					activity++;
				};
				const durable = (key: string, make: Create): Promise<JsonValue> => {
					claim(key);
					const outcome = outcomes.get(key);
					if (outcome?.status === "completed") return Promise.resolve(outcome.result);
					if (outcome !== undefined) {
						const failed = Promise.reject(new StepFailed(key, outcome));
						failed.catch(() => {}); // the workflow may await it later
						return failed;
					}
					if (steps[key] === undefined) create.set(key, make);
					else live.push(steps[key]);
					return new Promise(() => {}); // not done yet: this run parks, and a later one continues here
				};
				const ctx: WorkflowContext = {
					step: <T extends JsonValue>(key: string, fn: () => Promise<T> | T) => {
						claim(key);
						const running = (async () => {
							const stored = await runtime.memo<{ value: JsonValue }>(`step:${key}`, context);
							if (stored !== undefined) return stored.value as T;
							const value = (await fn()) ?? null;
							return (await runtime.memo(`step:${key}`, { value } as { value: JsonValue }, context)).value as T;
						})();
						const tracked = running.then(
							() => {},
							() => {},
						);
						inflight.add(tracked);
						void tracked.then(() => {
							inflight.delete(tracked);
							activity++;
						});
						return running;
					},
					agent: <T>(key: string, options: AgentOptions) =>
						durable(key, async (tx, sessions) => {
							const session = options.session ?? key;
							let conversationId = sessions[session];
							if (conversationId === undefined) {
								conversationId = (await tx.createConversation(owned)).id;
								sessions[session] = conversationId;
							}
							await configure(tx, conversationId, {
								...(options.model === undefined ? {} : { model: options.model }),
								instructions: `${options.instructions ?? ""}\nAnswer with only a JSON value matching this JSON Schema:\n${JSON.stringify(options.schema)}`,
							});
							const input = {
								conversationId,
								prompt: options.prompt,
								schema: JSON.parse(JSON.stringify(options.schema)) as JsonValue,
							};
							return tx.createTask(AgentStep, input, owned);
						}) as Promise<T>,
					waitFor: (key, options) =>
						durable(key, (tx) =>
							tx.createTask(WaitForEvent, { label: key, timeoutMs: options?.timeoutMs ?? null }, owned),
						) as Promise<EventResult>,
					sleep: async (key, ms) => {
						await durable(key, (tx) => tx.createTask(Timer, { ms }, owned));
					},
					child: <CI extends JsonValue, CR extends JsonValue>(key: string, workflow: Workflow<CI, CR>, input: CI) =>
						durable(key, (tx) => tx.createTask(workflow.task, input, owned)) as Promise<CR>,
				};

				let end: { kind: "done"; result: R } | { kind: "failed"; message: string } | undefined;
				const body = definition.run(ctx, task.input).then(
					(result) => {
						end = { kind: "done", result };
					},
					(error: unknown) => {
						end = { kind: "failed", message: error instanceof Error ? error.message : String(error) };
					},
				);
				// Run until the workflow ends or every branch waits on an unfinished step.
				for (;;) {
					const before = activity;
					if (inflight.size > 0) await Promise.race([body, ...inflight]);
					await new Promise((resolve) => setImmediate(resolve));
					if (end !== undefined || (inflight.size === 0 && activity === before)) break;
				}
				if (runtime.signal.aborted) throw runtime.signal.reason;
				const ended = end as { kind: "done"; result: R } | { kind: "failed"; message: string } | undefined;
				if (ended === undefined && create.size === 0 && live.length === 0)
					throw new Error("The workflow awaits something that is not a step");
				await runtime.commit(async (tx) => {
					if (ended?.kind === "done")
						return { status: "terminal", outcome: { status: "completed", result: ended.result } };
					if (ended?.kind === "failed")
						return { status: "terminal", outcome: { status: "failed", error: { message: ended.message } } };
					const nextSteps = { ...steps };
					const nextSessions = { ...sessions };
					const on = [...live];
					for (const [key, make] of create) {
						nextSteps[key] = await make(tx, nextSessions);
						on.push(nextSteps[key]);
					}
					const checkpoint: WorkflowState = { phase: "run", steps: nextSteps, sessions: nextSessions };
					return { status: "waiting", checkpoint, on, policy: "any" };
				}, context);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
	return { name: definition.name, task };
}

// ─── Starting runs: webhooks and schedules, deduplicated by key ─────────────────────────────────────────────────────

export const Runs = defineDoc<{ byKey: Record<string, TaskId> }>({
	kind: "wf.runs",
	version: 1,
	scope: "session",
	initial: () => ({ byKey: {} }),
	checkpointWhen: () => false,
});

export type Start = { key: string; workflow: Workflow<never, JsonValue>; input: JsonValue };

/** Start a run in the caller's commit, or find the one an earlier delivery with this key started. */
export async function startRun(tx: Tx, conversationId: ConversationId, start: Start): Promise<{ id: TaskId; started: boolean }> {
	const runs = await tx.doc(Runs);
	const key = `${start.workflow.name}:${start.key}`;
	const existing = runs.byKey[key];
	if (existing !== undefined) return { id: existing, started: false };
	const id = await tx.createTask(start.workflow.task, start.input as never, {
		ownership: { kind: "conversation" },
		conversationId,
		background: true,
	});
	runs.byKey[key] = id;
	return { id, started: true };
}

export type ScheduleDefinition = { name: string; everyMs: number; poll(context: Context): Promise<Start[]> };
const schedules = new Map<string, ScheduleDefinition>();
const Schedules = defineDoc<{ tasks: Record<string, TaskId> }>({
	kind: "wf.schedules",
	version: 1,
	scope: "session",
	initial: () => ({ tasks: {} }),
	checkpointWhen: () => false,
});

const Schedule = defineTask<{ name: string }, { phase: "tick"; n: number }, null>({
	name: "wf.schedule",
	version: 1,
	initial: () => ({ phase: "tick", n: 0 }),
	phases: {
		// Poll outside the commit; the runs it starts and the sleep to the next tick are one commit.
		tick: async (task, runtime, context) => {
			const schedule = schedules.get(task.input.name);
			let starts: Start[] = [];
			try {
				starts = (await schedule?.poll(context)) ?? [];
			} catch (error) {
				runtime.report(error);
			}
			await runtime.commit(async (tx) => {
				for (const start of starts) await startRun(tx, runtime.conversationId, start);
				return {
					status: "sleeping",
					until: runtime.now() + (schedule?.everyMs ?? 60_000),
					checkpoint: { phase: "tick", n: task.state.checkpoint.n + 1 },
				};
			}, context);
		},
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** Register a schedule and make sure its task is alive. */
export async function ensureSchedule(tx: Tx, conversationId: ConversationId, definition: ScheduleDefinition): Promise<void> {
	schedules.set(definition.name, definition);
	const doc = await tx.doc(Schedules);
	const existing = doc.tasks[definition.name];
	const status = existing === undefined ? undefined : (await tx.task(existing))?.state.status;
	if (status !== undefined && status !== "terminal") return;
	doc.tasks[definition.name] = await tx.createTask(
		Schedule,
		{ name: definition.name },
		{ ownership: { kind: "conversation" }, conversationId, background: true },
	);
}

export const engineTasks = [AgentStep, WaitForEvent, Timer, Schedule];
