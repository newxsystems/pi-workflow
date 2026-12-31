// Tools that let an agent look at the runs and settings of its host and change them. An app gives an agent the ones it wants (D14).
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineTool,
  type ConversationId,
  type TaskId,
  type ToolExecutionApi,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { agentHost } from "./agents.ts";
import type { Workflow } from "./context.ts";
import { findWorkflow } from "./find-workflow.ts";
import { clip, clipResult, executionText, measureText, messagesText, runLine, settingLine, workLines } from "./manage-text.ts";
import type { Search } from "../index/search.ts";
import type { RunId, Runs } from "./runs.ts";
import type { HostSettings, SettingResult } from "./setting-changes.ts";
import type { Schedules } from "../triggers/schedule-pause.ts";
import { sessionOf } from "./session-doc.ts";
import { HostLimits } from "./slots.ts";

/** What a management tool works with: the host's runs, and who calls it from which execution. */
type Desk = { runs: Runs; settings: HostSettings; schedules: Schedules; search: Search; workflows: readonly Workflow[]; by: string; own: number };

const RUN = int({ minimum: 1, description: "The number of a top-level run, as list_runs gives it" });

async function deskOf(api: ToolExecutionApi, context: Context): Promise<Desk> {
  const limits = await api.snapshot(HostLimits, context);
  const host = limits === undefined ? undefined : agentHost(limits.hostId);
  const session = await sessionOf(api, context);
  if (host === undefined || session === undefined) throw new Error("This tool needs an open agent session");
  return {
    runs: host.runs,
    settings: host.settings,
    schedules: host.schedules,
    search: host.search,
    workflows: host.workflows,
    by: `agent ${session.agent ?? "default"}, run ${session.runId}`,
    own: session.executionId,
  };
}

function answer(text: string): ToolExecutionResult {
  return { output: [{ type: "text", text: clipResult(text) }] };
}

function refuse(text: string): ToolExecutionResult {
  return { ...answer(text), isError: true };
}

const noRun = (run: number): ToolExecutionResult => refuse(`There is no top-level run ${run}`);

/** Why this run may not be changed from here: a run neither lifts its own pause nor answers its own questions. */
function ownRun(desk: Desk, run: number): ToolExecutionResult | undefined {
  return run === desk.own ? refuse(`Run ${run} is the run you work in; you cannot change it`) : undefined;
}

/** Why a run may not be made to go on from here: it is the own run, or its workflow is for people only. */
async function heldRun(desk: Desk, run: number): Promise<ToolExecutionResult | undefined> {
  const own = ownRun(desk, run);
  if (own !== undefined) return own;
  const info = await desk.runs.get(run as RunId); // answers undefined for anything that is no run
  const held = desk.workflows.some((workflow) => workflow.peopleOnly === true && workflow.name === info?.workflow);
  return held ? refuse(`Only a person may make run ${run} of ${info?.workflow} go on`) : undefined;
}

