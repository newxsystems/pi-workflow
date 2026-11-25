// The transcript's rows: people's messages, the agent's thinking, texts and answers, activity wheels and gaps. Only
// the rows near the viewport render; `use-chat-scroll.ts` places the two spacers.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  createContext,
  type CSSProperties,
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ShownImage } from "./runtime/entry-images.ts";
import { plainReferences, referenceParts } from "./runtime/references.ts";
import { ActivityRow } from "./activity/ActivityRow.tsx";
import { type ChatItem, chatItems } from "./activity/model.ts";
import { handoff, type SlotHeights, SlotHeightsContext } from "./activity/ThoughtSlot.tsx";
import { CopyButton } from "./Code.tsx";
import { ChevronIcon, SparkIcon } from "./icons.tsx";
import { Markdown } from "./Markdown.tsx";
import { RowEstimator, type RowFeatures } from "./row-estimate.ts";
import { Time } from "./Time.tsx";
import type { Item, Transcript } from "./transcript.ts";
import { type RowRange, type TranscriptScroll } from "./use-chat-scroll.ts";

/** Loads the next page of a gap's missing entries; absent while nothing can load them. */
export const FillGap = createContext<((gap: Extract<Item, { type: "gap" }>["gap"]) => void) | undefined>(undefined);

/** A gap's row, styled as the transcript's top edge: its entries load once it is rendered. */
function GapRow({ item }: { item: Extract<Item, { type: "gap" }> }) {
  const fill = useContext(FillGap);
  const { gap, loading } = item;
  useEffect(() => fill?.(gap), [fill, gap]);
  return (
    <button
      type="button"
      className={`history-edge earlier${loading ? " loading" : ""}`}
      disabled={loading}
      aria-busy={loading}
      onClick={() => fill?.(gap)}
    >
      <span className="spinner" aria-hidden="true" />
      Load more
    </button>
  );
}

// Items, tools and their images keep their identity while unchanged (transcript.ts), so these memoized components
// skip rendering when a streaming delta changes only the live message.
const Images = memo(function Images({ images }: { images: ShownImage[] }) {
  if (!images.length) return null;
  return (
    <div className="images">
      {images.map((image, index) => (
        <img key={`${image.mimeType}-${index}`} src={image.src} alt="" decoding="async" style={imageBox(image)} />
      ))}
    </div>
  );
});

const IMAGE_MAX_HEIGHT = 320;
const imageBoxes = new WeakMap<ShownImage, CSSProperties | undefined>();

/** The box an image takes once loaded, so loading never resizes the transcript under the reader. */
function imageBox(image: ShownImage): CSSProperties | undefined {
  if (imageBoxes.has(image)) return imageBoxes.get(image);
  const { width, height } = image;
  const box =
    width === undefined || height === undefined
      ? undefined
      : {
          width: `min(100%, ${width}px, ${(IMAGE_MAX_HEIGHT * width) / height}px)`,
          aspectRatio: `${width} / ${height}`,
        };
  imageBoxes.set(image, box);
  return box;
}

/** Whether a response ends with a notice (an error, a stop, the length limit) below its parts. */
function hasNotice(message: AssistantMessage, streaming: boolean): boolean {
  return ["error", "aborted", "length"].includes(message.stopReason) && !streaming;
}

/** Height of images whose boxes are known from their headers, at most `width` wide. */
function imagesHeight(images: readonly ShownImage[], width: number): number {
  let height = 0;
  for (const image of images) {
    if (image.width !== undefined && image.height !== undefined)
      height +=
        (Math.min(width, image.width, (IMAGE_MAX_HEIGHT * image.width) / image.height) * image.height) / image.width;
  }
  return height;
}

