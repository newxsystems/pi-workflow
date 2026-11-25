// A transcript block's activity in the viewer's right-hand panel: steps expand in place, and a second tap on the
// same wheel or step closes it. The panel is state, not a route, so the three screens stay the only URLs.
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { clockTime, Time } from "../Time.tsx";
import { DetailProse, StepDetail } from "./Detail.tsx";
import { ChevronIcon, CommentIcon, SparkIcon } from "./icons.tsx";
import { KindIcon } from "./Label.tsx";
import { argumentOf, type ChatItem, describe, elapsed, plainText, sentence, stepState, type WheelEntry } from "./model.ts";

type Activity = Extract<ChatItem, { type: "activity" }>;
type Place = { row: string; step?: string };

let place: Place | undefined;
const listeners = new Set<() => void>();

function setPlace(next: Place | undefined): void {
  place = next;
  for (const listener of [...listeners]) listener();
}

/** Opens a block in the panel, optionally expanding the step selected on its wheel. */
export function openActivity(row: string, step?: string): void {
  setPlace({ row, ...(step ? { step } : {}) });
}

/** Opens it, or closes the panel when it still shows this block with the same step. */
export function toggleActivity(row: string, step?: string): void {
  if (place?.row === row && place.step === step) setPlace(undefined);
  else openActivity(row, step);
}

export function closeActivity(): void {
  setPlace(undefined);
}

export function useActivityPlace(): Place | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => place,
  );
}

/** A live duration, or the total once the run is done; unknown without either endpoint. */
export function Elapsed({ startedAt, endedAt, working }: { startedAt?: number; endedAt?: number; working: boolean }) {
  const time = useElapsed(startedAt, endedAt, working);
  if (time === undefined) return null;
  return <span className="activity-time">{time}</span>;
}

export function useElapsed(startedAt: number | undefined, endedAt: number | undefined, working: boolean) {
  const [mounted] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working]);
  const start = startedAt ?? (working ? mounted : undefined);
  const end = working ? now : endedAt;
  return start === undefined || end === undefined ? undefined : elapsed(end - start);
}

/** Keeps the selected block live even when its virtualized transcript row is offscreen. */
export function ActivityLayer({ rows }: { rows: readonly { item: ChatItem }[] }) {
  const selected = useActivityPlace();
  const item =
    selected &&
    (rows.find((row) => row.item.type === "activity" && row.item.key === selected.row)?.item ??
      (selected.step
        ? rows.find(
            (row) =>
              row.item.type === "activity" &&
              (row.item.steps.some((step) => step.id === selected.step) ||
                row.item.entries?.some((entry) => entry.kind !== "call" && entry.id === selected.step)),
          )?.item
        : undefined));
  if (!selected || item?.type !== "activity") return null;
  return <ActivityPanel key={item.key} activity={item} place={selected} />;
}

const WORDS = { thought: "Thought", text: "Note" } as const;

function ActivityPanel({ activity, place }: { activity: Activity; place: Place }) {
  const entries = activity.entries ?? activity.steps.map((step): WheelEntry => ({ kind: "call", step }));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(place.step ? [place.step] : []));
  const time = useElapsed(activity.startedAt, activity.endedAt, activity.working);
  const count = `${entries.length} ${entries.length === 1 ? "step" : "steps"}`;
  const meta = [count, time].filter(Boolean).join(" · ");
  // A different face selected on the same block's wheel reveals that step without closing other details.
  useEffect(() => {
    if (place.step) setOpen((before) => (before.has(place.step!) ? before : new Set(before).add(place.step!)));
  }, [place.step]);
  return (
    <aside className="activity-panel" aria-label="Activity">
      <header className="activity-panel-head">
        <h2>Activity</h2>
        <span>{meta}</span>
        <button type="button" onClick={closeActivity} aria-label="Close activity">
          <ChevronIcon />
        </button>
      </header>
      <div className="activity-panel-body">
        <StepList
          entries={entries}
          expanded={open}
          onStep={(id) =>
            setOpen((before) => {
              const next = new Set(before);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
        />
        {!entries.length && <p className="empty-note">Working…</p>}
      </div>
    </aside>
  );
}

/**
 * A block's steps, each under its state and, where the clock shows another minute than the step before it, its time.
 * Their details expand beneath their headers.
 */
export function StepList({
  entries,
  onStep,
  expanded,
}: {
  entries: readonly WheelEntry[];
  onStep: (id: string) => void;
  expanded?: ReadonlySet<string>;
}) {
  let shownTime: string | undefined;
  return (
    <ul className="step-list">
      {entries.map((entry) => {
        const step = entry.kind === "call" ? entry.step : undefined;
        const at = step?.tool.at;
        const label = at === undefined ? undefined : clockTime(at);
        const time = label === shownTime ? undefined : at;
        if (label) shownTime = label;
        const id = entry.kind === "call" ? entry.step.id : entry.id;
        const open = expanded?.has(id) ?? false;
        const words = step ? describe(step).label : undefined;
        const name = words?.verb ?? step?.tool.name;
        const argument = step
          ? (words?.object ?? argumentOf(step.tool))
          : plainText(sentence(entry.kind !== "call" ? entry.text : ""));
        const icon: ReactNode = step ? (
          <KindIcon kind={words?.kind ?? "tool"} />
        ) : entry.kind === "thought" ? (
          <SparkIcon />
        ) : (
          <CommentIcon />
        );
        return (
          <li
            key={id}
            data-step-id={id}
            data-state={step?.status ?? "done"}
            data-kind={entry.kind === "call" ? undefined : entry.kind}
          >
            <button type="button" className="step-row" onClick={() => onStep(id)} aria-expanded={expanded ? open : undefined}>
              <span className="step-icon">{icon}</span>
              <span className="step-words">
                <span className="step-name">{name ?? WORDS[entry.kind === "thought" ? "thought" : "text"]}</span>
                {argument && <span className="step-argument">{argument}</span>}
              </span>
              <span className="step-end">
                <span className="step-state" data-state={step?.status ?? "done"}>
                  {step ? stepState(step) : entry.kind !== "call" && entry.live ? "● thinking" : ""}
                </span>
                {time !== undefined && <Time at={time} className="step-time" />}
              </span>
              <span className="step-chevron" aria-hidden="true">
                <ChevronIcon size={16} />
              </span>
            </button>
            {open && (
              <div className="activity-detail">
                {step ? (
                  <StepDetail step={step} />
                ) : entry.kind !== "call" ? (
                  <DetailProse text={entry.text} />
                ) : null}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
