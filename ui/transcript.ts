// The display model of one Durable conversation: entries and live slots joined into the rows the viewer shows.
import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage, ImageContent, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type {
  AgentState,
  CompactionFailure,
  EntryRecord,
  InboxState,
  LiveState,
  NestedToolSlot,
  RunFailure,
  ToolSlot,
  TranscriptItem,
  TranscriptView,
} from "@earendil-works/pi-durable";
import { type AssistantCost, cacheHitRate } from "./runtime/conversation-stats.ts";
import { type ShownImage, shownImage } from "./runtime/entry-images.ts";
import { type MessageData, messageData } from "./runtime/input.ts";
import { fileReferences } from "./runtime/references.ts";
import type { Author } from "./runtime/sender.ts";
import { SHELL_ENTRY, shellData } from "./runtime/shell.ts";

export type ToolStatus = "pending" | "running" | "done" | "error" | "interrupted";

/** A live slot's status as shown: a parked call (`sleeping`, `waiting`) is still busy, shown as running. */
function shownStatus(status: "pending" | "running" | "sleeping" | "waiting"): ToolStatus {
  return status === "sleeping" || status === "waiting" ? "running" : status;
}

/** One nested call a running tool made, as the live view shows it while it runs. */
export type NestedView = {
  id: string;
  name: string;
  status: ToolStatus;
  args: Record<string, unknown>;
  output: string;
  error?: string;
  durationMs?: number;
};

export type ToolView = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: ToolStatus;
  output: string;
  details?: JsonValue;
  images: ShownImage[];
  /** The result's recorded execution time. */
  durationMs?: number;
  /** When the call started, in ms: its result's time less its duration; absent until it has a result. */
  at?: number;
  /** Calls this tool made itself (a code mode script), while Durable still lists them. */
  nested?: NestedView[];
};

export type Item =
  | {
      type: "user";
      key: string;
      text: string;
      author?: Author;
      images: ShownImage[];
      files: string[];
      /** The entry this item shows; absent for queued items. */
      entryId?: number;
      /** When it was sent (its model message's time), in ms. */
      at?: number;
    }
  | {
      type: "assistant";
      key: string;
      /** The committed entry; absent while streaming. */
      entryId?: number;
      message: AssistantMessage;
      tools: ToolView[];
      streaming: boolean;
    }
  | { type: "failure"; key: string; text: string }
  | { type: "marker"; key: string; label: string; detail?: string }
  | { type: "tool"; key: string; tool: ToolView }
  /** Entries between two loaded ones are missing (`fillGap`); `loading` while they load. */
  | { type: "gap"; key: string; gap: Gap; loading: boolean };
export { type AssistantCost, cacheHitRate };

type Gap = Extract<TranscriptItem, { kind: "gap" }>;

export type Transcript = {
  items: Item[];
  /** More entries exist before the first item (`loadEarlier`). */
  earlier: boolean;
  busy: boolean;
  working: boolean;
  retry?: { at: number; error: string };
  compactions: {
    id: number;
    trigger: "manual" | "threshold" | "overflow";
    blocking: boolean;
    attempt: number;
    retry?: { at: number; error: string };
  }[];
  queued: { id: number; mode: string; text: string }[];
  agent: AgentState;
};

function text(content: string | readonly { type: string; text?: string }[]): string {
  return typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("\n");
}

function imagesOf(content: readonly (TextContent | ImageContent)[]): ShownImage[] {
  return content.flatMap((part) => (part.type === "image" ? [shownImage(part)] : []));
}

function resultTool(result: ToolResultMessage, name = result.toolName): ToolView {
  return {
    id: result.toolCallId,
    name,
    args: {},
    status: result.isError ? "error" : "done",
    output: text(result.content),
    // A tool result's details are JSON by Durable's contract.
    details: result.details as JsonValue | undefined,
    images: imagesOf(result.content),
    ...(typeof result.durationMs === "number" ? { durationMs: result.durationMs } : {}),
    at: result.timestamp - (result.durationMs ?? 0),
  };
}

