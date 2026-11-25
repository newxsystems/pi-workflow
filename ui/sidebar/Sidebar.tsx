// The sidebar beside every screen: search, filters, and workflow executions that open to their sessions.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRoute } from "../router.ts";
import { ExecutionItem } from "./ExecutionItem.tsx";
import { FilterToggles } from "./FilterToggles.tsx";
import { emptyText, filterKey, hasFilters, type Filters } from "./filters.ts";
import { SidebarSearch } from "./SidebarSearch.tsx";
import {
  readAgents,
  readExpanded,
  readRunning,
  readSearch,
  writeAgents,
  writeExpanded,
  writeRunning,
  writeSearch,
} from "./storage.ts";
import { useSidebarData } from "./use-sidebar-data.ts";

const DRAWER = "(max-width: 899px)";

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const route = useRoute();
  const [filters, setFilters] = useState<Filters>(() => ({
    text: readSearch(),
    agents: readAgents(),
    running: readRunning(),
  }));
  const [expanded, setExpanded] = useState<Set<number>>(() => readExpanded());
  // Items the user closed by hand while a filter was on; the next filter change opens them again.
  const [closed, setClosed] = useState<Set<number>>(() => new Set());
  const data = useSidebarData(filters, open);
  const key = filterKey(filters);

  useEffect(() => setClosed(new Set()), [key]);
  useEffect(() => writeExpanded(expanded), [expanded]);
  useEffect(() => writeAgents(filters.agents), [filters.agents]);
  useEffect(() => writeRunning(filters.running), [filters.running]);
  useEffect(() => writeSearch(filters.text), [filters.text]);

  // The drawer takes the keyboard when it opens and gives it back to the bar button when it closes.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && window.matchMedia(DRAWER).matches) {
      document.getElementById("sidebar-search")?.focus();
    } else if (!open && wasOpen.current) {
      document.getElementById("sidebar-button")?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  const setText = useCallback((text: string): void => {
    setFilters((before) => (before.text === text ? before : { ...before, text }));
  }, []);

  const toggleAgent = useCallback((agent: string): void => {
    setFilters((before) => ({
      ...before,
      agents: before.agents.includes(agent)
        ? before.agents.filter((name) => name !== agent)
        : [...before.agents, agent],
    }));
  }, []);

  const toggleRunning = useCallback((): void => {
    setFilters((before) => ({ ...before, running: !before.running }));
  }, []);

  // The execution of the open screen: the route's own, or the one the session's link names or its group has.
  const sessionExecution = useMemo((): number | undefined => {
    if (route.name !== "session") return undefined;
    const named = new URLSearchParams(location.search).get("execution");
    if (named !== null && /^\d+$/.test(named)) return Number(named);
    return data.groups.find((group) =>
      group.items.some((session) => session.conversation === route.conversation),
    )?.id;
  }, [route, data.groups]);
  const markedExecution = route.name === "execution" ? route.id : sessionExecution;
  const currentSession = route.name === "session" ? route.conversation : undefined;

  // Opening an execution or one of its sessions shows it expanded; the stored choice stays for later.
  useEffect(() => {
    if (markedExecution === undefined) return;
    setExpanded((before) => (before.has(markedExecution) ? before : new Set(before).add(markedExecution)));
  }, [markedExecution, currentSession]);

  const isExpanded = (id: number): boolean =>
    hasFilters(filters) ? !closed.has(id) : expanded.has(id);

  const toggle = useCallback(
    (id: number): void => {
      if (hasFilters(filters)) {
        setClosed((before) => {
          const next = new Set(before);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        return;
      }
      setExpanded((before) => {
        const next = new Set(before);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [filters],
  );

  // Escape closes the drawer; the search field clears itself instead.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      // The search field stops an Escape that clears text; one with nothing to clear closes the drawer here.
      if (event.key !== "Escape") return;
      if (!window.matchMedia(DRAWER).matches) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const chosen = useCallback((): void => {
    if (window.matchMedia(DRAWER).matches) onClose();
  }, [onClose]);

  // A stored toggle may name an agent whose sessions are not on the drawn page; it keeps its button.
  const names = useMemo(() => {
    const merged = new Set([...data.agents, ...filters.agents]);
    return [...merged].sort((left, right) => left.localeCompare(right));
  }, [data.agents, filters.agents]);

  return (
    <aside className="sidebar" id="sidebar" aria-label="Sessions" hidden={!open}>
      <SidebarSearch initial={filters.text} onText={setText} />
      <FilterToggles
        agents={names}
        selected={filters.agents}
        running={filters.running}
        onAgent={toggleAgent}
        onRunning={toggleRunning}
      />
      <div className="sidebar-list" aria-busy={data.loading}>
        {data.error !== undefined && <p className="notice error">{data.error}</p>}
        {data.groups.length === 0 ? (
          data.error !== undefined ? null : data.pending > 0 ? (
            <p className="quiet centered">Indexing…</p>
          ) : data.loading ? (
            <p className="quiet centered">Loading…</p>
          ) : (
            <p className="quiet centered">{emptyText(filters)}</p>
          )
        ) : (
          <ul className="sidebar-groups">
            {data.groups.map((group) => (
              <ExecutionItem
                key={group.id}
                group={group}
                expanded={isExpanded(group.id)}
                marked={group.id === markedExecution}
                current={route.name === "execution" && route.id === group.id}
                currentSession={currentSession}
                onToggle={toggle}
                onSession={chosen}
                onName={chosen}
              />
            ))}
          </ul>
        )}
        {data.cursor !== undefined && (
          <button type="button" className="show-more" disabled={data.adding} onClick={data.loadMore}>
            {data.adding ? "Loading…" : "Show more"}
          </button>
        )}
      </div>
    </aside>
  );
}
