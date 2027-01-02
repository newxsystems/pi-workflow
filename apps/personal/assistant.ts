// The personal assistant: a Telegram bot backed by a durable conversation workflow and workspace container.
import { arr, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import {
  defineAgent, defineWorkflow, manageTools, MiniApp, StepFailed, telegram, TelegramMessage,
  type AgentDefinition, type Telegram, type TelegramOptions, type WebhookDefinition, type Workflow,
} from "../../src/index.ts";
import { ASSISTANT_PROMPT, CHAT_ENV } from "./config.ts";
import { assistantIdleHours, assistantMinutes, assistantModel, assistantThinking, assistantTurns } from "./settings.ts";
import { sshExec, sshListServers } from "./ssh/tools.ts";

const Answer = obj({
  text: str({ minLength: 1, description: "Your whole answer: this is what gets posted in Telegram, as a reply to the message" }),
  files: opt(arr(str(), {
    maxItems: 20,
    description: "Paths of files in /workspace to send along, such as a PDF, an image or a video; at most 50 MB each",
  })),
  app: opt(MiniApp),
});

/** A run has a limited number of operations; a reply after this many messages goes on in a new run, with a copy of the session. */
const MAX_MESSAGES = 100;

const variable = (name: string): string => (process.env[name] ?? "").trim();

/** The Telegram user IDs in TELEGRAM_ALLOW, separated by commas. */
function allowed(): number[] {
  const ids = variable("TELEGRAM_ALLOW").split(",").map((id) => id.trim()).filter((id) => id !== "").map(Number);
  if (ids.length === 0) throw new Error("TELEGRAM_ALLOW needs the Telegram user IDs that may use the bot");
  return ids;
}

/** The chat the bot listens in, and where unsolicited workflow messages go (a personal group ID, or your own user ID for DMs). */
function home(): number {
  if (variable("TELEGRAM_HOME") === "") throw new Error("TELEGRAM_HOME needs the ID of the chat");
  return Number(variable("TELEGRAM_HOME"));
}

export type Assistant = {
  workflows: Workflow[];
  agents: AgentDefinition[];
  webhooks: WebhookDefinition[];
  bot?: Telegram;
};

/** Nothing without TELEGRAM_BOT_TOKEN; with it the other Telegram variables are required too. */
export function assistant(): Assistant {
  if (variable("TELEGRAM_BOT_TOKEN") === "") return { workflows: [], agents: [], webhooks: [] };
  if (variable("TELEGRAM_WEBHOOK_SECRET") === "") throw new Error("TELEGRAM_WEBHOOK_SECRET is required with TELEGRAM_BOT_TOKEN");

  const chat = defineWorkflow({
    name: "assistant-chat",
    description: "One conversation with the personal assistant in Telegram",
    version: 1,
    input: TelegramMessage,
    // Only a message in Telegram starts one.
    peopleOnly: true,
    async run(ctx, message) {
      let prompt = message.text;
      for (let n = 1; ; n++) {
        const last = n === MAX_MESSAGES;
        const limits = await ctx.step(`limits-${n}`, () => ({
          timeoutMs: assistantMinutes.get() * 60_000,
          idleMs: assistantIdleHours.get() * 60 * 60_000,
        }));
        let answer: Static<typeof Answer>;
        try {
          answer = await ctx.agent(`answer-${n}`, {
            agent: message.agent ?? "assistant",
            session: "chat",
            prompt,
            schema: Answer,
            files: "files",
            miniApp: "app",
            environment: CHAT_ENV,
            timeoutMs: limits.timeoutMs,
            listens: !last,
            ...(message.session === undefined ? {} : { continues: message.session }),
          });
        } catch (error) {
          if (!(error instanceof StepFailed)) throw error;
          // Without this the person would wait for an answer that never comes. The conversation goes on with their next message.
          answer = { text: `I could not finish this (run ${ctx.runId}): ${error.message}`.slice(0, 1_000) };
          if (n === 1 && message.session !== undefined) {
            // The copy of the older session may not exist, and replies to that one would wait for it as long as this run is open.
            await ctx.send("failed", { via: bot, text: answer.text, session: "chat" });
            throw error;
          }
        }
        const { text, files = [], app } = answer;
        try {
          await ctx.send(`reply-${n}`, {
            via: bot, text, session: "chat",
            files: { from: CHAT_ENV, paths: files },
            ...(app === undefined ? {} : { miniApp: { from: CHAT_ENV, ...app } }),
          });
        } catch (error) {
          if (!(error instanceof StepFailed)) throw error;
          // The page is stored before the text goes out, so without it the person has not read the answer yet.
          const unread = error.key === `reply-${n}:app` ? `${text}\n\n` : "";
          const problem = `I could not send ${files.length === 0 && app === undefined ? "my answer" : "everything"} (run ${ctx.runId}): ${error.message}`;
          await ctx.send(`unsent-${n}`, { via: bot, text: unread + problem.slice(0, 1_000), session: "chat" });
        }
        if (last) return { messages: n };
        const next = await ctx.nextMessage(`message-${n + 1}`, { session: "chat", timeoutMs: limits.idleMs });
        if (next.kind === "expired") return { messages: n };
        // From here on the run answers this message.
        ctx.tag(next.value.tags);
        prompt = next.value.text;
      }
    },
  });

  const options: TelegramOptions = {
    path: "/hooks/telegram",
    token: () => variable("TELEGRAM_BOT_TOKEN"),
    secret: () => variable("TELEGRAM_WEBHOOK_SECRET"),
    allow: allowed(),
    home: home(),
    onlyHome: true,
    onMention: chat,
    // Another Bot API server, for a local check.
    ...(variable("TELEGRAM_API") === "" ? {} : { api: variable("TELEGRAM_API") }),
  };
  const bot: Telegram = telegram(options);

  const agent = defineAgent({
    name: "assistant",
    description: "Personal assistant in Telegram with a workspace container and run management tools",
    model: assistantModel,
    thinking: assistantThinking,
    instructions: ASSISTANT_PROMPT,
    tools: [
      manageTools.listWorkflows, manageTools.listRuns, manageTools.readRun, manageTools.readSession,
      manageTools.startRun, manageTools.sendEvent,
      manageTools.pauseRun, manageTools.resumeRun, manageTools.cancelRun, manageTools.retryRun,
      manageTools.listSchedules, manageTools.pauseSchedule, manageTools.resumeSchedule,
      manageTools.listSettings, manageTools.changeSetting, manageTools.undoSetting, manageTools.measureSetting, manageTools.measureWork,
      sshListServers, sshExec,
      bot.sendMessage, bot.ask,
    ],
    environmentTools: ["read", "write", "edit", "bash"],
    mcp: { google_calendar: "*" },
    // Only what reads: a page calls these without the agent.
    miniAppTools: [
      manageTools.listWorkflows, manageTools.listRuns, manageTools.readRun, manageTools.readSession,
      manageTools.listSchedules, manageTools.listSettings, manageTools.measureSetting, manageTools.measureWork,
      sshListServers,
    ],
    reminders: true,
    maxTurns: assistantTurns,
  });

  return {
    workflows: [chat],
    agents: [agent],
    webhooks: [bot.webhook, ...bot.appWebhooks],
    bot,
  };
}