/** The value of a JSON text, or why it is none. */
function parse(text: string, what: string): { value: JsonValue } | { problem: string } {
  try {
    return { value: JSON.parse(text) as JsonValue }; // JSON.parse only returns JSON values
  } catch (error) {
    return { problem: `${what} is not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const listWorkflows = defineTool({
  name: "list_workflows",
  description: "List the workflows start_run can start, with the JSON Schema of their input.",
  parameters: obj({}),
  replay: "safe",
  async execute(_args, api, context) {
    const { workflows } = await deskOf(api, context);
    const lines = workflows.map(({ name, version, description, peopleOnly, input }) =>
      JSON.stringify({ workflow: `${name}@${version}`, description, onlyPeopleStartIt: peopleOnly, input }));
    return answer(lines.join("\n"));
  },
});

const listRuns = defineTool({
  name: "list_runs",
  description:
    "List runs of workflows, the newest first, 20 at a time. A paused run says so next to its status. Give the number " +
    "of the last run you got as before to see older ones.",
  parameters: obj({
    status: opt(oneOf(["running", "waiting", "completed", "failed", "cancelled"])),
    workflow: opt(str({ description: "Only runs of the workflow with this name" })),
    before: opt(int({ minimum: 1 })),
  }),
  replay: "safe",
  async execute(args, api, context) {
    const { runs } = await deskOf(api, context);
    const page = await runs.list({
      limit: 20,
      ...(args.status === undefined ? {} : { status: args.status }),
      ...(args.workflow === undefined ? {} : { workflow: args.workflow }),
      ...(args.before === undefined ? {} : { cursor: String(args.before) }),
    });
    if (page.runs.length === 0) return answer("No runs.");
    const more = page.cursor === undefined ? [] : [`There are more: list_runs with before ${page.cursor}`];
    return answer([...page.runs.map(runLine), ...more].join("\n"));
  },
});

const readRun = defineTool({
  name: "read_run",
  description:
    "Read one run: its input, result or error, what it did and waits for, its child runs and its agent sessions. An " +
    "operation of kind wait that is not completed waits for send_event.",
  parameters: obj({ run: RUN }),
  replay: "safe",
  async execute({ run }, api, context) {
    const { runs } = await deskOf(api, context);
    const id = run as RunId; // checked by the reads, which know only existing runs
    const [info, execution, sessions] = await Promise.all([runs.get(id), runs.execution(id), runs.sessions(id)]);
    if (info === undefined || execution === undefined) return noRun(run);
    return answer(executionText(info, execution.runs, (sessions?.groups ?? []).flatMap((group) => group.sessions)));
  },
});

const readSession = defineTool({
  name: "read_session",
  description:
    "Read the messages of one agent session, up to 30 of the last ones. Give a message number as until to read the ones " +
    "up to it.",
  parameters: obj({
    session: int({ minimum: 1, description: "The number of a session, as read_run gives it" }),
    until: opt(int({ minimum: 1 })),
  }),
  replay: "safe",
  async execute(args, api, context) {
    const { runs } = await deskOf(api, context);
    const messages = await runs.messages(args.session as ConversationId); // answers undefined for anything else
    if (messages === undefined) return refuse(`There is no session ${args.session}`);
    return answer(messagesText(messages, Math.min(args.until ?? messages.length, messages.length)));
  },
});

const startRun = defineTool({
  name: "start_run",
  description: "Start a run of a workflow. It works on its own; read_run shows how it goes.",
  parameters: obj({
    workflow: str({ description: "name or name@version, as list_workflows gives it" }),
    input: str({ description: "The input as JSON text" }),
  }),
  replay: "safe",
  async execute(args, api, context) {
    const { runs, workflows, by } = await deskOf(api, context);
    // This call's own task is the key: a call that runs again after a crash finds the run it started, also when the app
    // has changed since.
    const key = `tool:${api.taskId}`;
    for (const started of workflows) {
      const id = await runs.find(started, key);
      if (id !== undefined) return startedRun(id, started);
    }
    const workflow = findWorkflow(workflows, args.workflow);
    if (workflow === undefined) return refuse(`No workflow is named "${args.workflow}"`);
    if (workflow === "ambiguous") return refuse(`"${args.workflow}" has more than one version; name one, as in name@version`);
    if (workflow.peopleOnly === true) return refuse(`Only a person may start ${workflow.name}`);
    const input = parse(args.input, "The input");
    if ("problem" in input) return refuse(input.problem);
    const options = { trigger: { kind: "manual", name: by } } as const;
    const problem = runs.startProblem(workflow, key, input.value, options);
    if (problem !== undefined) return refuse(problem);
    const { id } = await runs.start(workflow, key, input.value, options);
    return startedRun(id, workflow);
  },
});

function startedRun(id: RunId, workflow: Workflow): ToolExecutionResult {
  return answer(`Started run ${id} of ${workflow.name}@${workflow.version}`);
}

const sendEvent = defineTool({
  name: "send_event",
  description: "Answer an event a run waits for. read_run shows the key of the wait. Each wait takes one answer.",
  parameters: obj({ run: RUN, key: str(), value: str({ description: "The value as JSON text" }) }),
  replay: "safe",
  async execute(args, api, context) {
    const desk = await deskOf(api, context);
    const held = await heldRun(desk, args.run);
    if (held !== undefined) return held;
    const value = parse(args.value, "The value");
    if ("problem" in value) return refuse(value.problem);
    const sent = await desk.runs.deliver(args.run as RunId, args.key, value.value, { by: desk.by }); // deliver checks the run
    if ("message" in sent) return refuse(`The value was refused: ${clip(sent.message)}`);
    if (sent.result === "delivered") return answer(`Event "${args.key}" was delivered to run ${args.run}`);
    if (sent.result === "duplicate") return answer(`Event "${args.key}" of run ${args.run} already has its answer`);
    if (sent.result === "not_found") return refuse(`Run ${args.run} has no wait "${args.key}"`);
    return refuse(`Run ${args.run} takes no event "${args.key}" any more; read_run shows what became of it`);
  },
});

const pauseRun = defineTool({
  name: "pause_run",
  description: "Pause a run with its child runs and agents. What is running finishes; resume_run continues from there.",
  parameters: obj({ run: RUN }),
  replay: "safe",
  async execute({ run }, api, context) {
    const desk = await deskOf(api, context);
    const own = ownRun(desk, run);
    if (own !== undefined) return own;
    const done = await desk.runs.pause(run as RunId, { by: desk.by }); // pause checks the run
    if (done.result === "not_found") return noRun(run);
    return done.result === "refused" ? refuse(done.message) : answer(`Run ${run} is paused`);
  },
});

const resumeRun = defineTool({
  name: "resume_run",
  description: "Let a paused run go on from where it stopped.",
  parameters: obj({ run: RUN }),
  replay: "safe",
  async execute({ run }, api, context) {
    const desk = await deskOf(api, context);
    const held = await heldRun(desk, run);
    if (held !== undefined) return held;
    const done = await desk.runs.resume(run as RunId, { by: desk.by }); // resume checks the run
    if (done.result === "not_found") return noRun(run);
    return done.result === "refused" ? refuse(done.message) : answer(`Run ${run} is not paused any more`);
  },
});

const cancelRun = defineTool({
  name: "cancel_run",
  description: "End a run for good, with its child runs and agents. What it did stays readable.",
  parameters: obj({ run: RUN }),
  replay: "safe",
  async execute({ run }, api, context) {
    const desk = await deskOf(api, context);
    const own = ownRun(desk, run);
    if (own !== undefined) return own;
    // Without the abort, two runs that cancel each other would each wait for the other's end.
    const status = await Promise.race([desk.runs.cancel(run as RunId, { by: desk.by }), aborted(context)]); // cancel checks the run
    return status === undefined ? noRun(run) : answer(`Run ${run} is ${status}`);
  },
});

/** Rejects when this call is aborted. */
function aborted(context: Context): Promise<never> {
  return new Promise((_resolve, reject) => {
    const signal = context.abortSignal;
    if (signal?.aborted === true) reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

const retryRun = defineTool({
  name: "retry_run",
  description: "Start a failed or cancelled run again from the beginning, as a new run with the same input.",
  parameters: obj({ run: RUN }),
  replay: "safe",
  async execute({ run }, api, context) {
    const desk = await deskOf(api, context);
    const held = await heldRun(desk, run);
    if (held !== undefined) return held;
    const done = await desk.runs.retry(run as RunId, { by: desk.by }); // retry checks the run
    if (done.result === "not_found") return noRun(run);
    return done.result === "refused" ? refuse(done.message) : answer(`Run ${done.id} is the retry of run ${run}`);
  },
});

const branchRun = defineTool({
  name: "branch_run",
  description:
    "Continue an ended run from one of its operations, as a new run. What completed before that operation is kept and " +
    "not done again; the operation and everything after it runs again.",
  parameters: obj({ run: RUN, from: str({ description: "The key of the operation, as read_run gives it" }) }),
  replay: "safe",
  async execute({ run, from }, api, context) {
    const desk = await deskOf(api, context);
    if (from === "") return refuse("branch_run needs the key of an operation");
    const held = await heldRun(desk, run);
    if (held !== undefined) return held;
    const done = await desk.runs.branch(run as RunId, { from, by: desk.by }); // branch checks the run
    if (done.result === "not_found") return noRun(run);
    return done.result === "refused" ? refuse(done.message) : answer(`Run ${done.id} continues run ${run} from "${from}"`);
  },
});

const listSchedules = defineTool({
  name: "list_schedules",
  description: "List the schedules that start runs by themselves, how often they look for work, and which are paused.",
  parameters: obj({}),
  replay: "safe",
  async execute(_args, api, context) {
    const rows = await (await deskOf(api, context)).schedules.list();
    return answer(rows.length === 0 ? "There are no schedules." : rows.map((row) => JSON.stringify(row)).join("\n"));
  },
});

const pauseSchedule = defineTool({
  name: "pause_schedule",
  description: "Keep a schedule from starting runs until resume_schedule. The runs it started go on.",
  parameters: obj({ name: str() }),
  replay: "safe",
  async execute({ name }, api, context) {
    const { schedules, by } = await deskOf(api, context);
    const { result } = await schedules.pause(name, { by });
    return result === "not_found" ? refuse(`There is no schedule "${name}"`) : answer(`Schedule "${name}" is paused`);
  },
});

const resumeSchedule = defineTool({
  name: "resume_schedule",
  description: "Let a paused schedule start runs again.",
  parameters: obj({ name: str() }),
  replay: "safe",
  async execute({ name }, api, context) {
    const { schedules, by } = await deskOf(api, context);
    if ((await schedules.list()).some((row) => row.name === name && row.peopleOnly === true)) {
      return refuse(`Only a person may resume the schedule "${name}"`);
    }
    const { result } = await schedules.resume(name, { by });
    return result === "not_found" ? refuse(`There is no schedule "${name}"`) : answer(`Schedule "${name}" is not paused any more`);
  },
});

const measureWork = defineTool({
  name: "measure_work",
  description:
    "Figures of the last hours: per workflow the runs begun in that time by status, tokens, cost and average time to " +
    "completion; per agent, model and thinking level the sessions, how their steps ended, tokens, cost and average step time.",
  parameters: obj({ hours: int({ minimum: 1, maximum: 8_760 }) }),
  replay: "safe",
  async execute({ hours }, api, context) {
    const { search } = await deskOf(api, context);
    const { workflows, agents, pending } = await search.summary({ since: Date.now() - hours * 3_600_000 });
    return answer(workLines({ workflows, agents }, pending).join("\n"));
  },
});

const listSettings = defineTool({
  name: "list_settings",
  description:
    "List the settings of this system: the value in force, the default, the last change, and which values agents may set " +
    "how long after a change. Only settings that say so can be changed with change_setting.",
  parameters: obj({}),
  replay: "safe",
  async execute(_args, api, context) {
    const rows = await (await deskOf(api, context)).settings.list();
    return answer(rows.length === 0 ? "There are no settings." : rows.map(settingLine).join("\n"));
  },
});

const changeSetting = defineTool({
  name: "change_setting",
  description:
    "Change a setting. It counts for all later work of the system, and people see the change with your reason. Change one " +
    "thing at a time, and look at measure_setting before you change it again.",
  parameters: obj({
    name: str(),
    current: str({ description: "The value in force as JSON text, as list_settings gave it" }),
    value: str({ description: "The new value as JSON text; a text needs its quotes" }),
    reason: str({ description: "Why, with the figures you decided from" }),
  }),
  replay: "safe",
  async execute(args, api, context) {
    const { settings, by } = await deskOf(api, context);
    const seen = parse(args.current, "current");
    if ("problem" in seen) return refuse(seen.problem);
    const value = parse(args.value, "value");
    if ("problem" in value) return refuse(value.problem);
    return settingAnswer(args.name, await settings.changeAsAgent(args.name, {
      kind: "set", value: value.value, seen: seen.value, reason: args.reason, by, call: api.taskId,
    }));
  },
});

const undoSetting = defineTool({
  name: "undo_setting",
  description: "Take back the last change of a setting, if an agent made it. Do this when measure_setting shows that it did harm.",
  parameters: obj({ name: str(), reason: str() }),
  replay: "safe",
  async execute({ name, reason }, api, context) {
    const { settings, by } = await deskOf(api, context);
    return settingAnswer(name, await settings.changeAsAgent(name, { kind: "undo", reason, by, call: api.taskId }));
  },
});

function settingAnswer(name: string, done: SettingResult): ToolExecutionResult {
  if (done.result === "not_found") return refuse(`There is no setting "${name}"`);
  return done.result === "refused" ? refuse(done.message) : answer(settingLine(done.setting));
}

const measureSetting = defineTool({
  name: "measure_setting",
  description:
    "Compare the work before and after a change of a setting, the last one or the one with the number n. A run begun before " +
    "the change may have done its later steps with the new value, and few runs prove little.",
  parameters: obj({ name: str(), n: opt(int({ minimum: 1 })) }),
  replay: "safe",
  async execute({ name, n }, api, context) {
    const measure = await (await deskOf(api, context)).settings.measure(name, n);
    return measure === undefined ? refuse(`Setting "${name}" has no such change`) : answer(measureText(measure));
  },
});

/** Every management tool. An agent gets exactly the ones its definition lists. */
export const manageTools = {
  listWorkflows,
  listRuns,
  readRun,
  readSession,
  startRun,
  sendEvent,
  pauseRun,
  resumeRun,
  cancelRun,
  retryRun,
  branchRun,
  listSchedules,
  pauseSchedule,
  resumeSchedule,
  measureWork,
  listSettings,
  changeSetting,
  undoSetting,
  measureSetting,
} as const;
