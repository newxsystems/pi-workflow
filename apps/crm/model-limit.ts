// Model usage-limit guard: a usage cap or throttle stops new scheduled starts until the model answers again.
import { randomUUID } from "node:crypto";
import type { AssistantMessage, AssistantMessageEvent, MutableModels, Provider } from "@earendil-works/pi-ai";
import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream,
} from "@earendil-works/pi-ai/utils/event-stream";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import type { ModelRef } from "@earendil-works/pi-durable";
import { modelOf, type ScheduleDefinition } from "../../src/index.ts";
import { limitCheckMinutes, researchModel, WORK_MODELS } from "./settings.ts";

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
  | { kind: "limited"; model: ModelRef; since: number; reason: string; probedAt: number; probing: boolean };

/** One guard per process: every agent of the app shares one model account. */
let state: LimitState = { kind: "open" };
let guardedModels: MutableModels | undefined;

/** Wraps every provider, because settings can name any of them, so the guard sees the end of every call. */
export function guardModelLimits(models: MutableModels): MutableModels {
  for (const provider of models.getProviders()) {
    const watched = (id: string, source: AssistantMessageEventStream): AssistantMessageEventStream =>
      watch(source, { provider: provider.id, modelId: id }, Date.now());
    const guarded: Provider = {
      ...provider,
      stream: (target, context, options) => watched(target.id, provider.stream(target, context, options)),
      streamSimple: (target, context, options) => watched(target.id, provider.streamSimple(target, context, options)),
    };
    models.setProvider(guarded);
  }
  guardedModels = models;
  return models;
}

/** Wraps a schedule so it starts nothing while the model is limited; a tick then sends the probe when one is due. */
export function skipWhenLimited(schedule: ScheduleDefinition): ScheduleDefinition {
  return {
    ...schedule,
    poll: (request) => {
      if (state.kind === "limited" && !worksOn(state.model.provider)) {
        // The settings have moved all work to other providers, so this limit holds nothing back any more.
        state = { kind: "open" };
      }
      if (state.kind === "open") return schedule.poll(request);
      probe(Date.now());
      return [];
    },
  };
}

function worksOn(provider: string): boolean {
  return WORK_MODELS.some((model) => modelOf(model).provider === provider);
}

/** Passes the events on, and judges the final one; only the final one can change. */
function watch(source: AssistantMessageEventStream, model: ModelRef, startedAt: number): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  void (async () => {
    try {
      for await (const event of source) out.push(judge(event, model, startedAt));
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

function judge(event: AssistantMessageEvent, model: ModelRef, startedAt: number): AssistantMessageEvent {
  if (event.type === "done") {
    answered(model, startedAt);
    return event;
  }
  if (event.type !== "error" || event.reason !== "error") return event;
  return { ...event, error: limitError(event.error, model) };
}

/** Marks the model limited on a cap or a throttle, and returns a cap as an error the engine retries. */
function limitError(message: AssistantMessage, model: ModelRef): AssistantMessage {
  const text = message.errorMessage ?? "";
  if (CAP.test(text)) {
    limited(text, model);
    // pi-ai's non-retryable list would match the cap names, so they are neutralised; the rest of the text stays.
    const neutral = text.replace(new RegExp(CAP.source, "gi"), "usage-limit");
    const retried = { ...message, errorMessage: `Usage limit reached (rate limit); retrying while new starts wait: ${neutral}` };
    return isRetryableAssistantError(retried) ? retried : message;
  }
  if (THROTTLE.test(text)) limited(text, model);
  return message;
}

function limited(reason: string, model: ModelRef): void {
  if (state.kind === "limited") return;
  const now = Date.now();
  state = { kind: "limited", model, since: now, reason, probedAt: now, probing: false };
  console.warn(`[model-limit] ${new Date(now).toISOString()} limit reached, no new starts: ${reason.slice(0, 300)}`);
}

/** Lifts the limit, but only for a call to the same provider started after it: an answer already on its way says nothing about it. */
function answered({ provider }: ModelRef, startedAt: number): void {
  if (state.kind !== "limited" || provider !== state.model.provider || startedAt <= state.since) return;
  const minutes = Math.round((Date.now() - state.since) / 60_000);
  state = { kind: "open" };
  console.warn(`[model-limit] ${new Date().toISOString()} the model answers again after ${minutes} min, starts resume`);
}

/** Sends one short request when a probe is due; its answer goes through the guarded provider and lifts the limit. */
function probe(now: number): void {
  if (state.kind !== "limited" || state.probing || guardedModels === undefined) return;
  if (now - state.probedAt < limitCheckMinutes.get() * 60_000) return;
  // The research model stands for its provider: a free model that is used up for the day must not hold back the rest.
  const research = modelOf(researchModel);
  const model = research.provider === state.model.provider ? research : state.model;
  const models = guardedModels;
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
