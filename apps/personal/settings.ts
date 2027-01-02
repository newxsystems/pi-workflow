// The personal app's settings: changed while the host runs via CLI or HTTP. Environment variables provide defaults.
import "./env.ts";
import { arr, int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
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

/** One allowlisted SSH server; host and user cannot start with "-" so they can never be parsed as ssh flags. */
export const SshServer = obj({
  name: str({ minLength: 1, maxLength: 40, pattern: "^[a-z0-9][a-z0-9._-]*$" }),
  host: str({ minLength: 1, maxLength: 253, pattern: "^[a-zA-Z0-9:][a-zA-Z0-9._:-]*$" }),
  user: str({ minLength: 1, maxLength: 64, pattern: "^[a-zA-Z0-9_][a-zA-Z0-9._-]*$" }),
  port: opt(int({ minimum: 1, maximum: 65_535 })),
  description: opt(str({ maxLength: 200 })),
});
export type SshServer = Static<typeof SshServer>;

export const sshServers = defineSetting({
  name: "ssh.servers",
  description: "Allowlisted servers the assistant may SSH into (people-only; JSON array of {name, host, user, port?, description?})",
  schema: arr(SshServer, { maxItems: 50 }),
  default: envJson<SshServer[]>("SSH_SERVERS", []),
});

export const SETTINGS: readonly Setting[] = [
  assistantModel,
  assistantThinking,
  assistantTurns,
  assistantMinutes,
  assistantIdleHours,
  sshServers,
];

function env(name: string, fallback: string): string {
  return (process.env[name] ?? "").trim() || fallback;
}

function envJson<T>(name: string, fallback: T): T {
  const raw = (process.env[name] ?? "").trim();
  if (raw === "") return fallback;
  return JSON.parse(raw) as T; // validated against the setting schema when the host opens
}
