// The session agent's display name: the internal name without the research prefix.
const PREFIX = "researcher-";

export function agentLabel(name: string): string {
  return name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name;
}
