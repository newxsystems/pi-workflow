// What a management tool shows a model of runs and sessions: short lines and compact JSON, never above a fixed size.
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type Message } from "@earendil-works/pi-ai";
import type { ExecutionOperation, ExecutionRun, RunInfo, SessionInfo } from "./runs.ts";

const MAX_RESULT = 30_000;
const MAX_TEXT = 2_000;
const MAX_OPERATIONS_SHOWN = 50;
const MAX_MESSAGES_SHOWN = 30;

/** Cuts a long text to `max` characters, the note about it included. */
export function clip(text: string, max = MAX_TEXT): string {
  if (text.length <= max) return text;
  const kept = max - 40;
  return `${text.slice(0, kept)}… (${text.length - kept} more characters)`;
}

/** The whole result of one tool call. */
export function clipResult(text: string): string {
  return clip(text, MAX_RESULT);
}

function time(at: number | null | undefined): string | undefined {
  return at === null || at === undefined ? undefined : new Date(at).toISOString();
}

/** A stored value as text. */
function valueText(value: JsonValue, max = MAX_TEXT): string {
  return clip(typeof value === "string" ? value : JSON.stringify(value), max);
}

/** One run of a list. JSON.stringify leaves out what is undefined. */
export function runLine(run: RunInfo): string {
  return JSON.stringify({
    run: run.id,
    workflow: `${run.workflow}@${run.version}`,
    status: run.status,
    paused: run.paused === null ? undefined : true,
    key: clip(run.startKey, 200),
    started: time(run.startedAt),
    ended: time(run.endedAt),
    error: run.error === undefined ? undefined : clip(run.error, 300),
  });
}

/**
 * One execution: its top-level run with input and result, the sessions, then every run with its operations. When it is
 * too long, every run loses its oldest operations: what a run waits for now stands at the end.
 */
export function executionText(info: RunInfo, runs: readonly ExecutionRun[], sessions: readonly SessionInfo[]): string {
  const head = [runLine(info), `input: ${valueText(info.input)}`];
  if (info.result !== undefined) head.push(`result: ${valueText(info.result)}`);
  if (sessions.length > 0) head.push("sessions (read_session takes the number):", ...sessions.map(sessionLine));
  for (let shown = MAX_OPERATIONS_SHOWN; ; shown = Math.floor(shown / 2)) {
    const text = [...head, ...runs.flatMap((run) => runLines(run, shown))].join("\n");
    if (text.length <= MAX_RESULT || shown === 1) return text;
  }
}

function runLines(run: ExecutionRun, shown: number): string[] {
  const parent = run.parentKey === null ? "" : `, child "${run.parentKey}" of run ${run.parentRunId}`;
  const lines = [`operations of run ${run.id} (${run.workflow}@${run.version}, ${run.status}${parent}):`];
  const hidden = run.operations.length - shown;
  if (hidden > 0) lines.push(`(${hidden} earlier operations left out)`);
  lines.push(...run.operations.slice(-shown).map(operationLine));
  if (run.error !== null) lines.push(`error of run ${run.id}: ${clip(run.error)}`);
  return [...lines, ...run.children.flatMap((child) => runLines(child, shown))];
}

function operationLine(operation: ExecutionOperation): string {
  return JSON.stringify({
    kind: operation.kind,
    key: operation.key,
    status: operation.status,
    parent: operation.parent ?? undefined,
    session: operation.session ?? undefined,
    agent: operation.agent ?? undefined,
    ended: time(operation.endedAt),
    value: operation.value === null ? undefined : valueText(operation.value, 300),
    error: operation.error === null ? undefined : clip(operation.error, 500),
  });
}

function sessionLine(session: SessionInfo): string {
  return JSON.stringify({
    session: session.conversationId,
    name: session.session,
    run: session.runId,
    agent: session.agent ?? undefined,
    tokens: session.usage.totalTokens,
    cost: session.usage.cost,
  });
}

/** Messages of a session up to and including number `last`, counted from 1: as many before it as there is room for. */
export function messagesText(messages: readonly Message[], last: number): string {
  const shown: string[] = [];
  let room = MAX_RESULT - 100; // for the first line
  for (const message of messages.slice(Math.max(0, last - MAX_MESSAGES_SHOWN), last).reverse()) {
    const text = `#${last - shown.length} ${messageText(message)}`;
    room -= text.length + 1;
    if (room < 0 && shown.length > 0) break;
    shown.unshift(text);
  }
  return [`messages ${last - shown.length + 1} to ${last} of ${messages.length}`, ...shown].join("\n");
}

function messageText(message: Message): string {
  if (message.role === "toolResult") {
    return `${message.isError ? "error" : "result"} of ${message.toolName}: ${clip(contentText(message.content))}`;
  }
  if (message.role !== "assistant") return `${message.role}: ${clip(contentText(message.content))}`;
  const parts = message.content.flatMap((part) => {
    if (part.type === "text") return [clip(part.text)];
    return part.type === "toolCall" ? [`calls ${part.name}(${clip(JSON.stringify(part.arguments))})`] : [];
  });
  return `assistant: ${parts.join("\n")}`;
}