/** What a row's height depends on, for estimating rows never rendered (`RowEstimator`). */
function rowFeatures(row: TranscriptRow, width: number): RowFeatures {
  const { item } = row;
  const spacing = row.first ? "first" : (row.gap ?? "");
  switch (item.type) {
    case "user":
      return {
        kind: ["user", item.author ? "named" : "", item.images.length ? "images" : "", spacing].join(":"),
        text: item.text.length,
        fixed: imagesHeight(item.images, width),
      };
    case "activity": {
      const thought = item.entries?.findLast((entry) => entry.kind === "thought");
      return {
        kind: `activity:${thought ? "thought:" : ""}${spacing}`,
        text: Math.min(thought?.kind === "thought" ? thought.text.length : 0, 300),
        fixed: 0,
      };
    }
    case "thought":
      return { kind: `thought:${spacing}`, text: 0, fixed: 0 };
    case "text":
      return { kind: `text:${spacing}`, text: item.text.length, fixed: 0 };
    case "answer":
      return {
        kind: ["answer", item.streaming ? "live" : hasNotice(item.message, item.streaming) ? "notice" : "", spacing].join(
          ":",
        ),
        text: item.text.length,
        fixed: 0,
      };
    case "failure":
      return { kind: `failure:${spacing}`, text: item.text.length, fixed: 0 };
    case "marker":
      return { kind: `marker:${spacing}`, text: 0, fixed: 0 };
    case "gap":
      return { kind: `gap:${spacing}`, text: 0, fixed: 0 };
  }
}

/** Estimates for transcript rows never rendered, learned from the rows that were. */
export const rowEstimates = new RowEstimator<TranscriptRow>(rowFeatures, 120);

/** A person's text with each file reference shown as the file's name, where the message placed it. */
function MessageText({ text }: { text: string }) {
  return referenceParts(text).map((part) =>
    part.kind === "text" ? (
      part.text
    ) : (
      <span key={part.start} className="message-ref" title={part.label}>
        <span>{part.label}</span>
      </span>
    ),
  );
}

/** A person's message (or an input without an author): a bubble with its time and Copy once sent. */
const UserMessage = memo(function UserMessage({ item }: { item: Extract<Item, { type: "user" }> }) {
  const text = item.text.trim();
  return (
    <div className="user" data-entry={item.entryId}>
      <div className="user-line">
        <div className="bubble">
          {item.author && <div className="speaker">{item.author.name}</div>}
          <MessageText text={item.text} />
          {item.files.length > 0 && (
            <div className="bubble-files">
              {item.files.map((file) => (
                <span key={file}>{file}</span>
              ))}
            </div>
          )}
          <Images images={item.images} />
        </div>
      </div>
      {/* Sent messages only: a queued one has neither its entry nor its time yet. */}
      {item.entryId !== undefined && (text || item.at !== undefined) && (
        <div className="message-actions">
          {item.at !== undefined && <Time at={item.at} className="message-time" />}
          {text && <CopyButton text={plainReferences(text)} />}
        </div>
      )}
    </div>
  );
});

/** A thinking block in place: "Thought", opened to its text with a tap; "Thinking…" while it streams. */
function Thought({ item }: { item: Extract<ChatItem, { type: "thought" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`thinking ${item.live ? "live" : ""}`} data-entry={item.entryId}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
        <SparkIcon size={15} />
        <span>{item.live ? "Thinking…" : "Thought"}</span>
        <span className={`chev ${open ? "open" : ""}`}>
          <ChevronIcon size={14} />
        </span>
      </button>
      {open && <div className="thinking-body">{item.text}</div>}
    </div>
  );
}

