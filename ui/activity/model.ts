// A turn's activity: what the agent did between a person's message and its answer, as the wheel, its thoughts and
// the transcript's text rows. Tool calls without a contribution show their own name and first argument.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Item, ToolView } from "../transcript.ts";

export type StepStatus = "running" | "done" | "error";
/** One tool call of an activity. */
export type Step = { id: string; tool: ToolView; status: StepStatus };
/** A thinking block or a text on a wheel. */
export type Words = { kind: "thought" | "text"; id: string; text: string; live: boolean };
/** What a wheel rolls through, in order: its tool calls, and thinking among them. */
export type WheelEntry = { kind: "call"; step: Step } | Words;

/** The thought a working wheel shows below it: its newest, also while it streams. */
export function wheelThought(entries: readonly WheelEntry[], working: boolean): Words | undefined {
  return working ? entries.findLast((entry): entry is Words => entry.kind === "thought") : undefined;
}

/** The items the chat shows: the transcript's people, markers and failures, and each turn's parts in order. */
export type ChatItem =
  | Exclude<Item, { type: "assistant" } | { type: "tool" }>
  | {
      type: "activity";
      key: string;
      /** The run's tool calls. */
      steps: Step[];
      /** The wheel in order, thinking among the calls. */
      entries?: WheelEntry[];
      /** The agent is still at it: the row is a ticker, not a summary. */
      working: boolean;
      /** When the run began (the response with its first call) and, once done, ended, in ms. */
      startedAt?: number;
      endedAt?: number;
    }
  | {
      /** A thinking block, collapsed to one line in place. */
      type: "thought";
      key: string;
      entryId?: number;
      text: string;
      /** Still streaming: "Thinking…". */
      live: boolean;
    }
  | {
      /** The agent's text between its calls, as prose; the turn's last text is its answer instead. */
      type: "text";
      key: string;
      entryId?: number;
      text: string;
    }
  | {
      type: "answer";
      key: string;
      entryId?: number;
      text: string;
      /** The response it ends: for a stop, an error or the length limit below it. */
      message: AssistantMessage;
      streaming: boolean;
    };

const toolStatus = (tool: ToolView): StepStatus =>
  tool.status === "error" || tool.status === "interrupted" ? "error" : tool.status === "done" ? "done" : "running";

type Response = Extract<Item, { type: "assistant" }>;
/** A run of consecutive tool calls, with the responses that made them (for its time). */
type Calls = { type: "calls"; key: string; steps: Step[]; from: Response[]; entries?: WheelEntry[] };
type Part = Calls | Extract<ChatItem, { type: "thought" | "text" }>;

const stepOf = (tool: ToolView): Step => ({ id: tool.id, tool, status: toolStatus(tool) });

/** A run of responses as its parts in order: thinking, text and runs of calls. */
function partsOf(run: readonly Item[], live: boolean, after: string): Part[] {
  const parts: Part[] = [];
  const calls = (key: string, from?: Response): Calls => {
    const last = parts.at(-1);
    if (last?.type === "calls") {
      if (from && last.from.at(-1) !== from) last.from.push(from);
      return last;
    }
    const made: Calls = {
      type: "calls",
      key: !last ? `activity:${after}` : key,
      steps: [],
      from: from ? [from] : [],
    };
    parts.push(made);
    return made;
  };
  const call = (key: string, tool: ToolView, from?: Response) => {
    calls(key, from).steps.push(stepOf(tool));
  };
  for (const item of run) {
    if (item.type === "tool") {
      call(`activity:${item.key}`, item.tool);
      continue;
    }
    if (item.type !== "assistant") continue;
    const tools = new Map(item.tools.map((tool) => [tool.id, tool]));
    const last = item.message.content.length - 1;
    const entry = item.entryId === undefined ? {} : { entryId: item.entryId };
    for (const [index, part] of item.message.content.entries()) {
      const key = `${item.key}:${index}`;
      if (part.type === "thinking" && part.thinking.trim()) {
        const thinking = item.streaming && live && index === last;
        const before = parts.at(-1);
        // Thinking right after thinking (nothing shown between them) is one thought: its texts in order.
        if (before?.type === "thought")
          parts[parts.length - 1] = {
            ...before,
            text: `${before.text}\n\n${part.thinking}`,
            live: thinking,
          };
        else parts.push({ type: "thought", key: `thought:${key}`, ...entry, text: part.thinking, live: thinking });
      } else if (part.type === "text" && part.text.trim())
        parts.push({ type: "text", key: `text:${key}`, ...entry, text: part.text });
      else if (part.type === "toolCall") {
        const tool = tools.get(part.id) ?? {
          id: part.id,
          name: part.name,
          args: part.arguments ?? {},
          status: "pending" as const,
          output: "",
          images: [],
        };
        call(`activity:${key}`, tool, item);
      }
    }
  }
  return parts;
}

