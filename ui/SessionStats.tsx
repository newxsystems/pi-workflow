// The session footer: cost, cache reuse and the estimated context, never a model or thinking control.
import type { Usage } from "@earendil-works/pi-ai";
import type { SessionContext, SessionUsage } from "./data.ts";
import { cacheHitRate } from "./runtime/conversation-stats.ts";

function cost(value: number): string {
  return value >= 1 ? `$${value.toFixed(2)}` : value >= 0.01 ? `$${value.toFixed(3)}` : `$${value.toFixed(4)}`;
}

function tokens(value: number): string {
  return value < 1_000
    ? String(value)
    : value < 1_000_000
      ? `${(value / 1_000).toFixed(1)}k`
      : `${(value / 1e6).toFixed(2)}M`;
}

function usageTitle(usage: SessionUsage): string {
  return [
    `input ${usage.input.toLocaleString()}`,
    `output ${usage.output.toLocaleString()}`,
    `cache read ${usage.cacheRead.toLocaleString()}`,
    `cache write ${usage.cacheWrite.toLocaleString()}`,
    `reasoning ${usage.reasoning.toLocaleString()}`,
    `cost ${cost(usage.cost)}`,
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
}: {
  usage: SessionUsage | undefined;
  latestUsage: Usage | undefined;
  context: SessionContext | undefined;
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
        <span className="session-stat cost" title={usage === undefined ? "No cost recorded for this session" : `Session total cost: ${usageTitle(usage)}`}>
          {usage === undefined ? "—" : cost(usage.cost)}
        </span>
      </div>
      <ContextBar context={context} />
    </footer>
  );
}
