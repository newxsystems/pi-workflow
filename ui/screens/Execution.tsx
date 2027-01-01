// One execution: the run tree first, then its sessions grouped by run; refreshed every two seconds.
import { useState } from "react";
import { agentLabel } from "../agent-label.ts";
import type { Execution, ExecutionOperation, ExecutionRun, SessionsResult, SessionInfo } from "../data.ts";
import { getJson, problemText, retryRun, usePoll } from "../data.ts";
import { money } from "../money.ts";
import { navigate } from "../router.ts";
import { tokens } from "../tokens.ts";
import { Time } from "../Time.tsx";

export function Execution({ id }: { id: number }) {
  const execution = usePoll(`execution:${id}`, (signal) => getJson<Execution>(`/runs/${id}`, signal));
  const sessions = usePoll(`execution-sessions:${id}`, (signal) => getJson<SessionsResult>(`/runs/${id}/sessions`, signal));
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | undefined>();
  const error = retryError ?? execution.error ?? sessions.error;
  const total = sessionTotal(sessions.data);
  const workflows = new Map<number, string>();
  for (const run of execution.data?.runs ?? []) collectWorkflows(run, workflows);
  const root = execution.data?.runs[0];
  const canRetry =
    root !== undefined &&
    (root.status === "failed" || root.status === "cancelled") &&
    root.retriedBy === null;

  const onRetry = async (): Promise<void> => {
    if (root === undefined || retrying) return;
    setRetrying(true);
    setRetryError(undefined);
    try {
      const answer = await retryRun(root.id);
      navigate(`/ui/e/${answer.id}`);
    } catch (caught) {
      setRetryError(problemText(caught));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section className="screen">
      <nav className="crumbs">
        <a href="/ui/">Executions</a>
        <span>/</span>
        <span>Execution {id}</span>
      </nav>
      <header className="screen-head">
        <h1>{root?.workflow ?? "Execution"}</h1>
        <div className="screen-actions">
          {root?.trigger?.kind === "retry" && root.trigger.ref !== undefined && (
            <a className="quiet" href={`/ui/e/${root.trigger.ref}`}>
              retry of #{root.trigger.ref}
            </a>
          )}
          {root !== undefined && root.retriedBy !== null ? (
            <a className="quiet" href={`/ui/e/${root.retriedBy}`}>
              retried as #{root.retriedBy}
            </a>
          ) : (
            canRetry && (
              <button type="button" className="retry-button" disabled={retrying} onClick={() => void onRetry()}>
                {retrying ? "Retrying…" : "Retry"}
              </button>
            )
          )}
        </div>
      </header>
      {error !== undefined && <p className="notice error">{error}</p>}
      {execution.data === undefined ? (
        error === undefined && <p className="quiet">Loading…</p>
      ) : (
        <>
          <section className="panel">
            <h2>Runs</h2>
            <ul className="run-tree">
              {execution.data.runs.map((run) => (
                <RunNode key={run.id} run={run} workflows={workflows} depth={0} />
              ))}
            </ul>
          </section>
          <section className="panel">
            <h2>
              Sessions
              {total.sessions > 0 && (
                <span className="quiet">
                  {" "}
                  {total.sessions} session{total.sessions === 1 ? "" : "s"} · {tokens(total.tokens)} tokens · {money(total.cost)}
                </span>
              )}
            </h2>
            {sessions.data === undefined || sessions.data.groups.length === 0 ? (
              <p className="quiet">{sessions.error ?? "No sessions."}</p>
            ) : (
              <ul className="session-groups">
                {sessions.data.groups.map((group) => (
                  <li key={group.runId} className="session-group">
                    <h3>
                      Run {group.runId} · {workflows.get(group.runId) ?? "run"}
                    </h3>
                    <ul className="session-list">
                      {group.sessions.map((session) => (
                        <SessionRow key={session.conversationId} session={session} />
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}

function collectWorkflows(run: ExecutionRun, into: Map<number, string>): void {
  into.set(run.id, run.workflow);
  for (const child of run.children) collectWorkflows(child, into);
}

function RunNode({
  run,
  workflows,
  depth,
}: {
  run: ExecutionRun;
  workflows: ReadonlyMap<number, string>;
  depth: number;
}) {
  // Only a wait or a sleep is what a run waits for; an agent or child that is parked is still at work.
  const waiting = run.operations.filter(
    (operation) =>
      (operation.kind === "wait" || operation.kind === "sleep") &&
      (operation.status === "waiting" || operation.status === "sleeping"),
  );
  const shown = runDisplayStatus(run);
  return (
    <li className="run-node" data-depth={depth}>
      <div className="run-head">
        <span className={`status status-${shown}`}>{shown}</span>
        {run.paused !== null && (
          <span className="status" title={run.paused.by === null ? undefined : `paused by ${run.paused.by}`}>
            paused
          </span>
        )}
        <strong>{run.workflow}</strong>
        <span className="quiet">run {run.id}</span>
        <span className="quiet">
          started {new Date(run.createdAt).toLocaleString()}
          {run.endedAt === null ? "" : ` · ${formatDuration(run.endedAt - run.createdAt)}`}
        </span>
        {run.endedAt !== null && <span className="quiet">ended {new Date(run.endedAt).toLocaleString()}</span>}
      </div>
      {run.parentKey !== null && <div className="quiet">child for “{run.parentKey}”</div>}
      {waiting.length > 0 && !run.idle && (
        <div className="waiting">
          waiting for {waiting.map((operation) => `“${operation.key}”`).join(", ")}
        </div>
      )}
      {run.error !== null && <div className="row-error">{run.error}</div>}
      {run.operations.length > 0 && (
        <ul className="operation-list">
          {run.operations.map((operation) => (
            <OperationRow key={`${operation.kind}:${operation.key}`} operation={operation} />
          ))}
        </ul>
      )}
      {run.children.length > 0 && (
        <ul className="run-tree children">
          {run.children.map((child) => (
            <RunNode key={child.id} run={child} workflows={workflows} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

function OperationRow({ operation }: { operation: ExecutionOperation }) {
  return (
    <li className={operation.parent === null ? "operation" : "operation nested"} data-kind={operation.kind}>
      <span className="operation-kind">{operation.kind}</span>
      <span className="operation-key">{operation.key}</span>
      <span className={`status status-${operationDisplayStatus(operation)}`}>{operationDisplayText(operation)}</span>
      {operation.agent !== null && <span className="quiet">agent {agentLabel(operation.agent)}</span>}
      {operation.session !== null && <span className="quiet">session {operation.session}</span>}
      {operation.attempt !== null && <span className="quiet">attempt {operation.attempt}</span>}
      {operation.startedAt !== null && <Time at={operation.startedAt} className="quiet" />}
      {operation.startedAt !== null && operation.endedAt !== null && (
        <span className="quiet">{formatDuration(operation.endedAt - operation.startedAt)}</span>
      )}
      {operation.error !== null && <span className="row-error">{firstLine(operation.error)}</span>}
    </li>
  );
}

function SessionRow({ session }: { session: SessionInfo }) {
  const workspace = workspaceOf(session.environment);
  return (
    <li>
      <a className="session-row" href={`/ui/c/${session.conversationId}?execution=${session.executionId}`}>
        <span className="session-name">{session.session}</span>
        <span className="quiet">
          agent {session.agent === null ? "-" : agentLabel(session.agent)} · model{" "}
          {session.model === null ? "-" : `${session.model.provider}/${session.model.modelId}`} ·{" "}
          {tokens(session.usage.totalTokens)} tokens · {money(session.usage.cost)}
          {workspace === undefined ? "" : ` · workspace ${workspace}`}
          {session.continues === null ? "" : ` · continues session ${session.continues}`}
        </span>
        {session.tags["role"] !== undefined && <span className="tag">role={session.tags["role"]}</span>}
      </a>
    </li>
  );
}

/** What every session of this execution spent together, across all its runs. */
function sessionTotal(data: SessionsResult | undefined): { sessions: number; tokens: number; cost: number } {
  const total = { sessions: 0, tokens: 0, cost: 0 };
  for (const group of data?.groups ?? []) {
    for (const session of group.sessions) {
      total.sessions += 1;
      total.tokens += session.usage.totalTokens;
      total.cost += session.usage.cost;
    }
  }
  return total;
}

function workspaceOf(environment: unknown): string | undefined {
  if (typeof environment !== "object" || environment === null || Array.isArray(environment)) return undefined;
  const workspace = (environment as Record<string, unknown>)["workspace"]; // a stored JSON reference
  return typeof workspace === "string" ? workspace : undefined;
}

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim()) ?? text;
}

/** A run is idle when only a person's next message wakes it up, and waiting only when one of its own waits or sleeps is open; otherwise it is working. */
function runDisplayStatus(run: ExecutionRun): string {
  if (run.idle) return "idle";
  if (run.status !== "waiting") return run.status;
  const open = run.operations.some(
    (operation) =>
      (operation.kind === "wait" || operation.kind === "sleep") &&
      (operation.status === "waiting" || operation.status === "sleeping"),
  );
  return open ? "waiting" : "running";
}

/** An agent parked in a wait or sleep is working, not waiting for an outside event. */
function operationDisplayStatus(operation: ExecutionOperation): string {
  return operation.kind === "agent" && (operation.status === "waiting" || operation.status === "sleeping")
    ? "running"
    : operation.status;
}

function operationDisplayText(operation: ExecutionOperation): string {
  return operation.kind === "agent" && (operation.status === "waiting" || operation.status === "sleeping")
    ? "working"
    : operation.status;
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
