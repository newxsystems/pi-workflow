// The session footer's reminder count, with a hover card listing each pending reminder, its time and the time left.
import { useEffect, useState } from "react";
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
