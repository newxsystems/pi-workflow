// The subagent tool: hands a task to another agent as a durable step of its own session, and waits for the answer.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineExtension,
  defineTool,
  type Extension,
  type TaskId,
  type TaskOutcome,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { AgentStep, type AgentInput } from "./agent-step.ts";
import type { AgentDefinition, SubagentsOption } from "./agents.ts";
import { AnswerDoc } from "./answer.ts";
import { boundValue } from "./bounds.ts";
import { appendEvents } from "./events.ts";
import { callHold } from "./pause-gate.ts";
import { createSession, SessionDoc, sessionOf } from "./session-doc.ts";
import { deliverAll } from "./signals.ts";
import {
  RunSubagents,
  StepSubagents,
  stepSubagents,
  subagentEnded,
  subagentsChanged,
  subagentsDo,
  SUBAGENT_TOOL,
  type StepSubagentsState,
} from "./subagents.ts";

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** The schema of a subagent's finish: one text for the parent, short enough that the tool's result is never cut. */
const ANSWER: JsonValue = {
  type: "object",
  properties: { answer: { type: "string", maxLength: 40_000 } },
  required: ["answer"],
  additionalProperties: false,
};

type SubagentArgs = { agent: string; task: string; name?: string };
/** The parent's step, the subagent's step, its name within the parent's step, and whether it still counts as working. */
type Call = { parent: TaskId; step: TaskId; name: string; open: boolean };
type Problem = { problem: string };

/** One extension per agent that has subagents: the agents its tool names, and so its description, are its own. */
export function subagentExtensions(agents: ReadonlyMap<string, AgentDefinition>): Map<string, Extension> {
  const extensions = new Map<string, Extension>();
  for (const agent of agents.values()) {
    if (agent.subagents === undefined) continue;
    const lines = agent.subagents.agents.map((name) => {
      const description = agents.get(name)?.description;
      if (!agents.has(name)) throw new Error(`Agent "${agent.name}" has the subagent "${name}", which is not defined`);
      if (description === undefined) {
        throw new Error(`Agent "${name}" needs a description, because agent "${agent.name}" has it as a subagent`);
      }
      return `- ${name}: ${description}`;
    });
    const tool = subagentTool(agent.subagents, lines.join("\n"));
    extensions.set(agent.name, defineExtension({ name: `wf.subagents.${agent.name}`, tools: [tool] }));
  }
  return extensions;
}

function subagentTool(option: SubagentsOption, agentLines: string): ToolRegistration {
  return defineTool({
    name: SUBAGENT_TOOL,
    description:
      "Give a part of your work to another agent and get its answer. It works in the same workspace, but it knows " +
      "nothing of this conversation: write everything it needs into the task, and what it should answer. Call this " +
      "tool several times in one answer to let agents work at the same time. The answer tells the subagent's name; " +
      "give that name again to ask the same one more, in its own conversation. " +
      `You have ${option.total} calls for this step.\nAgents:\n${agentLines}`,
    parameters: obj({ agent: oneOf(option.agents), task: str(), name: opt(str()) }),
    // A rerun finds the subagent that the first run stored under this call's task.
    replay: "safe",
    // Room for the longest answer, also when every character takes four bytes.
    outputLimits: { maxBytes: 200_000, maxLines: 50_000 },
    // A script keeps its own time limit and stays in memory; a subagent can take far longer.
    callers: ["model"],
    async execute(args, api, context) {
      const call = await findCall(api, context) ?? await openCall(option, args, api, context);
      if ("problem" in call) return result(call.problem, true);
      const outcome = (await api.getTask(call.step, context))?.state.outcome;
      if (outcome === undefined) return { wait: { on: [call.step], policy: "allSettled" } };
      if (call.open) await closeCall(call, api, context);
      // A call that wakes does not pass the pause gate again, and an answer lets the parent's model go on.
      const hold = await callHold(api, context);
      if (hold !== undefined) return { sleep: { signals: [hold] } };
      return resultOf(call.name, outcome);
    },
  });
}

function result(text: string, isError = false): ToolExecutionResult {
  return { output: [{ type: "text", text }], ...(isError ? { isError } : {}) };
}

/** The agent step this session works on now; every call of the tool belongs to it. */
async function parentStep(api: ToolExecutionApi, context: Context): Promise<TaskId | undefined> {
  const answer = await api.snapshot(AnswerDoc, api.conversationId, context);
  return answer === undefined || answer.agentTaskId === 0 ? undefined : (answer.agentTaskId as TaskId); // stored as a number
}

/** The call as an earlier run of it stored it. */
async function findCall(api: ToolExecutionApi, context: Context): Promise<Call | undefined> {
  const parent = await parentStep(api, context);
  if (parent === undefined) return undefined;
  const stored = (await api.snapshot(StepSubagents, String(parent), context))?.calls[String(api.taskId)];
  return stored === undefined ? undefined : { parent, ...stored };
}

