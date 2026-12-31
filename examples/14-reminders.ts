// Example 14: reminders an agent sets for itself. A workflow returns while its run waits for the reminder; the
// reminder turn wakes in the same session, uses an email tool, and the run then completes with the workflow's result.
import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent,
  defineTool,
  defineWorkflow,
  openHost,
  serveHttp,
  type Host,
  type HttpServer,
  type RunId,
  type RunInfo,
  type Runs,
  type SessionInfo,
} from "../src/index.ts";

const Text = obj({ text: str() });
const TOKEN = "example-14-token";
const runCli = promisify(execFile);
const dataDir = join(import.meta.dirname, "..", "data");
const database = join(dataDir, "example-14.sqlite");

/** Every email the reminder turns send; the reminder turn must reach a host tool of its session. */
const emails: { to: string; body: string }[] = [];
const sendEmail = defineTool({
  name: "send_email",
  description: "Send an email, standing in for the real tool of a workflow host.",
  parameters: obj({ to: str(), body: str() }),
  async execute(args) {
    emails.push({ to: args.to, body: args.body });
    return { output: [{ type: "text", text: `sent to ${args.to}` }] };
  },
});

const assistant = defineAgent({
  name: "assistant",
  instructions: "You are the example agent. Answer through the finish tool.",
  tools: [sendEmail],
  reminders: true,
});

const plain = defineAgent({
  name: "plain",
  instructions: "You are an agent without reminders. Answer through the finish tool.",
  tools: [],
});

const basic = defineWorkflow({
  name: "reminder-basic",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const triage = await ctx.agent("triage", {
      agent: "assistant",
      session: "main",
      prompt: "[set] triage this request and finish",
      schema: Text,
    });
    // The workflow returns at once; the run keeps waiting until the reminder turn ends.
    return { text: `workflow returned after ${triage.text}` };
  },
});

const busy = defineWorkflow({
  name: "reminder-busy",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const work = await ctx.agent("work", {
      agent: "assistant",
      session: "busy",
      prompt: "[busy-work] set a reminder, then keep working",
      schema: Text,
    });
    // A second step on the same session: the reminder that became due during work goes first.
    const after = await ctx.agent("after", {
      agent: "assistant",
      session: "busy",
      prompt: "[after] continue in the same session",
      schema: Text,
    });
    return { text: `${work.text} then ${after.text}` };
  },
});

const cancel = defineWorkflow({
  name: "reminder-cancel",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const answer = await ctx.agent("cancel", {
      agent: "assistant",
      session: "cancel",
      prompt: "[cancel] set a reminder and cancel it",
      schema: Text,
    });
    return { text: answer.text };
  },
});

const invalid = defineWorkflow({
  name: "reminder-invalid",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const answer = await ctx.agent("invalid", {
      agent: "assistant",
      session: "invalid",
      prompt: "[invalid] send a bad reminder, then a good one",
      schema: Text,
    });
    return { text: answer.text };
  },
});

const reopen = defineWorkflow({
  name: "reminder-reopen",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const answer = await ctx.agent("reopen", {
      agent: "assistant",
      session: "reopen",
      prompt: "[reopen] set a reminder, then let the host close",
      schema: Text,
    });
    return { text: answer.text };
  },
});

const during = defineWorkflow({
  name: "reminder-during",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const answer = await ctx.agent("during", {
      agent: "assistant",
      session: "during",
      prompt: "[during] set a reminder, then wait for a person",
      schema: Text,
    });
    const person = await ctx.waitFor("person", { timeoutMs: 60_000 });
    return { text: answer.text, person: person.kind };
  },
});

const hold = defineWorkflow({
  name: "reminder-hold",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const answer = await ctx.agent("hold", {
      agent: "assistant",
      session: "hold",
      prompt: "[hold] set a reminder, then wait for a person",
      schema: Text,
    });
    await ctx.waitFor("person", { timeoutMs: 60_000 });
    return { text: answer.text };
  },
});

