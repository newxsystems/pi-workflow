// The sidebar's filters: the search text, the agents on and the Running switch, as one state and its sentences.
import type { SessionGroupsQuery } from "../data.ts";

export type Filters = { text: string; agents: string[]; running: boolean };

/** One filter state's identity; a change lets hand-closed items open again. */
export function filterKey(filters: Filters): string {
  return JSON.stringify([filters.text, [...filters.agents].sort(), filters.running]);
}

/** Whether anything narrows the list; with no filter an execution without sessions is shown too. */
export function hasFilters(filters: Filters): boolean {
  return filters.text !== "" || filters.agents.length > 0 || filters.running;
}

export function requestQuery(filters: Filters, cursor?: string): SessionGroupsQuery {
  return {
    ...(filters.text === "" ? {} : { text: filters.text }),
    ...(filters.agents.length === 0 ? {} : { agents: filters.agents }),
    ...(filters.running ? { running: true } : {}),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

/** Why the list is empty: the narrowest filter that left nothing. */
export function emptyText(filters: Filters): string {
  if (filters.text !== "") return `Nothing named “${filters.text}”`;
  const names = filters.agents.join(", ");
  if (filters.agents.length > 0 && filters.running) return `No running sessions of ${names}`;
  if (filters.agents.length > 0) return `No sessions of ${names}`;
  if (filters.running) return "No running sessions";
  return "No executions yet.";
}