// Unchanged entries and live slots keep their objects, so the memoized rows skip rendering while the view is quiet.
const itemCache = new WeakMap<EntryRecord, { inputs: readonly unknown[]; items: Item[] }>();
const liveItems = new WeakMap<AssistantMessage, Item>();
const compactionFailureItems = new WeakMap<CompactionFailure, Item>();
/** Null for a failure that shows nothing (`runFailureText`). */
const runFailureItems = new WeakMap<RunFailure, Item | null>();
const gapItems = new WeakMap<Gap, { loading: boolean; item: Item }>();

/** A response's identity from its partial to its committed entry: the time the provider started it. */
function responseKey(message: AssistantMessage): string {
  return `response-${message.timestamp}`;
}

function cachedItems(entry: EntryRecord, inputs: readonly unknown[], build: () => Item[]): Item[] {
  const cached = itemCache.get(entry);
  if (
    cached &&
    cached.inputs.length === inputs.length &&
    cached.inputs.every((input, index) => input === inputs[index])
  )
    return cached.items;
  const items = build();
  itemCache.set(entry, { inputs, items });
  return items;
}

/** A `p2.shell` entry as a marker: `$ command`, and the output with how it ended. */
function shellItems(key: string, raw: unknown): Item[] {
  const data = shellData(raw);
  if (!data) return [];
  const fence = "`".repeat(Math.max(3, ...Array.from(data.output.matchAll(/`+/g), (match) => match[0].length + 1)));
  const status = data.cancelled
    ? "Cancelled"
    : data.error
      ? data.error
      : data.exitCode !== undefined && data.exitCode !== 0
        ? `Exited with code ${data.exitCode}`
        : "";
  const detail = [
    data.output ? `${fence}\n${data.output}\n${fence}` : "(no output)",
    ...(data.truncated ? ["Earlier output was dropped."] : []),
    ...(status ? [status] : []),
  ].join("\n\n");
  return [{ type: "marker", key, label: `$ ${data.command}`, detail }];
}

/** What a run that ended without an answer shows (`pi.live.runFailure`); nothing for a Stop or a new context. */
function runFailureText(failure: RunFailure): string | undefined {
  const detail = failure.detail?.trim();
  switch (failure.reason) {
    case "model_error":
    case "no_model":
      return `The model could not answer this input.${detail ? ` ${detail}` : ""}`;
    case "faulted":
      return `The run failed${detail ? `: ${detail}` : "."}`;
    case "orphaned":
      return `The run could not continue${detail ? `: ${detail}` : "."}`;
    case "interrupted":
      return "The answer was interrupted: the server stopped while the model was answering.";
    case "restart_limit":
      return `The run was stopped after repeated restarts.${detail ? ` ${detail}.` : ""}`;
    case "aborted":
    case "reset":
      return undefined;
  }
}

/** The nested calls under one model-issued call, and the text that changes exactly when what they show changes. */
type NestedGroup = { views: NestedView[]; signature: string };

/**
 * `pi.live.nestedTools` grouped by the model-issued call at the root of each chain. Durable lists parents before their
 * children, so one pass finds the root of every slot.
 */
function nestedByCall(slots: readonly NestedToolSlot[]): Map<string, NestedGroup> {
  const rootOf = new Map<string, string>();
  const groups = new Map<string, NestedGroup>();
  for (const slot of slots) {
    const root = rootOf.get(slot.parentCallId) ?? slot.parentCallId;
    rootOf.set(slot.callId, root);
    const view = nestedView(slot);
    const group = groups.get(root) ?? { views: [], signature: "" };
    group.views.push(view);
    // The arguments are left out: the view does not show them.
    group.signature += `${view.id}\u0000${view.status}\u0000${view.error ?? ""}\u0000${view.durationMs ?? ""}\u0000${view.output}\u0001`;
    groups.set(root, group);
  }
  return groups;
}

/** One nested slot as the view shows it. */
function nestedView(slot: NestedToolSlot): NestedView {
  return {
    id: slot.callId,
    name: slot.name,
    status: slot.summary?.isError === true ? "error" : slot.status === "done" ? "done" : shownStatus(slot.status),
    args: slot.arguments as Record<string, unknown>, // the slot's arguments are a JSON object
    output: slot.output ?? "",
    ...(slot.summary?.error === undefined ? {} : { error: slot.summary.error }),
    ...(slot.summary?.durationMs === undefined ? {} : { durationMs: slot.summary.durationMs }),
  };
}

/** The display items of a conversation's transcript: its entries in ID order with each gap and its live state. */
export function buildTranscript(view: TranscriptView, filling: ReadonlySet<string> = new Set()): Transcript {
  // Durable's built-in documents hold the states its types name; the view only types them as JSON.
  const live = view.docs["pi.live"] as unknown as LiveState | undefined;
  const compactionFailure = live?.compactionFailure;
  const compactionError = compactionFailure ? `Compaction failed: ${compactionFailure.error}` : undefined;
  const inbox = view.docs["pi.inbox"] as unknown as InboxState | undefined; // the same built-in inbox document
  const busy = Boolean(live?.run);
  const results = new Map<string, ToolResultMessage>();
  let latest: EntryRecord | undefined;
  for (const item of view.items) {
    if (item.kind !== "entry") continue;
    const message = item.entry.model?.[0];
    if (message?.role === "toolResult") results.set(message.toolCallId, message);
    else if (message?.role === "assistant") latest = item.entry;
  }
  const slots = new Map<string, ToolSlot>((live?.tools ?? []).map((slot) => [slot.callId, slot]));
  const nested = nestedByCall(live?.nestedTools ?? []);
  const called = new Set<string>();
  /** Keys of responses already placed: a second response in the same millisecond keys by its entry. */
  const responseKeys = new Set<string>();
  const items: Item[] = [];
  const personItem = (entry: EntryRecord, person: MessageData, images: ShownImage[], at?: number): Item => ({
    type: "user",
    key: String(entry.id),
    entryId: entry.id,
    ...(at === undefined ? {} : { at }),
    images,
    author: person.author,
    text: person.text,
    // Files the text references show in it; the others below it.
    files: unreferenced(person),
  });
  for (const transcriptItem of view.items) {
    if (transcriptItem.kind === "earlier") continue;
    if (transcriptItem.kind === "gap") {
      const loading = filling.has(`gap-${transcriptItem.after}`);
      let cached = gapItems.get(transcriptItem);
      if (cached?.loading !== loading) {
        cached = {
          loading,
          item: { type: "gap", key: `gap-${transcriptItem.after}`, gap: transcriptItem, loading },
        };
        gapItems.set(transcriptItem, cached);
      }
      items.push(cached.item);
      continue;
    }
    const entry = transcriptItem.entry;
    const message = entry.model?.[0];
    const key = String(entry.id);
    if (entry.kind === "pi.compaction") {
      items.push(
        ...cachedItems(entry, [], () => [
          { type: "marker", key, label: "Context compacted", detail: message ? text(message.content) : "" },
        ]),
      );
    } else if (entry.kind === "pi.reset") {
      items.push(
        ...cachedItems(entry, [], () => [
          {
            type: "marker",
            key,
            label: "New context",
            ...(message?.role === "user" ? { detail: text(message.content) } : {}),
          },
        ]),
      );
    } else if (entry.kind === SHELL_ENTRY) {
      items.push(...cachedItems(entry, [], () => shellItems(key, entry.data)));
    } else if (message?.role === "user") {
      items.push(
        ...cachedItems(entry, [], () => {
          const images = typeof message.content === "string" ? [] : imagesOf(message.content);
          const person = messageData(entry.data);
          if (person) return [personItem(entry, person, images, message.timestamp)];
          return [
            {
              type: "user",
              key,
              entryId: entry.id,
              at: message.timestamp,
              images,
              text: text(message.content),
              files: [],
            },
          ];
        }),
      );
    } else if (message?.role === "assistant") {
      // Calls of the newest response without a result or slot are pending while busy; older ones were interrupted.
      const current = entry === latest;
      const calls = message.content.flatMap((part) => (part.type === "toolCall" ? [part] : []));
      for (const call of calls) called.add(call.id);
      const inputs = [
        calls.every((call) => results.has(call.id)) || current,
        ...calls.flatMap((call) => {
          const result = results.get(call.id);
          const slot = slots.get(call.id);
          // Every delta of `pi.live` brings new slot objects, so the nested calls count by value: the row is rebuilt
          // only when what it shows of them changed, and a row without nested calls keeps its item.
          return [result, slot, result || slot ? undefined : busy && current, nested.get(call.id)?.signature];
        }),
      ];
      const [item] = cachedItems(entry, inputs, () => [
        { ...assistantItem(responseKey(message), message, calls, current), entryId: entry.id },
      ]);
      if (item) items.push(responseKeys.has(item.key) ? { ...item, key } : item);
      if (item) responseKeys.add(item.key);
    } else if (message?.role === "toolResult" && !called.has(message.toolCallId)) {
      items.push(...cachedItems(entry, [], () => [{ type: "tool", key, tool: resultTool(message) }]));
    } else if (!message) {
      items.push(
        ...cachedItems(entry, [], () => {
          const person = messageData(entry.data);
          return person ? [personItem(entry, person, [])] : [];
        }),
      );
    }
  }
  function assistantItem(
    key: string,
    message: AssistantMessage,
    calls: readonly { id: string; name: string; arguments: Record<string, unknown> }[],
    current: boolean,
  ): Item {
    const tools = calls.map((part): ToolView => {
      const result = results.get(part.id);
      const slot = slots.get(part.id);
      const views = nested.get(part.id)?.views;
      const withNested = views === undefined ? {} : { nested: views };
      if (result)
        return {
          ...resultTool(result, part.name),
          args: part.arguments,
          ...(slot?.output && !text(result.content) ? { output: slot.output } : {}),
          ...withNested,
        };
      const status: ToolStatus = slot
        ? slot.status === "done"
          ? "error"
          : shownStatus(slot.status)
        : busy && current
          ? "pending"
          : "interrupted";
      return {
        id: part.id,
        name: part.name,
        args: part.arguments,
        status,
        output: slot?.output ?? "",
        ...(slot?.details === undefined ? {} : { details: slot.details }),
        images: [],
        ...withNested,
      };
    });
    return { type: "assistant", key, message, tools, streaming: false };
  }

  const partial = live?.generation?.message as unknown as AssistantMessage | undefined; // the live partial is an assistant message
  if (partial) {
    let item = liveItems.get(partial);
    if (!item) {
      item = { type: "assistant", key: responseKey(partial), message: partial, tools: [], streaming: true };
      liveItems.set(partial, item);
    }
    items.push(responseKeys.has(item.key) ? { ...item, key: "live" } : item);
  }
  if (compactionFailure) {
    let item = compactionFailureItems.get(compactionFailure);
    if (!item) {
      item = {
        type: "failure",
        key: `compaction-failure-${compactionFailure.taskId}`,
        text: `Compaction failed: ${compactionFailure.error}`,
      };
      compactionFailureItems.set(compactionFailure, item);
    }
    items.push(item);
  }
  // Why the last run ended without an answer, until the next run starts; a blocking compaction failure is shown once.
  const runFailure = live?.runFailure;
  if (runFailure && !(compactionError !== undefined && runFailure.detail === compactionError)) {
    let item = runFailureItems.get(runFailure);
    if (item === undefined) {
      const failureText = runFailureText(runFailure);
      item = failureText === undefined ? null : { type: "failure", key: `run-failure-${runFailure.taskId}`, text: failureText };
      runFailureItems.set(runFailure, item);
    }
    if (item) items.push(item);
  }
  return {
    items,
    earlier: view.items[0]?.kind === "earlier",
    busy,
    working: busy || Boolean(live?.compactions?.length),
    ...(live?.generation?.retry ? { retry: live.generation.retry } : {}),
    compactions: (live?.compactions ?? []).map((status) => ({
      id: status.taskId,
      trigger: status.trigger,
      blocking: status.blocking,
      attempt: status.attempt,
      ...(status.retry ? { retry: status.retry } : {}),
    })),
    queued: (inbox?.items ?? []).flatMap((item) =>
      item.mode === "write"
        ? []
        : [
            {
              id: item.id,
              mode: item.mode,
              text: messageData(item.entry?.data)?.text ?? text(item.content),
            },
          ],
    ),
    agent: (view.docs["pi.agent"] ?? {}) as AgentState, // the built-in agent document's state
  };
}

/** The names of a message's files its text does not reference. */
function unreferenced(person: MessageData): string[] {
  const referenced = new Set(fileReferences(person.text).map((reference) => reference.id));
  return person.attachments.filter((file) => !referenced.has(file.id)).map((file) => file.name);
}