const plainness = defineWorkflow({
  name: "reminder-plain",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const answer = await ctx.agent("plain", {
      agent: "plain",
      session: "plain",
      prompt: "[plain] try to set a reminder",
      schema: Text,
    });
    return { text: answer.text };
  },
});

const probe = defineWorkflow({
  name: "reminder-probe",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx) {
    const answer = await ctx.agent("probe", {
      agent: "plain",
      session: "probe",
      prompt: "[probe] take a slot",
      schema: Text,
    });
    return { text: answer.text };
  },
});

console.log("Example 14: reminders an agent sets for itself");

await mkdir(dataDir, { recursive: true });
await cleanup(database);

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);

/** What the scripted model saw and did, for the checks below. */
const seen = {
  reminderSeesEarlierTurn: false,
  busyFinished: false,
  busyTurnSawFinished: undefined as boolean | undefined,
  busyTurnDone: false,
  afterSawBusyTurn: false,
  cancelPrompts: 0,
  invalidProblem: "",
  reopenTurns: 0,
  duringTurns: 0,
  plainRefusal: "",
  probeTurns: 0,
};

const responses: FauxResponseStep[] = Array.from({ length: 300 }, () => async (context: TranscriptContext) => {
  const prompt = lastUserText(context);
  const last = context.messages.at(-1);
  const tool = last?.role === "toolResult" ? last : undefined;
  await delay(10);

  if (prompt.startsWith("Reminder you set at ")) {
    // The reminder turn: it must be in the session that saw the workflow's earlier turns.
    if (prompt.includes("[set]")) {
      seen.reminderSeesEarlierTurn = context.messages.some(
        (message) => message.role === "user" && contentText(message.content).includes("[set]"),
      );
      if (tool?.toolName === "send_email") return finish({ summary: "emailed Amir" });
      return call("send_email", { to: "amir", body: prompt });
    }
    if (prompt.includes("busy-note")) {
      if (seen.busyTurnSawFinished === undefined) seen.busyTurnSawFinished = seen.busyFinished;
      seen.busyTurnDone = true;
      return finish({ summary: "busy reminder handled" });
    }
    if (prompt.includes("cancel-note")) {
      seen.cancelPrompts++;
      return finish({ summary: "a cancelled reminder fired" });
    }
    if (prompt.includes("reopen-note")) {
      seen.reopenTurns++;
      return finish({ summary: "reminder after reopen handled" });
    }
    if (prompt.includes("during-note")) {
      seen.duringTurns++;
      return finish({ summary: "reminder handled while the workflow waited" });
    }
    if (prompt.includes("hold-note")) {
      return finish({ summary: "a cancelled run fired a reminder" });
    }
    return finish({ summary: "reminder handled" });
  }

  if (prompt.includes("[set]")) {
    if (tool?.toolName === "remind") {
      if (tool.isError === true) throw new Error(`The reminder was refused: ${contentText(tool.content)}`);
      return finish({ text: "set" });
    }
    return call("remind", { inSeconds: 4, note: "email Amir about the invoice [set]" });
  }

  if (prompt.includes("[busy-work]")) {
    if (tool?.toolName === "remind") {
      // Keep the step live past the reminder's due time, so the turn has to wait for it.
      await delay(2_500);
      seen.busyFinished = true;
      return finish({ text: "worked" });
    }
    return call("remind", { inSeconds: 1, note: "busy-note" });
  }

  if (prompt.includes("[after]")) {
    seen.afterSawBusyTurn = seen.busyTurnDone;
    return finish({ text: "after" });
  }

  if (prompt.includes("[cancel]")) {
    if (tool?.toolName === "remind") {
      if (tool.isError === true) throw new Error(`The reminder was refused: ${contentText(tool.content)}`);
      return call("cancel_reminder", { reminderId: reminderIdOf(contentText(tool.content)) });
    }
    if (tool?.toolName === "cancel_reminder") {
      if (tool.isError === true) throw new Error(`The cancel was refused: ${contentText(tool.content)}`);
      return finish({ text: "cancelled" });
    }
    return call("remind", { inSeconds: 2, note: "cancel-note" });
  }

  if (prompt.includes("[invalid]")) {
    if (tool?.toolName === "remind") {
      const text = contentText(tool.content);
      if (tool.isError === true) {
        if (seen.invalidProblem === "") {
          seen.invalidProblem = text;
          // The corrected call uses `at`, an ISO time with an offset, rather than inSeconds.
          return call("remind", {
            at: new Date(Date.now() + 2_000).toISOString(),
            note: "valid after correction",
          });
        }
        throw new Error(`The corrected reminder was refused too: ${text}`);
      }
      return call("cancel_reminder", { reminderId: reminderIdOf(text) });
    }
    if (tool?.toolName === "cancel_reminder") {
      if (tool.isError === true) throw new Error(`The cancel was refused: ${contentText(tool.content)}`);
      return finish({ text: "corrected" });
    }
    // Both fields at once and a zero delay: the tool must answer with an error, not fail the step.
    return call("remind", { inSeconds: 0, at: "2026-12-01T09:00:00Z", note: "" });
  }

  if (prompt.includes("[reopen]")) {
    if (tool?.toolName === "remind") {
      if (tool.isError === true) throw new Error(`The reminder was refused: ${contentText(tool.content)}`);
      return finish({ text: "will fire after reopen" });
    }
    return call("remind", { inSeconds: 2, note: "reopen-note" });
  }

  if (prompt.includes("[during]")) {
    if (tool?.toolName === "remind") {
      if (tool.isError === true) throw new Error(`The reminder was refused: ${contentText(tool.content)}`);
      return finish({ text: "waiting for a person" });
    }
    return call("remind", { inSeconds: 2, note: "during-note" });
  }

  if (prompt.includes("[hold]")) {
    if (tool?.toolName === "remind") {
      if (tool.isError === true) throw new Error(`The reminder was refused: ${contentText(tool.content)}`);
      return finish({ text: "waiting for a person" });
    }
    return call("remind", { inSeconds: 10, note: "hold-note" });
  }

  if (prompt.includes("[plain]")) {
    if (tool?.toolName === "remind") {
      seen.plainRefusal = contentText(tool.content);
      return finish({ text: "refused" });
    }
    return call("remind", { inSeconds: 2, note: "plain-note" });
  }

  if (prompt.includes("[probe]")) {
    seen.probeTurns++;
    return finish({ text: "probed" });
  }

  return finish({ text: "done" });
});
faux.setResponses(responses);