/** A run of calls as its wheel: live while it is the turn's last part and the agent works. */
function activityOf(calls: Calls, responses: readonly Response[], working: boolean): ChatItem {
  const first = calls.from[0];
  const last = calls.from.at(-1);
  const startedAt = first?.message.timestamp;
  // Done: when the next response began, or the last response's calls ended.
  const next = last ? responses[responses.indexOf(last) + 1] : undefined;
  const endedAt =
    working || !last
      ? undefined
      : (next?.message.timestamp ??
        last.message.timestamp + last.tools.reduce((sum, each) => sum + (each.durationMs ?? 0), 0));
  return {
    type: "activity",
    key: calls.key,
    steps: calls.steps,
    working,
    ...(startedAt ? { startedAt } : {}),
    ...(startedAt && endedAt ? { endedAt } : {}),
  };
}

/** Parts with thinking merged into the runs of calls around them: each stretch between the texts is one wheel. */
function wheels(parts: readonly Part[], responses: readonly Response[], after: string): Part[] {
  const merged: Part[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      merged.push(part);
      continue;
    }
    let wheel = merged.at(-1);
    if (wheel?.type !== "calls") {
      const key = !wheel ? `activity:${after}` : part.type === "calls" ? part.key : `activity:${part.key}`;
      wheel = { type: "calls", key, steps: [], from: [], entries: [] };
      merged.push(wheel);
    }
    const from = part.type === "calls" ? part.from : responses.filter((response) => response.entryId === part.entryId);
    for (const response of from) if (!wheel.from.includes(response)) wheel.from.push(response);
    if (part.type === "calls") {
      wheel.steps.push(...part.steps);
      wheel.entries?.push(...part.steps.map((step): WheelEntry => ({ kind: "call", step })));
    } else
      wheel.entries?.push({
        kind: part.type,
        id: part.key,
        text: part.text,
        live: part.type === "thought" && part.live,
      });
  }
  // In the responses' order: the first and last time the wheel.
  for (const part of merged)
    if (part.type === "calls") part.from.sort((a, b) => responses.indexOf(a) - responses.indexOf(b));
  return merged;
}

