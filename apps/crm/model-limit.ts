// Model usage-limit guard: a usage cap or throttle stops new scheduled starts until the model answers again.
import { randomUUID } from "node:crypto";
import type { AssistantMessage, AssistantMessageEvent, MutableModels, Provider } from "@earendil-works/pi-ai";
import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream,
} from "@earendil-works/pi-ai/utils/event-stream";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { ScheduleDefinition } from "../../src/index.ts";

/** How long a limited model waits between probes. */
const PROBE_EVERY_MS = 15 * 60_000;
/** Room for a short answer, and for a reasoning model's thinking before it. */
const PROBE_MAX_TOKENS = 256;

/**
 * Hard caps, the OpenCode and generic entries of pi-ai's non-retryable limit list (`utils/retry.js`, not exported).
 * The engine never retries these; the guard rewrites them so it does.
 */
const CAP_WORDS = [
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "Monthly usage limit reached",
  "available balance",
  "insufficient_quota",
  "out of budget",
  "quota exceeded",
  "billing",
];
const CAP = new RegExp(CAP_WORDS.join("|"), "i");
/** Throttles: the engine retries these already, but they mean the provider takes no more load right now. */
const THROTTLE = /(?<![a-z0-9])429(?![a-z0-9])|rate.?limit|too many requests/i;

type LimitState =
  | { kind: "open" }
  | { kind: "limited"; since: number; reason: string; probedAt: number; probing: boolean };

/** One guard per process: every agent of the app shares one model account. */
let state: LimitState = { kind: "open" };
let probeTarget: { models: MutableModels; model: ModelRef } | undefined;

/** Wraps the provider of `model` so the guard sees the end of every call, and remembers `model` for the probe. */
export function guardModelLimits(models: MutableModels, model: ModelRef): MutableModels {
  const provider = models.getProvider(model.provider);
  if (provider === undefined) throw new Error(`No provider "${model.provider}" to guard`);
  const guarded: Provider = {
    ...provider,
    stream: (target, context, options) => watch(provider.stream(target, context, options), Date.now()),
    streamSimple: (target, context, options) => watch(provider.streamSimple(target, context, options), Date.now()),
  };
  models.setProvider(guarded);
  probeTarget = { models, model };
  return models;
}

/** Wraps a schedule so it starts nothing while the model is limited; a tick then sends the probe when one is due. */
export function skipWhenLimited(schedule: ScheduleDefinition): ScheduleDefinition {
  return {
    ...schedule,
    poll: (request) => {
      if (state.kind === "open") return schedule.poll(request);
      probe(Date.now());
      return [];
    },
  };
}

/** Passes the events on, and judges the final one; only the final one can change. */
function watch(source: AssistantMessageEventStream, startedAt: number): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  void (async () => {
    try {
      for await (const event of source) out.push(judge(event, startedAt));
    } catch {
      // pi-ai reports a failed call as an error event, so a throw here is a broken stream: it ends below, as a cut
      // connection would, instead of becoming an unhandled rejection that stops the server.
    } finally {
      // Ending after the final event changes nothing; without one it keeps the engine from waiting forever.
      out.end();
    }
  })();
  return out;
}

function judge(event: AssistantMessageEvent, startedAt: number): AssistantMessageEvent {
  if (event.type === "done") {
    answered(startedAt);
    return event;
  }
  if (event.type !== "error" || event.reason !== "error") return event;
  return { ...event, error: limitError(event.error) };
}

/** Marks the model limited on a cap or a throttle, and returns a cap as an error the engine retries. */
function limitError(message: AssistantMessage): AssistantMessage {
  const text = message.errorMessage ?? "";
  if (CAP.test(text)) {
    limited(text);
    // pi-ai's non-retryable list would match the cap names, so they are neutralised; the rest of the text stays.
    const neutral = text.replace(new RegExp(CAP.source, "gi"), "usage-limit");
    const retried = { ...message, errorMessage: `Usage limit reached (rate limit); retrying while new starts wait: ${neutral}` };
    return isRetryableAssistantError(retried) ? retried : message;
  }
  if (THROTTLE.test(text)) limited(text);
  return message;
}

function limited(reason: string): void {
  if (state.kind === "limited") return;
  const now = Date.now();
  state = { kind: "limited", since: now, reason, probedAt: now, probing: false };
  console.warn(`[model-limit] ${new Date(now).toISOString()} limit reached, no new starts: ${reason.slice(0, 300)}`);
}

/** Lifts the limit, but only for a call started after it: an answer already on its way says nothing about it. */
function answered(startedAt: number): void {
  if (state.kind !== "limited" || startedAt <= state.since) return;
  const minutes = Math.round((Date.now() - state.since) / 60_000);
  state = { kind: "open" };
  console.warn(`[model-limit] ${new Date().toISOString()} the model answers again after ${minutes} min, starts resume`);
}

/** Sends one short request when a probe is due; its answer goes through the guarded provider and lifts the limit. */
function probe(now: number): void {
  if (state.kind !== "limited" || state.probing || now - state.probedAt < PROBE_EVERY_MS || probeTarget === undefined) return;
  const { models, model } = probeTarget;
  const target = models.getModel(model.provider, model.modelId);
  if (target === undefined) return;
  state = { ...state, probing: true, probedAt: now };
  const context = { messages: [{ role: "user" as const, content: "Reply with OK.", timestamp: now }] };
  // OpenCode refuses a request without a session id; the engine sends one with every call too.
  void models
    .completeSimple(target, context, { sessionId: randomUUID(), maxTokens: PROBE_MAX_TOKENS })
    .catch(() => undefined)
    .finally(() => {
      if (state.kind === "limited") state = { ...state, probing: false };
    });
}
