// The sidebar's toggles: one per agent, several at once, then the Running switch.
import { agentLabel } from "../agent-label.ts";
export function FilterToggles({
  agents,
  selected,
  running,
  onAgent,
  onRunning,
}: {
  agents: readonly string[];
  selected: readonly string[];
  running: boolean;
  onAgent: (agent: string) => void;
  onRunning: () => void;
}) {
  return (
    <div className="sidebar-filters" role="group" aria-label="Session filters">
      {agents.map((agent) => (
        <button
          key={agent}
          type="button"
          className="sidebar-toggle"
          aria-pressed={selected.includes(agent)}
          onClick={() => onAgent(agent)}
        >
          {agentLabel(agent)}
        </button>
      ))}
      <button type="button" className="sidebar-toggle" aria-pressed={running} onClick={onRunning}>
        ● Running
      </button>
    </div>
  );
}