const workflows = [basic, busy, cancel, invalid, reopen, during, hold, plainness, probe];
const opened = (): Promise<Host> =>
  openHost({
    database,
    workflows,
    agents: [assistant, plain],
    models,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 1 },
    onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
  });

let host = await opened();
let api: HttpServer | undefined;
try {
  // 1. Set a reminder, finish, and let the workflow return. The run waits with no slot; then the reminder fires.
  const first = await host.runs.start(basic, "basic", { id: "basic" });
  await until("the basic run to wait for its reminder", async () => {
    const run = await host.runs.get(first.id);
    if (run?.status !== "waiting") return undefined;
    const tree = await host.runs.execution(first.id);
    const operations = tree?.runs[0]?.operations ?? [];
    const triage = operations.find((operation) => operation.key === "triage");
    const wait = operations.find(
      (operation) => operation.key.startsWith("wf:reminder:") && operation.key.endsWith(":wait"),
    );
    return triage?.status === "completed" && wait !== undefined ? run : undefined;
  });
  console.log(`run ${first.id} waits for its reminder and holds no slot`);

  // A probe with the only slot proves the waiting run holds none.
  const probed = await host.runs.start(probe, "probe", { id: "probe" });
  await completed(host.runs, probed.id, "the probe run");
  console.log(`probe ${probed.id} completed while run ${first.id} waited`);

  const finished = await completed(host.runs, first.id, "the basic run");
  console.log(`run ${finished.id} completed with ${JSON.stringify(finished.result)}`);
  if (finished.result === undefined || JSON.stringify(finished.result) !== '{"text":"workflow returned after set"}') {
    throw new Error(`The run did not complete with the workflow's result: ${JSON.stringify(finished.result)}`);
  }
  if (emails.length !== 1) throw new Error(`The reminder turn sent ${emails.length} emails, not one`);
  if (!seen.reminderSeesEarlierTurn) throw new Error("The reminder turn did not see the earlier turn of its session");
  const basicTree = await host.runs.execution(first.id);
  const basicRun = basicTree?.runs[0];
  if (basicRun === undefined) throw new Error("The basic execution has no run");
  const reminder = basicRun.reminders[0];
  if (reminder === undefined || reminder.status !== "fired" || reminder.turn === null) {
    throw new Error(`The reminder was not recorded as fired: ${JSON.stringify(basicRun.reminders)}`);
  }
  if (reminder.setBy !== "triage") throw new Error(`The reminder names set-by=${reminder.setBy}, not triage`);
  const turn = basicRun.operations.find((operation) => operation.key === reminder.turn);
  if (turn?.kind !== "agent" || turn.session !== "main") {
    throw new Error(`The reminder turn is not an agent turn of session main: ${JSON.stringify(turn)}`);
  }
  const basicSession = await oneSession(host.runs, first.id);
  const transcript = await host.runs.transcript(basicSession.conversationId, { limit: 100 });
  if (!JSON.stringify(transcript.entries).includes("Reminder you set at ")) {
    throw new Error("The session transcript does not hold the reminder turn");
  }
  console.log(
    `reminder ${reminder.id} fired as ${reminder.turn} in session ${String(turn.session)}; ` +
      `session tools=[${basicSession.tools.join(", ")}]`,
  );
  for (const name of ["remind", "cancel_reminder", "list_reminders"]) {
    if (!basicSession.tools.includes(name)) throw new Error(`The reminders agent was not offered ${name}`);
  }
  const basicOps = basicRun.operations.map((operation) => `${operation.key}:${operation.status}`).join(", ");
  console.log(`operations: ${basicOps}`);

  // 2. A reminder that fires while the workflow still uses its session waits for that step.
  const busyRun = await host.runs.start(busy, "busy", { id: "busy" });
  await completed(host.runs, busyRun.id, "the busy run");
  if (seen.busyTurnSawFinished !== true) {
    throw new Error("The reminder turn ran before the workflow's step on the same session ended");
  }
  const busyTree = await host.runs.execution(busyRun.id);
  const busyOperations = busyTree?.runs[0]?.operations ?? [];
  const work = busyOperations.find((operation) => operation.key === "work");
  const busyTurn = busyOperations.find((operation) => operation.key.startsWith("wf:reminder:") && !operation.key.endsWith(":wait"));
  const after = busyOperations.find((operation) => operation.key === "after");
  if (
    work === undefined ||
    busyTurn === undefined ||
    after === undefined ||
    work.endedAt === null ||
    busyTurn.startedAt === null ||
    after.startedAt === null
  ) {
    throw new Error("The busy execution lacks its two steps or its reminder turn");
  }
  if (busyTurn.startedAt < work.endedAt) {
    throw new Error(`The reminder turn started at ${busyTurn.startedAt}, before the step ended at ${work.endedAt}`);
  }
  if (!seen.afterSawBusyTurn || after.startedAt < busyTurn.startedAt) {
    throw new Error("The next workflow step of the session ran before the reminder turn that was already due");
  }
  console.log(
    `reminder turn ${busyTurn.key} started after step work at ${work.endedAt} and before step after at ${after.startedAt}`,
  );

  // 3. cancel_reminder before the due time: the run completes, and no reminder turn ever appears.
  const cancelRun = await host.runs.start(cancel, "cancel", { id: "cancel" });
  const cancelled = await completed(host.runs, cancelRun.id, "the cancel run");
  const cancelTree = await host.runs.execution(cancelRun.id);
  const cancelReminders = cancelTree?.runs[0]?.reminders ?? [];
  if (cancelReminders.length !== 1 || cancelReminders[0]?.status !== "cancelled") {
    throw new Error(`The cancelled reminder is not recorded as cancelled: ${JSON.stringify(cancelReminders)}`);
  }
  if ((cancelTree?.runs[0]?.operations ?? []).some((operation) => operation.key.startsWith("wf:reminder:") && !operation.key.endsWith(":wait"))) {
    throw new Error("A cancelled reminder still started a reminder turn");
  }
  if (seen.cancelPrompts !== 0) throw new Error("A cancelled reminder woke its agent");
  console.log(`run ${cancelled.id} completed; reminder ${cancelReminders[0]?.id} was cancelled before its due time`);

  // 4. Invalid arguments are a tool error the model corrects in the same step.
  const invalidRun = await host.runs.start(invalid, "invalid", { id: "invalid" });
  await completed(host.runs, invalidRun.id, "the invalid run");
  if (seen.invalidProblem === "") throw new Error("The invalid remind call was not answered with a tool error");
  console.log(`invalid args answered: ${seen.invalidProblem}`);
  const invalidTree = await host.runs.execution(invalidRun.id);
  const invalidReminders = invalidTree?.runs[0]?.reminders ?? [];
  if (invalidReminders.length !== 1 || invalidReminders[0]?.status !== "cancelled") {
    throw new Error(`The corrected reminder is not the one record and not cancelled: ${JSON.stringify(invalidReminders)}`);
  }
  console.log(`the corrected call stored reminder ${invalidReminders[0]?.id}`);

  // 5. The host closes and opens while a reminder is pending; it fires after the reopen.
  const reopenRun = await host.runs.start(reopen, "reopen", { id: "reopen" });
  await until("the reopen run to wait for its reminder", async () => {
    const run = await host.runs.get(reopenRun.id);
    if (run?.status !== "waiting") return undefined;
    const tree = await host.runs.execution(reopenRun.id);
    const wait = (tree?.runs[0]?.operations ?? []).find(
      (operation) => operation.key.startsWith("wf:reminder:") && operation.key.endsWith(":wait"),
    );
    return wait === undefined ? undefined : run;
  });
  await host.close();
  console.log("host closed while the reminder was pending");
  await delay(2_500);
  host = await opened();
  const reopened = await completed(host.runs, reopenRun.id, "the reopened run");
  if (seen.reopenTurns !== 1) throw new Error(`The reminder fired ${seen.reopenTurns} times after the reopen`);
  console.log(`run ${reopened.id} completed after the reopen; the reminder fired once`);

  // 6. A reminder fires while the workflow still waits on another operation of the same run.
  const duringRun = await host.runs.start(during, "during", { id: "during" });
  await until("the reminder to fire while the workflow waits", async () => {
    const tree = await host.runs.execution(duringRun.id);
    const operations = tree?.runs[0]?.operations ?? [];
    const turn = operations.find(
      (operation) => operation.key.startsWith("wf:reminder:") && !operation.key.endsWith(":wait"),
    );
    const person = operations.find((operation) => operation.key === "person");
    return turn !== undefined && person !== undefined && seen.duringTurns === 1 ? tree : undefined;
  });
  const waitingDuring = await until("the during run to wait again", async () => {
    const run = await host.runs.get(duringRun.id);
    return run?.status === "waiting" ? run : undefined;
  });
  const duringTree = await host.runs.execution(duringRun.id);
  if (duringTree?.runs[0]?.reminders[0]?.status !== "fired") {
    throw new Error(`The reminder fired while the workflow waited is not recorded as fired`);
  }
  console.log(`run ${duringRun.id} woke for its reminder while it waited on "person" and went back to waiting`);
  await host.runs.cancel(duringRun.id);
  const afterDuringCancel = await host.runs.execution(duringRun.id);
  if (afterDuringCancel?.runs[0]?.reminders[0]?.status !== "fired") {
    throw new Error("Cancelling the run changed a reminder that already fired");
  }

  // 7. A cancelled run cancels its pending reminders and starts no reminder turn.
  const holdRun = await host.runs.start(hold, "hold", { id: "hold" });
  await until("the hold run to wait for its person", async () => {
    const run = await host.runs.get(holdRun.id);
    if (run?.status !== "waiting") return undefined;
    const tree = await host.runs.execution(holdRun.id);
    return (tree?.runs[0]?.operations ?? []).some((operation) => operation.key === "person") ? run : undefined;
  });
  const cancelledRun = await host.runs.cancel(holdRun.id);
  if (cancelledRun !== "cancelled") throw new Error(`The hold run reads ${String(cancelledRun)} after cancel`);
  const holdTree = await host.runs.execution(holdRun.id);
  const holdReminders = holdTree?.runs[0]?.reminders ?? [];
  if (holdReminders.length !== 1 || holdReminders[0]?.status !== "cancelled") {
    throw new Error(`A cancelled run left its reminder pending: ${JSON.stringify(holdReminders)}`);
  }
  console.log(`cancelled run ${holdRun.id} left reminder ${holdReminders[0]?.id} cancelled`);

  // 8. An agent without reminders: true is not offered the three tools.
  const plainRun = await host.runs.start(plainness, "plain", { id: "plain" });
  await completed(host.runs, plainRun.id, "the plain run");
  const plainSession = await oneSession(host.runs, plainRun.id);
  for (const name of ["remind", "cancel_reminder", "list_reminders"]) {
    if (plainSession.tools.includes(name)) throw new Error(`An agent without reminders was offered ${name}`);
  }
  console.log(`plain agent tools=[${plainSession.tools.join(", ")}]; refusal: ${seen.plainRefusal}`);

  // 9. What `show` prints for the basic run.
  api = await serveHttp(host, { port: 0, token: TOKEN });
  const shown = await showExecution(api, first.id);
  console.log(`show ${first.id}:\n${shown}`);
  for (const expected of [
    `reminder ${reminder.id} fired`,
    `due=${new Date(reminder.dueAt).toISOString()}`,
    "set-by=triage",
    `turn=${reminder.turn}`,
  ]) {
    if (!shown.includes(expected)) throw new Error(`show of the basic run lacks "${expected}"`);
  }
} finally {
  if (api !== undefined) await api.close();
  await host.close();
  await cleanup(database);
}