/** The agent's answer: the last text of its turn, as prose, with Copy and its time once complete. */
const Answer = memo(function Answer({ item }: { item: Extract<ChatItem, { type: "answer" }> }) {
  const { message, entryId } = item;
  const text = item.text.trim();
  return (
    <div className="assistant" data-entry={entryId}>
      {text && (
        <div className={item.streaming ? "streaming" : undefined}>
          <Markdown text={item.text} />
          {!item.streaming && (
            <div className="message-actions">
              <CopyButton text={text} />
              <Time at={message.timestamp} className="message-time" />
            </div>
          )}
        </div>
      )}
      {hasNotice(message, item.streaming) && (
        <div className={`notice ${message.stopReason === "aborted" ? "stopped" : "error"}`}>
          {message.stopReason === "aborted"
            ? "Stopped"
            : message.stopReason === "length"
              ? "The response hit the model's length limit"
              : message.errorMessage || "The provider returned an error."}
        </div>
      )}
    </div>
  );
});

const ItemView = memo(function ItemView({ item }: { item: ChatItem }) {
  switch (item.type) {
    case "user":
      return <UserMessage item={item} />;
    case "thought":
      return <Thought item={item} />;
    case "text":
      return (
        <div className="assistant" data-entry={item.entryId}>
          <Markdown text={item.text} />
        </div>
      );
    case "activity":
      return (
        <ActivityRow
          rowKey={item.key}
          steps={item.steps}
          {...(item.entries ? { entries: item.entries } : {})}
          working={item.working}
          {...(item.startedAt ? { startedAt: item.startedAt } : {})}
          {...(item.endedAt ? { endedAt: item.endedAt } : {})}
        />
      );
    case "answer":
      return <Answer item={item} />;
    case "failure":
      return <output className="notice error">{item.text}</output>;
    case "marker":
      return (
        <details className="marker">
          <summary>{item.label}</summary>
          {item.detail && <Markdown text={item.detail} />}
        </details>
      );
    case "gap":
      return <GapRow item={item} />;
  }
});

/** A transcript row: a chat item, and its spacing to the row before it. */
export type TranscriptRow = {
  key: string;
  item: ChatItem;
  first: boolean;
  /**
   * The spacing to the row before: a turn's parts follow each other closely (`step`); everything else starts a new turn.
   */
  gap?: "step";
  /** The first part of the agent's turn, at least one row tall as the working wheel it replaces. */
  lead?: boolean;
};

/** The parts of the agent's turn, which follow each other at the step distance. */
const TURN_PARTS: ReadonlySet<ChatItem["type"]> = new Set(["thought", "text", "activity", "answer"]);

/** Rows keep their identity while their item and spacing are unchanged. */
const rowsOf = new WeakMap<ChatItem, { first: boolean; gap: TranscriptRow["gap"]; row: TranscriptRow }>();

/** The rows of a transcript: its items as the chat shows them. */
export function transcriptRows(items: readonly Item[], working = false, known = true): TranscriptRow[] {
  const shown = chatItems(items, working, known);
  return shown.map((item, index) => {
    const first = index === 0;
    const before = shown[index - 1];
    const gap = before && TURN_PARTS.has(before.type) && TURN_PARTS.has(item.type) ? ("step" as const) : undefined;
    const cached = rowsOf.get(item);
    if (cached && cached.first === first && cached.gap === gap) return cached.row;
    const row: TranscriptRow = {
      key: item.key,
      item,
      first,
      ...(gap ? { gap } : {}),
      ...(!gap && TURN_PARTS.has(item.type) ? { lead: true } : {}),
    };
    rowsOf.set(item, { first, gap, row });
    return row;
  });
}

/** Rows arriving together fade in one after another, this far apart, all within `ENTER_LAST`. */
const ENTER_STAGGER = 45;
const ENTER_LAST = 360;
/** How long a row counts as arriving: mounted again later, it does not animate. */
const ENTER_FOR = 1_000;