/** A run's items: thinking, texts and runs of calls in order, the answer (its last text), and its notice. */
function runItems(run: readonly Item[], working: boolean, after: string): ChatItem[] {
  let parts = partsOf(run, working, after);
  const responses = run.filter((item): item is Response => item.type === "assistant");
  const response = responses.at(-1);
  const last = parts.at(-1);
  const answer = last?.type === "text" ? last : undefined;
  if (answer) parts.pop();
  parts = wheels(parts, responses, after);
  const final = parts.at(-1);
  const notice =
    response && ["error", "aborted", "length"].includes(response.message.stopReason) && !response.streaming;
  const items: ChatItem[] = parts.map((part) =>
    part.type === "calls"
      ? {
          ...activityOf(part, responses, working && !answer && part === final),
          ...(part.entries ? { entries: part.entries } : {}),
        }
      : part,
  );
  // The framework's own answer tools are shown as what they answered, not only behind their step's detail.
  const calls = parts.flatMap((part) => (part.type === "calls" ? part.steps : []));
  const finished = calls.findLast((step) => step.tool.name === "finish" && step.status === "done");
  if (!answer && finished !== undefined && response !== undefined) {
    const value = finished.tool.args.value;
    const shown = typeof value === "string" ? value : "```json\n" + JSON.stringify(value ?? null, null, 2) + "\n```";
    if (shown.trim())
      items.push({
        type: "answer",
        key: `finish:${finished.id}`,
        ...(response.entryId === undefined ? {} : { entryId: response.entryId }),
        text: shown,
        message: response.message,
        streaming: false,
      });
  }
  const gaveUp = calls.findLast((step) => step.tool.name === "give_up" && step.status === "done");
  if (gaveUp !== undefined) {
    const reason = typeof gaveUp.tool.args.reason === "string" ? gaveUp.tool.args.reason : "";
    const attempted = typeof gaveUp.tool.args.attempted === "string" ? gaveUp.tool.args.attempted : "";
    const evidence = typeof gaveUp.tool.args.evidence === "string" ? gaveUp.tool.args.evidence : "";
    items.push({
      type: "marker",
      key: `give-up:${gaveUp.id}`,
      label: `Gave up${reason ? `: ${firstLine(reason)}` : ""}`,
      detail: [reason, `**Attempted**\n\n${attempted}`, `**Evidence**\n\n${evidence}`].filter(Boolean).join("\n\n"),
    });
  }
  // Working on a response that shows nothing yet: the activity row, waiting.
  if (working && !answer && !final)
    items.push({
      type: "activity",
      key: `activity:${after}`,
      steps: [],
      working: true,
    });
  if (response && (answer || notice))
    items.push({
      type: "answer",
      key: answer?.key ?? `answer:${response.key}`,
      ...(response.entryId !== undefined ? { entryId: response.entryId } : {}),
      text: answer?.text ?? "",
      message: response.message,
      streaming: response.streaming,
    });
  return items;
}

/** A run's items, kept while its members and state are the same, so unchanged rows keep their identity. */
const runs = new WeakMap<Item, { members: readonly Item[]; working: boolean; items: ChatItem[] }>();

/** The items made last, by key, for keeping the ones a rebuilt run shows the same (the newest `RECENT`). */
const recent = new Map<string, ChatItem>();
const RECENT = 2_000;

const sameTool = (one: ToolView, other: ToolView): boolean =>
  one === other ||
  (one.id === other.id &&
    one.name === other.name &&
    one.status === other.status &&
    one.output === other.output &&
    one.details === other.details &&
    one.durationMs === other.durationMs &&
    one.images.length === other.images.length &&
    one.images.every((image, index) => image === other.images[index]) &&
    sameNested(one.nested, other.nested) &&
    JSON.stringify(one.args) === JSON.stringify(other.args));

const sameNested = (one: ToolView["nested"], other: ToolView["nested"]): boolean =>
  one === other ||
  (one !== undefined &&
    other !== undefined &&
    one.length === other.length &&
    one.every((call, index) => {
      const that = other[index];
      return (
        that !== undefined &&
        call.id === that.id &&
        call.name === that.name &&
        call.status === that.status &&
        call.output === that.output &&
        call.error === that.error &&
        call.durationMs === that.durationMs
      );
    }));

const sameStep = (step: Step, same: Step): boolean =>
  step.id === same.id && step.status === same.status && sameTool(step.tool, same.tool);

function sameEntry(entry: WheelEntry, same: WheelEntry): boolean {
  if (entry.kind === "call") return same.kind === "call" && sameStep(entry.step, same.step);
  return same.kind === entry.kind && same.id === entry.id && same.text === entry.text && same.live === same.live;
}

