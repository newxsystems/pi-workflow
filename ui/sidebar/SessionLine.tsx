// One session line in the sidebar: its name, its agent, its state, and the way into its transcript.
import { agentLabel } from "../agent-label.ts";
import type { SessionGroupSession, SessionState } from "../data.ts";

export function SessionLine({
  session,
  execution,
  current,
  onChosen,
}: {
  session: SessionGroupSession;
  execution: number;
  current: boolean;
  onChosen: () => void;
}) {
  const state = session.state;
  return (
    <li>
      <a
        className="sidebar-session"
        href={`/ui/c/${session.conversation}?execution=${execution}`}
        aria-current={current ? "page" : undefined}
        onClick={onChosen}
      >
        <span className="sidebar-session-name">{session.session}</span>
        <span className="sidebar-session-agent">{session.agent === null ? "-" : agentLabel(session.agent)}</span>
        <span className={`status status-${stateClass(state)}`}>{state}</span>
      </a>
    </li>
  );
}

/** The existing status colours, where a finished session is the completed one. */
function stateClass(state: SessionState): string {
  return state === "done" ? "completed" : state;
}