/** Checks the limits and stores the call with its session and step, in one commit. */
async function openCall(
  option: SubagentsOption,
  args: SubagentArgs,
  api: ToolExecutionApi,
  context: Context,
): Promise<Call | Problem> {
  const task = boundValue(args.task, "The task");
  if ("message" in task) return { problem: task.message };
  if (args.task.trim() === "") return { problem: "The task must not be empty" };
  const parent = await parentStep(api, context);
  const session = await sessionOf(api, context);
  if (parent === undefined || session === undefined) return { problem: "This tool needs an open agent step" };
  return api.commit(async (tx): Promise<Call | Problem> => {
    const step = await tx.task(parent);
    const run = await tx.task(session.runId as TaskId); // stored as a number
    if (step === undefined || run === undefined || step.state.status === "terminal" || step.state.status === "completing") {
      return { problem: "The agent step already ended" };
    }
    const input = step.input as AgentInput; // the answer document names an agent step of this framework
    const subagents = await stepSubagents(tx, parent);
    if (Object.keys(subagents.calls).length >= option.total) {
      return { problem: `All ${option.total} subagent calls of this step are used; finish the work yourself` };
    }
    const named = nameOf(subagents, args);
    if ("problem" in named) return named;
    const { name } = named;
    // Signals come before everything this commit creates.
    if (subagentsDo(subagents) !== "work") await deliverAll(tx, [subagentsChanged(subagents, parent)]);
    const label = `${input.key}/${name}`;
    const conversationId = subagents.sessions[name]?.conversationId ?? await createSession(tx, run.id, {
      executionId: session.executionId,
      runId: session.runId,
      session: label,
      agent: args.agent,
      tags: { ...session.tags },
      environment: structuredClone(session.environment),
    });
    subagents.sessions[name] = { agent: args.agent, conversationId };
    (await tx.doc(SessionDoc, conversationId)).promptAhead = true;
    const key = `wf:subagent:${api.taskId}`;
    const child: AgentInput = {
      conversationId,
      prompt: args.task,
      schema: ANSWER,
      executionId: session.executionId,
      runId: session.runId,
      key,
      session: label,
      agent: args.agent,
      environment: null,
      timeoutMs: input.timeoutMs,
      parent: { step: parent, key: input.key, atOnce: option.atOnce, records: run.conversationId },
    };
    const id = await tx.createTask(AgentStep, child, { ownership: { kind: "task", taskId: api.taskId } });
    subagents.calls[String(api.taskId)] = { step: id, name, open: true };
    (await tx.doc(RunSubagents, run.conversationId, String(run.id), { steps: [] })).steps.push(id);
    await appendEvents(tx, run.conversationId, [
      { at: api.now(), runId: session.runId, type: "op.created", key, kind: "subagent", session: label, agent: args.agent },
    ]);
    return { parent, step: id, name, open: true };
  }, context);
}

/** The name of this call's subagent: the one asked for, or the next free one of its agent. */
function nameOf(subagents: Readonly<StepSubagentsState>, args: SubagentArgs): { name: string } | Problem {
  const { agent, name } = args;
  if (name === undefined) {
    let n = 1;
    while (Object.hasOwn(subagents.sessions, `${agent}-${n}`)) n++;
    return { name: `${agent}-${n}` };
  }
  if (!Object.hasOwn(subagents.sessions, name)) {
    return NAME.test(name) ? { name } : { problem: "A name has 1 to 40 letters, digits, - and _, and starts with a letter or digit" };
  }
  const known = subagents.sessions[name];
  if (known !== undefined && known.agent !== agent) return { problem: `"${name}" is a subagent with the agent "${known.agent}"` };
  if (Object.values(subagents.calls).some((call) => call.open && call.name === name)) {
    return { problem: `"${name}" still works on another call; ask it again after its answer` };
  }
  return { name };
}

/** A subagent closes its own call when it ends, unless the scheduler ended it: then none of its own code ran. */
async function closeCall(call: Call, api: ToolExecutionApi, context: Context): Promise<void> {
  await api.commit(async (tx) => {
    await deliverAll(tx, subagentEnded(await stepSubagents(tx, call.parent), call.step, call.parent));
  }, context);
}

function resultOf(name: string, outcome: TaskOutcome<unknown>): ToolExecutionResult {
  if (outcome.status === "completed") {
    const { answer } = outcome.result as { answer: string }; // checked against ANSWER when it was stored
    return result(`Answer of subagent "${name}":\n${answer}`);
  }
  if (outcome.status === "aborted" || outcome.status === "orphaned") {
    return result(`Subagent "${name}" was stopped: ${outcome.reason ?? "no reason given"}`, true);
  }
  const detail = outcome.error.detail === undefined ? "" : `\n${JSON.stringify(outcome.error.detail)}`;
  return result(`Subagent "${name}" failed: ${outcome.error.message}${detail}`, true);
}