/** Rows that just arrived at the end of the transcript, with their animation delays. */
function useArriving(rows: readonly TranscriptRow[]): ReadonlyMap<string, number> {
  const state = useRef<{ rows: readonly TranscriptRow[]; arriving: Map<string, { delay: number; until: number }> }>(
    undefined,
  );
  const now = performance.now();
  const current = state.current;
  if (!current) {
    state.current = { rows, arriving: new Map() };
    return new Map();
  }
  if (current.rows !== rows) {
    const last = current.rows.at(-1);
    if (last && rows.length > current.rows.length) {
      let at = rows.length - 1;
      while (at >= 0 && rows[at]?.key !== last.key) at--;
      const added = at >= 0 ? rows.slice(at + 1) : [];
      added.forEach((row, index) => {
        if (current.arriving.has(row.key)) return;
        const delay = Math.min(index * ENTER_STAGGER, ENTER_LAST);
        current.arriving.set(row.key, { delay, until: now + delay + ENTER_FOR });
      });
    }
    current.rows = rows;
  }
  const delays = new Map<string, number>();
  for (const [key, { delay, until }] of current.arriving) {
    if (until < now) current.arriving.delete(key);
    else delays.set(key, delay);
  }
  return delays;
}

// Only the rows in `range` are rendered (use-chat-scroll.ts); spacers stand for the others.
export const Messages = memo(function Messages({
  transcript,
  rows,
  list,
  range,
  earlier,
  onEarlier,
}: {
  transcript: Transcript;
  rows: readonly TranscriptRow[];
  list: TranscriptScroll;
  range: RowRange;
  /** The loaded history's top edge: older history exists ("more"), is being fetched ("loading"), or all of it is here. */
  earlier?: "more" | "loading" | "start";
  onEarlier?: () => void;
}) {
  const spacers = list.spacers(range);
  const arriving = useArriving(rows);
  const [slotHeights] = useState<SlotHeights>(() => new Map());
  return (
    <div className="messages">
      {/* One height in every state: the edge changing never moves the transcript under the reader. */}
      {earlier === "start" ? (
        <div className="history-edge">Start of conversation</div>
      ) : (
        earlier && (
          <button
            type="button"
            className={`history-edge earlier${earlier === "loading" ? " loading" : ""}`}
            disabled={earlier === "loading"}
            aria-busy={earlier === "loading"}
            onClick={onEarlier}
          >
            <span className="spinner" aria-hidden="true" />
            Earlier messages
          </button>
        )
      )}
      <div className="rows" ref={list.listRef} data-rows={rows.length}>
        <div className="row-space" ref={list.topRef} style={{ height: spacers.before }} />
        <SlotHeightsContext value={slotHeights}>
          {rows.slice(range.start, range.end + 1).map((row, offset) => {
            const index = range.start + offset;
            const delay = arriving.get(row.key);
            // The row after a finished wheel takes the place of its thought (activity/ThoughtSlot.tsx).
            const held = handoff(slotHeights, rows[index - 1], index === rows.length - 1, transcript.working);
            return (
              <div
                key={row.key}
                className={["row", row.first ? "first" : "", delay === undefined ? "" : "arriving"]
                  .filter(Boolean)
                  .join(" ")}
                style={
                  delay || held !== undefined
                    ? {
                        ...(delay ? { animationDelay: `${delay}ms` } : {}),
                        ...(held === undefined ? {} : { minHeight: held }),
                      }
                    : undefined
                }
                data-row={row.key}
                data-gap={row.first ? undefined : row.gap}
                data-lead={row.lead ? "" : undefined}
                data-handoff={held === undefined ? undefined : held ? "held" : "released"}
                ref={list.rowRef}
              >
                <ItemView item={row.item} />
              </div>
            );
          })}
        </SlotHeightsContext>
        <div className="row-space" ref={list.bottomRef} style={{ height: spacers.after }} />
      </div>
      {transcript.compactions.map((compaction) => (
        <output key={compaction.id} className="notice">
          {compaction.blocking ? "Compacting context…" : "Compacting context in background…"}
          {compaction.retry && ` Retrying: ${compaction.retry.error.slice(0, 200)}`}
        </output>
      ))}
      {transcript.retry && (
        <div className="notice">Provider error, retrying… {transcript.retry.error.slice(0, 200)}</div>
      )}
    </div>
  );
});
