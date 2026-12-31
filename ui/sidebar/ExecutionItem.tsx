// One workflow execution in the sidebar: its name, then its total cost, start time, status and running count.
import { useState } from "react";
import { problemText, retryRun, type SessionGroupRow } from "../data.ts";
import { ChevronIcon } from "../icons.tsx";
import { money } from "../money.ts";
import { navigate } from "../router.ts";
import { Time } from "../Time.tsx";
import { SessionLine } from "./SessionLine.tsx";

export function ExecutionItem({
  group,
  expanded,
  marked,
  current,
  currentSession,
  onToggle,
  onSession,
  onName,
}: {
  group: SessionGroupRow;
  expanded: boolean;
  /** The execution of the screen in the address line, so its item is set apart. */
  marked: boolean;
  /** The address line names this execution itself. */
  current: boolean;
  currentSession: number | undefined;
  onToggle: (id: number) => void;
  onSession: () => void;
  /** Choosing the name closes the drawer below 900 px, like a session line. */
  onName: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const [retriedId, setRetriedId] = useState<number | null>(null);
  const [retryError, setRetryError] = useState<string | undefined>();
  const retriedBy = group.retriedBy ?? retriedId;
  const canRetry = (group.status === "failed" || group.status === "cancelled") && retriedBy === null;

  const onRetry = async (): Promise<void> => {
    if (retrying) return;
    setRetrying(true);
    setRetryError(undefined);
    try {
      const answer = await retryRun(group.id);
      setRetriedId(answer.id);
      onName();
      navigate(`/ui/e/${answer.id}`);
    } catch (caught) {
      setRetryError(problemText(caught));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <li className="sidebar-group" data-current={marked ? "true" : undefined}>
      <div className="sidebar-item">
        {group.sessions > 0 ? (
          <button
            type="button"
            className="sidebar-arrow"
            aria-expanded={expanded}
            aria-label={`${group.workflow}@${group.version} ${group.startKey}`}
            onClick={() => onToggle(group.id)}
          >
            <ChevronIcon size={14} />
          </button>
        ) : (
          <span className="sidebar-arrow" aria-hidden="true" />
        )}
        <div className="sidebar-item-body">
          <div className="sidebar-item-head">
            <a
              className="sidebar-name"
              href={`/ui/e/${group.id}`}
              aria-current={current ? "page" : undefined}
              onClick={onName}
              title={`${group.workflow}@${group.version} ${group.startKey}`}
            >
              {group.lead ?? `${group.workflow}@${group.version}`}
            </a>
            {group.running > 0 && (
              <span className="sidebar-running" title={`${group.running} session${group.running === 1 ? "" : "s"} running`}>
                ● {group.running}
              </span>
            )}
          </div>
          <div className="sidebar-meta">
            <span className="sidebar-key">{group.startKey}</span>
          </div>
          <div className="sidebar-meta">
            <span className="sidebar-cost">{money(group.cost)}</span>
            <Time at={group.created} />
            <span className={`status status-${group.status}`}>{group.status}</span>
            {group.pausedAt !== null && <span className="status">paused</span>}
            {retriedBy !== null ? (
              <a
                className="sidebar-retried"
                href={`/ui/e/${retriedBy}`}
                onClick={onName}
                title={`Retried as execution ${retriedBy}`}
              >
                retried
              </a>
            ) : (
              canRetry && (
                <button
                  type="button"
                  className="sidebar-retry"
                  disabled={retrying}
                  onClick={() => void onRetry()}
                  title={`Retry execution ${group.id}`}
                >
                  {retrying ? "…" : "Retry"}
                </button>
              )
            )}
          </div>
          {retryError !== undefined && <div className="sidebar-retry-error">{retryError}</div>}
        </div>
      </div>
      {expanded && group.sessions > 0 && (
        <ul className="sidebar-sessions">
          {group.items.map((session) => (
            <SessionLine
              key={session.conversation}
              session={session}
              execution={group.id}
              current={session.conversation === currentSession}
              onChosen={onSession}
            />
          ))}
          {group.more > 0 && <li className="sidebar-more">{group.more} more</li>}
        </ul>
      )}
    </li>
  );
}