function call(name: string, args: Record<string, string | number>) {
  return fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
}

function finish(value: Record<string, string>) {
  return fauxAssistantMessage(fauxToolCall("finish", { value }), { stopReason: "toolUse" });
}

/** The reminder id from remind's JSON answer text. */
function reminderIdOf(text: string): string {
  const match = /"reminderId":"([^"]+)"/.exec(text);
  if (match?.[1] === undefined) throw new Error(`remind answered without a reminderId: ${text}`);
  return match[1];
}

function lastUserText(context: TranscriptContext): string {
  const users = context.messages.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last === undefined ? "" : contentText(last.content);
}

/** The single session of one run. */
async function oneSession(runs: Runs, id: RunId): Promise<SessionInfo> {
  const sessions = await runs.sessions(id);
  const session = sessions?.groups[0]?.sessions[0];
  if (session === undefined) throw new Error(`Run ${id} has no session`);
  return session;
}

/** The `show` output of one execution, through the command line against the running host. */
async function showExecution(server: HttpServer, id: RunId): Promise<string> {
  const cli = join(import.meta.dirname, "..", "src", "cli.ts");
  const { stdout } = await runCli(process.execPath, [cli, "show", String(id), "--url", server.url], {
    env: { ...process.env, PI_WORKFLOWS_TOKEN: TOKEN },
  });
  return stdout.trimEnd();
}

async function completed(runs: Runs, id: RunId, what: string): Promise<RunInfo> {
  return until(`${what} completion`, async () => {
    const run = await runs.get(id);
    if (run?.status === "failed") throw new Error(`${what} failed: ${run.error ?? "no error"}`);
    if (run?.status === "cancelled") throw new Error(`${what} was cancelled`);
    return run?.status === "completed" ? run : undefined;
  });
}

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 30_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

async function cleanup(path: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${path}${suffix}`, { force: true });
  }
}
