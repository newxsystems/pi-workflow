// The first screen: executions newest first, filtered by workflow and status, refreshed every two seconds.
import { useEffect, useRef, useState } from "react";
import { type ExecutionPage, type ExecutionRow, getJson, problemText, usePoll, type WorkflowInfo } from "../data.ts";
import { money } from "../money.ts";
import { tokens } from "../tokens.ts";

const STATUSES = ["running", "waiting", "idle", "completed", "failed", "cancelled"] as const;
const PAGE_SIZE = 100;

export function Executions() {
  const [workflow, setWorkflow] = useState("");
  const [status, setStatus] = useState("");
  const workflows = usePoll("workflows", () => getJson<WorkflowInfo[]>("/workflows"));
  // One option per workflow name, however many versions it has.
  const names = [...new Set((workflows.data ?? []).map((entry) => entry.name))].sort((left, right) =>
    left.localeCompare(right),
  );
  return (
    <section className="screen">
      <header className="screen-head">
        <h1>Executions</h1>
      </header>
      <div className="filters">
        <label>
          Workflow
          <select value={workflow} onChange={(event) => setWorkflow(event.target.value)}>
            <option value="">All</option>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All</option>
            {STATUSES.map((each) => (
              <option key={each} value={each}>
                {each}
              </option>
            ))}
          </select>
        </label>
      </div>
      {workflows.error !== undefined && <p className="notice error">{workflows.error}</p>}
      <ExecutionResults key={`${workflow}:${status}`} workflow={workflow} status={status} />
    </section>
  );
}

/** One filter's executions: the shown pages are rebuilt in order, and "Show more" adds one page. */
function ExecutionResults({ workflow, status }: { workflow: string; status: string }) {
  const [rows, setRows] = useState<ExecutionRow[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [pages, setPages] = useState(1);
  const [moreLoading, setMoreLoading] = useState(false);
  const [moreError, setMoreError] = useState<string | undefined>();
  const first = usePoll(`executions:${workflow}:${status}`, (signal) => {
    const params = query(workflow, status);
    return getJson<ExecutionPage>(`/executions?${params.toString()}`, signal);
  });
  const latest = useRef(first.data);
  latest.current = first.data;
  const pageCount = useRef(pages);
  pageCount.current = pages;
  const refreshing = useRef(false);
  const queued = useRef(false);
  const alive = useRef(true);

  useEffect(() => () => {
    alive.current = false;
  }, []);

  /** Fetch the first page and every shown later page again, oldest page last; one refresh runs at a time. */
  const refresh = async (): Promise<void> => {
    if (refreshing.current) {
      queued.current = true;
      return;
    }
    refreshing.current = true;
    try {
      const data = latest.current;
      if (data === undefined) {
        setMoreLoading(false);
        return;
      }
      let next = data.cursor;
      let collected: ExecutionRow[] = [...data.executions];
      for (let shown = 1; shown < pageCount.current && next !== undefined; shown++) {
        const params = query(workflow, status);
        params.set("cursor", next);
        const page = await getJson<ExecutionPage>(`/executions?${params.toString()}`);
        if (!alive.current) return;
        collected = appendRows(page.executions, collected);
        next = page.cursor;
      }
      if (!alive.current) return;
      setRows(collected);
      setCursor(next);
      setMoreError(undefined);
      if (!queued.current) setMoreLoading(false);
    } catch (error) {
      if (!alive.current) return;
      setMoreError(problemText(error));
      if (!queued.current) setMoreLoading(false);
    } finally {
      refreshing.current = false;
      if (queued.current) {
        queued.current = false;
        if (alive.current) void refresh();
      }
    }
  };

  useEffect(() => {
    if (first.data === undefined) return;
    void refresh();
  }, [first.data, pages]);

  const loadMore = (): void => {
    if (cursor === undefined || moreLoading) return;
    setMoreLoading(true);
    setMoreError(undefined);
    setPages((shown) => shown + 1);
  };

  const error = first.error ?? moreError;
  return (
    <>
      {first.data !== undefined && first.data.pending > 0 && (
        <p className="quiet">index catching up: {first.data.pending}</p>
      )}
      {error !== undefined && <p className="notice error">{error}</p>}
      {first.data === undefined ? (
        error === undefined && <p className="quiet">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="quiet">No executions yet.</p>
      ) : (
        <>
          <ul className="execution-list">
            {rows.map((execution) => (
              <li key={execution.id}>
                <a className="execution-row" href={`/ui/e/${execution.id}`}>
                  <span className="execution-name">
                    {execution.workflow}@{execution.version}
                    <span className={`status status-${execution.status}`}>{execution.status}</span>
                    {execution.pausedAt !== null && <span className="status">paused</span>}
                  </span>
                  <span className="execution-meta">
                    {new Date(execution.created).toLocaleString()}
                    {execution.duration !== null && ` · ${formatDuration(execution.duration)}`}
                    {execution.sessions > 0 &&
                      ` · ${execution.sessions} session${execution.sessions === 1 ? "" : "s"} · ${tokens(execution.tokens)} tokens · ${money(execution.cost)}`}
                    {execution.retryOf !== null && ` · retry of #${execution.retryOf}`}
                    {execution.retriedBy !== null && ` · retried as #${execution.retriedBy}`}
                  </span>
                  {Object.keys(execution.tags).length > 0 && (
                    <span className="tags">
                      {Object.entries(execution.tags).map(([key, value]) => (
                        <span key={key} className="tag">
                          {key}={value}
                        </span>
                      ))}
                    </span>
                  )}
                  {execution.error !== null && <span className="row-error">{firstLine(execution.error)}</span>}
                </a>
              </li>
            ))}
          </ul>
          {cursor !== undefined && (
            <button type="button" className="show-more" disabled={moreLoading} onClick={loadMore}>
              {moreLoading ? "Loading…" : "Show more"}
            </button>
          )}
        </>
      )}
    </>
  );
}

function query(workflow: string, status: string): URLSearchParams {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (workflow !== "") params.set("workflow", workflow);
  if (status !== "") params.set("status", status);
  return params;
}

/** A later page's rows, without one already shown. */
function appendRows(fresh: readonly ExecutionRow[], before: readonly ExecutionRow[]): ExecutionRow[] {
  const shown = new Set(before.map((execution) => execution.id));
  return [...before, ...fresh.filter((execution) => !shown.has(execution.id))];
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim()) ?? text;
}
