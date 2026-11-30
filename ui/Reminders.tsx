// The session's reminders in the UI: the footer's count with a hover card listing each pending reminder, its time and
// the time left, and the trigger section in a `remind` call's detail in the activity panel.
import { createContext, useContext, useEffect, useState } from "react";
import type { ReminderRow } from "./data.ts";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./HoverCard.tsx";

function clock(at: number): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return sameDay ? time : `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

/** `in 4:05`, `in 2h 03m`, `in 3d 4h`; a due reminder that has not fired yet reads `firing…`. */
function left(ms: number): string {
  if (ms <= 0) return "firing…";
  const seconds = Math.ceil(ms / 1_000);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const rest = seconds % 60;
  if (days > 0) return `in ${days}d ${hours}h`;
  if (hours > 0) return `in ${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `in ${minutes}:${String(rest).padStart(2, "0")}`;
}

/** The current time, once a second while mounted, so the countdowns move between polls. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function ReminderList({ reminders }: { reminders: readonly ReminderRow[] }) {
  const now = useNow();
  return (
    <>
      <div className="hover-card-title">Reminders ({reminders.length})</div>
      <ul className="reminder-list">
        {reminders.map((reminder) => (
          <li key={reminder.id} className="reminder-row">
            <span className="reminder-note" title={reminder.note}>
              {reminder.note}
            </span>
            <span className="reminder-time">{clock(reminder.dueAt)}</span>
            <span className="reminder-left">{left(reminder.dueAt - now)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Nothing without pending reminders; otherwise `n reminders`, with the list on hover or focus. */
export function Reminders({ reminders }: { reminders: readonly ReminderRow[] }) {
  if (reminders.length === 0) return null;
  return (
    <HoverCard>
      <HoverCardTrigger className="session-stat reminders-chip" aria-label={`${reminders.length} pending reminders`}>
        {reminders.length === 1 ? "1 reminder" : `${reminders.length} reminders`}
      </HoverCardTrigger>
      <HoverCardContent className="reminders-card">
        <ReminderList reminders={reminders} />
      </HoverCardContent>
    </HoverCard>
  );
}

/** This session's reminders by id, every status, for the activity panel; the session screen provides it. */
export const SessionReminders = createContext<ReadonlyMap<string, ReminderRow>>(new Map());

/** The reminder a successful `remind` call set, from its output `Reminder set: {"reminderId":…,"at":…}`. */
function setBy(output: string): { id: string; at: number } | undefined {
  const start = output.indexOf("{");
  if (start === -1) return undefined;
  try {
    const value = JSON.parse(output.slice(start)) as { reminderId?: unknown; at?: unknown }; // the tool's own JSON
    if (typeof value.reminderId !== "string" || typeof value.at !== "string") return undefined;
    const at = Date.parse(value.at);
    return Number.isNaN(at) ? undefined : { id: value.reminderId, at };
  } catch {
    return undefined;
  }
}

function TriggerText({ id, at }: { id: string; at: number }) {
  const now = useNow();
  const record = useContext(SessionReminders).get(id);
  const due = record?.dueAt ?? at;
  const status = record?.status ?? (due > now ? "pending" : undefined);
  const state =
    status === "fired" ? "fired" : status === "cancelled" ? "cancelled" : status === "pending" ? left(due - now) : "due";
  return (
    <div className="reminder-trigger">
      <span className="reminder-trigger-time">{clock(due)}</span>
      <span className="reminder-trigger-state" data-status={status ?? "unknown"}>
        {state}
      </span>
    </div>
  );
}

/** A `remind` call's detail section: when it triggers and how long is left, or that it fired or was cancelled. */
export function ReminderTrigger({ name, output, failed }: { name: string; output: string; failed: boolean }) {
  if (name !== "remind" || failed) return null;
  const reminder = setBy(output);
  if (reminder === undefined) return null;
  return (
    <section className="detail-section">
      <p className="detail-label">Triggers</p>
      <TriggerText id={reminder.id} at={reminder.at} />
    </section>
  );
}