const sameValue = (one: unknown, other: unknown): boolean =>
  one === other ||
  (Array.isArray(one) &&
    Array.isArray(other) &&
    one.length === other.length &&
    one.every((value, index) => {
      const that: unknown = other[index];
      if (value === that) return true;
      if (!value || !that || typeof value !== "object" || typeof that !== "object") return false;
      // A chat item's list members are told apart by the fields they have.
      if ("kind" in value && "kind" in that) return sameEntry(value as WheelEntry, that as WheelEntry);
      if ("tool" in value && "tool" in that) return sameStep(value as Step, that as Step);
      if ("id" in value && "id" in that) return sameTool(value as ToolView, that as ToolView);
      return false;
    }));

/** Whether an item rebuilt shows the same as before: then the earlier object stays, and its row does not render. */
function sameItem(one: ChatItem, other: ChatItem): boolean {
  if (one.type !== other.type || one.key !== other.key) return false;
  // Both items are the same union member, so their keys index it.
  const keys = Object.keys(one) as (keyof ChatItem)[];
  return (
    keys.length === Object.keys(other).length &&
    keys.every((key) => sameValue(one[key], other[key as keyof typeof other]))
  );
}

/** Whether a run's own entries say it is not over: a response still streaming or one that asked for calls. */
function unfinished(run: readonly Item[]): boolean {
  const last = run.findLast((item) => item.type === "assistant");
  if (!last || last.type !== "assistant") return false;
  return (
    last.streaming ||
    last.message.stopReason === "toolUse" ||
    last.tools.some((tool) => tool.status === "pending" || tool.status === "running")
  );
}

/**
 * The chat's items: the agent's responses between two people's messages become one run, shown as its thinking, texts
 * and runs of calls in order, its answer and its notice. `working`: the last run is live; `known`: `working` comes
 * from the server's live state, not from the transcript kept on this device.
 */
export function chatItems(items: readonly Item[], working: boolean, known: boolean): ChatItem[] {
  const result: ChatItem[] = [];
  let run: Item[] = [];
  let after = "start";
  const flush = (last: boolean) => {
    const live = last && (working || (!known && unfinished(run)));
    if (!run.length) {
      if (live) result.push({ type: "activity", key: `activity:${after}`, steps: [], working: true });
      return;
    }
    const cached = runs.get(run[0]!);
    if (
      cached &&
      cached.working === live &&
      cached.members.length === run.length &&
      cached.members.every((item, index) => item === run[index])
    )
      result.push(...cached.items);
    else {
      const made = runItems(run, live, after).map((item) => {
        const before = recent.get(item.key);
        const kept = before && sameItem(before, item) ? before : item;
        recent.delete(item.key);
        recent.set(item.key, kept);
        return kept;
      });
      for (const key of recent.keys()) {
        if (recent.size <= RECENT) break;
        recent.delete(key);
      }
      runs.set(run[0]!, { members: run, working: live, items: made });
      result.push(...made);
    }
    run = [];
  };
  for (const item of items) {
    if (item.type === "assistant" || item.type === "tool") {
      run.push(item);
      continue;
    }
    flush(false);
    result.push(item);
    after = item.key;
  }
  flush(true);
  return result;
}

/** A text's first non-empty line, trimmed. */
export const firstLine = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.trim())
    ?.trim() ?? "";

/** Markdown as plain words, for a one-line title: code spans, emphasis and links lose their markers. */
export const plainText = (text: string): string =>
  text
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|\*|_)(\S[^*_]*?)\1/g, "$2")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

/** The first sentence of a text, for a one-line description. */
export const sentence = (text: string): string => {
  const line = firstLine(text);
  const end = line.search(/[.!?](\s|$)/);
  return end > 0 ? line.slice(0, end + 1) : line;
};

const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The kind of work a step is, for its icon. */
export type Kind =
  | "command"
  | "search"
  | "read"
  | "edit"
  | "script"
  | "agent"
  | "file"
  | "message"
  | "handoff"
  | "tool";

/** A step's words: a verb and what it acted on, styled by what that is. */
export type Label = { kind: Kind; verb?: string; object?: string; style?: "file" | "code" | "words"; extra?: string };
/** A step for the panel: its label in the past tense and, if there is more to say, a description. */
export type Described = { label: Label; description?: string; mono?: boolean };

