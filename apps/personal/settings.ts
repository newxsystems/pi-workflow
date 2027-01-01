// The personal app's settings: changed while the host runs via CLI or HTTP. Environment variables provide defaults.
import "./env.ts";
import { int, str } from "@earendil-works/pi-schema";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { defineSetting, ThinkingLevel, type Setting } from "../../src/index.ts";

const DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash";

function count(name: string, description: string, fallback: number, max: number): Setting<number> {
  return defineSetting({ name, description, schema: int({ minimum: 1, maximum: max }), default: fallback });
}

export const assistantModel = defineSetting({
  name: "assistant.model",
  description: "The model of the personal assistant, as provider/model",
  schema: str({ pattern: "^[^/]+/.+$" }),
  default: env("ASSISTANT_MODEL", DEFAULT_MODEL),
});

/** The core checks the level when the host opens, so a wrong value in the environment stops startup early. */
export const assistantThinking = defineSetting({
  name: "assistant.thinking",
  description: "How hard the personal assistant thinks",
  schema: ThinkingLevel,
  default: env("ASSISTANT_THINKING", "medium") as ModelThinkingLevel, // checked against ThinkingLevel when the host opens
});

export const assistantTurns = count("assistant.turns", "The most turns the personal assistant may take for one message", 40, 2_000);
export const assistantMinutes = count("assistant.minutes", "The most minutes the personal assistant may work on one message", 15, 24 * 60);
export const assistantIdleHours = count(
  "assistant.idle-hours", "Hours without a message after which a conversation's run ends; a later reply goes on in a new one", 24, 7 * 24,
);

export const SETTINGS: readonly Setting[] = [
  assistantModel,
  assistantThinking,
  assistantTurns,
  assistantMinutes,
  assistantIdleHours,
];

function env(name: string, fallback: string): string {
  return (process.env[name] ?? "").trim() || fallback;
}
