// The supervisor: an agent in a Telegram group that looks after this app's runs, schedules and settings.
import { obj, str } from "@earendil-works/pi-schema";
import {
  defineAgent, defineWorkflow, manageTools, StepFailed, telegram, TelegramMessage,
  type AgentDefinition, type Telegram, type WebhookDefinition, type Workflow,
} from "../../src/index.ts";
import { SUPERVISOR_PROMPT } from "./config.ts";
import { supervisorMinutes, supervisorModel, supervisorThinking, supervisorTurns } from "./settings.ts";
import { findLeads, readLead } from "./supervisor-tools.ts";

const Answer = obj({ text: str({ description: "Your whole answer: this is what gets posted in Telegram, as a reply to the message" }) });

const variable = (name: string): string => (process.env[name] ?? "").trim();

/** The Telegram user IDs in TELEGRAM_ALLOW, separated by commas. */
function allowed(): number[] {
  const ids = variable("TELEGRAM_ALLOW").split(",").map((id) => id.trim()).filter((id) => id !== "").map(Number);
  if (ids.length === 0) throw new Error("TELEGRAM_ALLOW needs the Telegram user IDs that may use the bot");
  return ids;
}

/** The chat for what nobody asked for in Telegram: the group. */
function home(): number {
  if (variable("TELEGRAM_HOME") === "") throw new Error("TELEGRAM_HOME needs the ID of the group");
  return Number(variable("TELEGRAM_HOME"));
}

export type Supervisor = { workflows: Workflow[]; agents: AgentDefinition[]; webhooks: WebhookDefinition[] };

/** Nothing without TELEGRAM_BOT_TOKEN; with it the other variables must be there too. */
export function supervisor(): Supervisor {
  if (variable("TELEGRAM_BOT_TOKEN") === "") return { workflows: [], agents: [], webhooks: [] };
  if (variable("TELEGRAM_WEBHOOK_SECRET") === "") throw new Error("TELEGRAM_WEBHOOK_SECRET is required with TELEGRAM_BOT_TOKEN");

  const chat = defineWorkflow({
    name: "supervisor-chat",
    description: "One question to the supervisor in Telegram, and its answer",
    version: 1,
    input: TelegramMessage,
    // Only a message in Telegram starts one.
    peopleOnly: true,
    async run(ctx, message) {
      const timeoutMs = await ctx.step("time-limit", () => supervisorMinutes.get() * 60_000);
      let text: string;
      try {
        const answer = await ctx.agent("answer", {
          agent: message.agent ?? "supervisor",
          session: "chat",
          prompt: message.text,
          schema: Answer,
          timeoutMs,
          ...(message.session === undefined ? {} : { continues: message.session }),
        });
        text = answer.text;
      } catch (error) {
        if (!(error instanceof StepFailed)) throw error;
        // Without this the person would wait for an answer that never comes.
        await ctx.send("failed", { via: bot, text: `I could not finish this (run ${ctx.runId}): ${error.message}`.slice(0, 1_000) });
        throw error;
      }
      await ctx.send("reply", { via: bot, text, session: "chat" });
      return text;
    },
  });
  const bot: Telegram = telegram({
    path: "/hooks/telegram",
    token: () => variable("TELEGRAM_BOT_TOKEN"),
    secret: () => variable("TELEGRAM_WEBHOOK_SECRET"),
    allow: allowed(),
    home: home(),
    onMention: chat,
    // Another Bot API server, for a local check.
    ...(variable("TELEGRAM_API") === "" ? {} : { api: variable("TELEGRAM_API") }),
  });
  const agent = defineAgent({
    name: "supervisor",
    description: "Looks after the runs, schedules and settings of this app",
    model: supervisorModel,
    thinking: supervisorThinking,
    instructions: SUPERVISOR_PROMPT,
    // No start_run: a lead started past its schedule could be researched twice at once.
    tools: [
      manageTools.listRuns, manageTools.readRun, manageTools.readSession,
      manageTools.pauseRun, manageTools.resumeRun, manageTools.cancelRun, manageTools.retryRun,
      manageTools.listSchedules, manageTools.pauseSchedule, manageTools.resumeSchedule,
      manageTools.listSettings, manageTools.changeSetting, manageTools.undoSetting, manageTools.measureSetting, manageTools.measureWork,
      findLeads, readLead, bot.sendMessage, bot.ask,
    ],
    maxTurns: supervisorTurns,
  });
  return { workflows: [chat], agents: [agent], webhooks: [bot.webhook] };
}