/** A tool's first short string argument: what the generic label names. */
function shortArgument(tool: ToolView): string {
  const value = Object.values(tool.args).find((each) => typeof each === "string" && each.trim());
  return typeof value === "string" ? firstLine(value).slice(0, 120) : "";
}

/** The first line of a failed call's output: what went wrong. */
export const failureOf = (step: Step): string | undefined =>
  step.status === "error" ? firstLine(step.tool.output) || undefined : undefined;

/** The plain words of a label, for screen readers. */
export const plain = (label: Label) => [label.verb, label.object, label.extra].filter(Boolean).join(" ");

/** A step for the panel: the tools the framework writes get readable words; everything else its name and first line. */
export function describe(step: Step): Described {
  const { tool } = step;
  if (tool.name === "finish" && step.status !== "error") {
    const value = tool.args.value;
    return {
      label: { kind: "handoff", verb: "Answered" },
      ...(typeof value === "string" && value.trim() ? { description: firstLine(value) } : {}),
    };
  }
  if (tool.name === "give_up" && step.status !== "error") {
    const reason = typeof tool.args.reason === "string" ? firstLine(tool.args.reason) : "";
    return { label: { kind: "tool", verb: "Gave up", ...(reason ? { object: reason, style: "words" as const } : {}) } };
  }
  const object = shortArgument(tool);
  return {
    label: { kind: "tool", verb: tool.name, ...(object ? { object, style: "code" as const } : {}) },
    ...(failureOf(step) ? { description: failureOf(step) } : {}),
    mono: true,
  };
}

/** A step for the ticker: its label in the present tense while it runs, and a nested call's while it makes one. */
export function live(step: Step): Label {
  if (step.status === "running") {
    // A script can run for minutes; the ticker names the call it is on, not the script that makes it.
    const running = step.tool.nested?.findLast((call) => call.status === "running");
    if (running !== undefined) return { kind: "tool", verb: running.name };
    if (step.tool.name === "finish") return { kind: "handoff", verb: "Finishing" };
    if (step.tool.name === "give_up") return { kind: "tool", verb: "Giving up" };
  }
  return describe(step).label;
}

/** A call's main argument for its row in the panel. */
export function argumentOf(tool: ToolView): string {
  if (tool.name === "finish") {
    const value = tool.args.value;
    return typeof value === "string" ? firstLine(value).slice(0, 120) : "answer";
  }
  if (tool.name === "give_up") return typeof tool.args.reason === "string" ? firstLine(tool.args.reason) : "";
  return shortArgument(tool);
}

/** A duration as a reader says it: 12s, 1m 05s, 1h 02m. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** A step's state for its row in the panel: done with its time, how it failed, running. */
export function stepState(step: Step): string {
  const { tool } = step;
  if (step.status === "running") return "● running";
  if (step.status === "error") return `✗ ${tool.status === "interrupted" ? "interrupted" : "failed"}`;
  const ms = tool.durationMs;
  if (ms === undefined) return "✓";
  return `✓ ${ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : elapsed(ms)}`;
}

/** The summary's words for one tool: "used bash", "answered", "gave up". */
const usedTool = (name: string) => (count: number) => {
  if (name === "finish") return count === 1 ? "answered" : `answered ${count} times`;
  if (name === "give_up") return count === 1 ? "gave up" : `gave up ${count} times`;
  return count === 1 ? `used ${name}` : `used ${name} ${count} times`;
};

/** One line for a finished run of calls: what the tools did, counted, in the order they did it. */
export function summary(steps: readonly Step[], { failures = true } = {}): string {
  const counts = new Map<string, number>();
  for (const step of steps) counts.set(step.tool.name, (counts.get(step.tool.name) ?? 0) + 1);
  const parts = [...counts.entries()].map(([name, count]) => usedTool(name)(count));
  const errors = failures ? steps.filter((step) => step.status === "error").length : 0;
  return `${capitalized(parts.join(", ") || "done")}${errors ? ` · ${errors} failed` : ""}`;
}
