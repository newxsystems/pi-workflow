// The sidebar's polled data: the shown pages of session groups, in order, and the agents that have sessions.
import { useCallback, useEffect, useRef, useState } from "react";
import { getAgents, getSessionGroups, problemText, type SessionGroupRow } from "../data.ts";
import { filterKey, requestQuery, type Filters } from "./filters.ts";

const PAGE_MS = 2_000;
const PAGE_SIZE = 50;

export type SidebarData = {
  groups: SessionGroupRow[];
  agents: string[];
  cursor: string | undefined;
  /** Changes the index has not caught up with; a non-empty answer with no rows is still being indexed. */
  pending: number;
  error: string | undefined;
  /** A read is on its way; the shown rows stay until it lands. */
  loading: boolean;
  /** Show more was pressed and its pages are still on their way. */
  adding: boolean;
  loadMore(): void;
};

export function useSidebarData(filters: Filters, open: boolean): SidebarData {
  const [groups, setGroups] = useState<SessionGroupRow[]>([]);
  const [agents, setAgents] = useState<string[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const openRef = useRef(open);
  openRef.current = open;
  /** How many pages the user asked for; a filter change goes back to one. */
  const pagesRef = useRef(1);
  const lastKey = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const running = useRef(false);
  const queued = useRef(false);
  const alive = useRef(true);
  const controller = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => {
    alive.current = false;
  }, []);

  /** Reads pages 1..`pagesRef.current` again and replaces the shown rows; one read runs at a time. */
  const load = useCallback(async (): Promise<void> => {
    // A closed sidebar neither polls nor keeps a queued poll alive.
    if (!openRef.current) return;
    if (running.current) {
      queued.current = true;
      return;
    }
    running.current = true;
    const generationAtStart = generation.current;
    const targetPages = pagesRef.current;
    const abort = new AbortController();
    controller.current = abort;
    setLoading(true);
    try {
      const names = getAgents(abort.signal).then(
        (value) => value,
        () => undefined,
      );
      const first = await getSessionGroups(
        { ...requestQuery(filtersRef.current), limit: PAGE_SIZE },
        abort.signal,
      );
      const agentNames = await names;
      if (!alive.current || generationAtStart !== generation.current) return;
      const found: SessionGroupRow[] = [...first.groups];
      let next = first.cursor;
      for (let page = 1; page < pagesRef.current && next !== undefined; page++) {
        const later = await getSessionGroups(
          { ...requestQuery(filtersRef.current), limit: PAGE_SIZE, cursor: next },
          abort.signal,
        );
        if (!alive.current || generationAtStart !== generation.current) return;
        found.push(...later.groups);
        next = later.cursor;
      }
      // New executions shift the page boundaries; a row that appeared on two pages is shown once.
      const shown = new Set<number>();
      const rows = found.filter((group) => {
        if (shown.has(group.id)) return false;
        shown.add(group.id);
        return true;
      });
      setGroups(rows);
      setCursor(next);
      setPending(first.pending);
      // A failed or aborted /agents read keeps the toggles it had.
      if (agentNames !== undefined) setAgents(agentNames);
      setError(undefined);
    } catch (failure) {
      if (alive.current && generationAtStart === generation.current && !abort.signal.aborted) {
        setError(problemText(failure));
      }
    } finally {
      running.current = false;
      if (controller.current === abort) controller.current = undefined;
      if (!alive.current) return;
      if (generationAtStart === generation.current) {
        setLoading(false);
        if (pagesRef.current === targetPages) setAdding(false);
      }
      if (queued.current) {
        queued.current = false;
        void load();
      }
    }
  }, []);

  const key = filterKey(filters);
  useEffect(() => {
    generation.current += 1;
    if (lastKey.current !== key) {
      lastKey.current = key;
      pagesRef.current = 1;
      setAdding(false);
    }
    controller.current?.abort();
    if (!open) return;
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, PAGE_MS);
    const onVisible = (): void => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      controller.current?.abort();
    };
  }, [key, open, load]);

  const loadMore = useCallback((): void => {
    pagesRef.current += 1;
    setAdding(true);
    void load();
  }, [load]);

  return { groups, agents, cursor, pending, error, loading, adding, loadMore };
}
