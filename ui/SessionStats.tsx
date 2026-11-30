// The session footer: cost, cache reuse, pending reminders and the estimated context, never a model or thinking control.
import type { Usage } from "@earendil-works/pi-ai";
import type { ReminderRow, SessionContext, SessionUsage } from "./data.ts";
import { money } from "./money.ts";
import { Reminders } from "./Reminders.tsx";
import { cacheHitRate } from "./runtime/conversation-stats.ts";
import { tokens } from "./tokens.ts";

function usageTitle(usage: SessionUsage): string {
  return [
    `input ${usage.input.toLocaleString()}`,
    `output ${usage.output.toLocaleString()}`,
    `cache read ${usage.cacheRead.toLocaleString()}`,
    `cache write ${usage.cacheWrite.toLocaleString()}`,
    `reasoning ${usage.reasoning.toLocaleString()}`,
    `cost ${money(usage.cost)}`,
  ].join(" · ");
}

function cacheTitle(usage: Usage | undefined): string {
  return usage === undefined
    ? "No assistant response in this session yet"
    : `Cache hit rate of the latest assistant response: input ${usage.input.toLocaleString()} · cache read ${usage.cacheRead.toLocaleString()} · cache write ${usage.cacheWrite.toLocaleString()}`;
}

function ContextBar({ context }: { context: SessionContext | undefined }) {
  if (context === undefined) {
    return (
      <div className="context-usage">
        <span className="session-stat">context —</span>
      </div>
    );
  }
  const { used } = context;
  const shownLimit = context.limit !== null && context.limit > 0 ? context.limit : undefined;
  const percent = shownLimit === undefined ? undefined : Math.round((used / shownLimit) * 100);
  const filled = percent === undefined ? 0 : Math.min(100, Math.max(0, percent));
  const label = percent === undefined || shownLimit === undefined ? `${tokens(used)} context` : `${percent}%/${tokens(shownLimit)}`;
  const title = shownLimit === undefined
    ? `Estimated active context: ${used.toLocaleString()} tokens; the model's window is unknown`
    : `Estimated active context: ${used.toLocaleString()} / ${shownLimit.toLocaleString()} tokens`;
  return (
    <div className="context-usage" title={title}>
      {percent !== undefined && shownLimit !== undefined && (
        <progress
          className="context-track"
          aria-label="Estimated active context usage"
          value={filled}
          max={100}
          aria-valuetext={`${percent}% of ${shownLimit.toLocaleString()} tokens`}
        >
          {percent}%
        </progress>
      )}
      <span className="session-stat">{label}</span>
    </div>
  );
}

/** What a session has spent and how full its active context is. */
export function SessionStats({
  usage,
  latestUsage,
  context,
  reminders,
}: {
  usage: SessionUsage | undefined;
  latestUsage: Usage | undefined;
  context: SessionContext | undefined;
  reminders: readonly ReminderRow[];
}) {
  const hit = latestUsage === undefined ? undefined : cacheHitRate(latestUsage);
  return (
    <footer className="session-stats" aria-label="Session usage">
      <div className="session-stats-line">
        <span className="session-stat" title={cacheTitle(latestUsage)}>
          chr {hit === undefined ? "—" : `${Math.round(hit * 100)}%`}
        </span>
        <span className="session-stat-sep">·</span>
        <span className="session-stat" title={usage === undefined ? "No usage recorded for this session" : usageTitle(usage)}>
          {usage === undefined ? "— tok" : `${tokens(usage.totalTokens)} tok`}
        </span>
        {reminders.length > 0 && <span className="session-stat-sep">·</span>}
        <Reminders reminders={reminders} />
        <span className="session-stat cost" title={usage === undefined ? "No cost recorded for this session" : `Session total cost: ${usageTitle(usage)}`}>
          {usage === undefined ? "—" : money(usage.cost)}
        </span>
      </div>
      <ContextBar context={context} />
    </footer>
  );
}
