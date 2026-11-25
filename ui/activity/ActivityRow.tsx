// A block's compact activity row in the transcript: the latest step while it works, a one-line summary once done, and
// the latest thought in a slot below it. A tap opens the block's steps in the panel.
import { type ReactNode } from "react";
import { Elapsed, toggleActivity, useActivityPlace } from "./ActivitySheet.tsx";
import { CheckIcon, ChevronIcon, SparkIcon } from "./icons.tsx";
import { KindIcon, LabelText } from "./Label.tsx";
import { live, plain, type Step, summary, type WheelEntry, wheelThought } from "./model.ts";
import { ThoughtSlot } from "./ThoughtSlot.tsx";

/** The one face the row shows: what it is, its plain words for screen readers, and whether it failed. */
type Face = { label: string; content: ReactNode; failed?: boolean };

export function ActivityRow({
  rowKey,
  steps,
  entries = steps.map((step) => ({ kind: "call", step })),
  working,
  startedAt,
  endedAt,
}: {
  /** The row's key: the panel's selection names it. */
  rowKey: string;
  steps: readonly Step[];
  /** Everything on the wheel in order: thinking among the calls. */
  entries?: readonly WheelEntry[];
  working: boolean;
  startedAt?: number;
  endedAt?: number;
}) {
  const selected = useActivityPlace()?.row === rowKey;
  const last = entries.at(-1);
  let face: Face;
  if (working) {
    if (last?.kind === "thought")
      face = {
        label: last.live ? "Thinking…" : "Thought",
        content: (
          <>
            <SparkIcon />
            <span className="label-text">{last.live ? "Thinking…" : "Thought"}</span>
          </>
        ),
      };
    else if (last?.kind === "call") {
      const label = live(last.step);
      face = {
        label: plain(label),
        failed: last.step.status === "error",
        content: (
          <>
            <KindIcon kind={label.kind} />
            <LabelText label={label} />
          </>
        ),
      };
    } else
      face = {
        label: "Working",
        content: (
          <>
            <SparkIcon />
            <span className="label-text">Working…</span>
          </>
        ),
      };
  } else {
    const thought = entries.some((entry) => entry.kind === "thought");
    const calls = steps.length ? summary(steps, { failures: false }) : "";
    const done = thought
      ? ["Thought", calls.charAt(0).toLowerCase() + calls.slice(1)].filter(Boolean).join(", ")
      : calls || summary(steps);
    face = {
      label: `${done}. Show the steps`,
      content: (
        <>
          <CheckIcon />
          <span className="label-text">
            {done}
            <span className="label-extra">
              {" "}
              · {entries.length} {entries.length === 1 ? "step" : "steps"}
            </span>
          </span>
        </>
      ),
    };
  }
  return (
    <div className={`activity-block${selected ? " selected" : ""}`}>
      <div
        className="activity activity-turn"
        data-state={working ? "working" : "done"}
        onClick={() => toggleActivity(rowKey)}
      >
        <button
          type="button"
          className="activity-ticker"
          aria-label={`${face.label}. Show the steps`}
          aria-expanded={selected}
          onClick={(event) => {
            event.stopPropagation();
            toggleActivity(rowKey);
          }}
        >
          <span className="activity-face" data-negative={face.failed || undefined}>
            {face.content}
          </span>
        </button>
        <Elapsed startedAt={startedAt} endedAt={endedAt} working={working} />
        <span className="activity-chevron" aria-hidden="true">
          <ChevronIcon />
        </span>
      </div>
      <ThoughtSlot rowKey={rowKey} thought={wheelThought(entries, working)} working={working} />
    </div>
  );
}

