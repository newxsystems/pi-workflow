// One session: its live transcript, opened at the end, with the earlier edge, gaps and the activity panel.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript, type ConversationView, type TranscriptView } from "@earendil-works/pi-durable";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityLayer, closeActivity } from "../activity/ActivitySheet.tsx";
import { agentLabel } from "../agent-label.ts";
import {
  entryLoader,
  getJson,
  mergeSession,
  openSessionView,
  problemText,
  type Execution,
  type ExecutionRun,
  type ReminderRow,
  type SessionContext,
  type SessionStreamFailure,
  type SessionsResult,
  usePoll,
} from "../data.ts";
import { SessionReminders } from "../Reminders.tsx";
import { SessionStats } from "../SessionStats.tsx";
import { FillGap, Messages, rowEstimates, transcriptRows } from "../Messages.tsx";
import { buildTranscript, type Item } from "../transcript.ts";
import { useChatScroll } from "../use-chat-scroll.ts";

type Gap = Extract<Item, { type: "gap" }>["gap"];

export function Session({ conversation }: { conversation: number }) {
  const [transcript] = useState(() => new ConversationTranscript(entryLoader(conversation), { pageSize: 50 }));
  // The execution comes from the link the execution screen made; without it no read route names a conversation's execution.
  const [executionId] = useState(() => {
    const text = new URLSearchParams(location.search).get("execution");
    return text !== null && /^\d+$/.test(text) ? Number(text) : undefined;
  });
  const info = usePoll(
    executionId === undefined ? "" : `session-info:${executionId}:${conversation}`,
    (signal) => getJson<SessionsResult>(`/runs/${String(executionId)}/sessions`, signal),
  );
  const own = info.data?.groups.flatMap((group) => group.sessions).find((session) => session.conversationId === conversation);
  // The execution tree carries each run's reminders; this session's pending ones show in the footer.
  const tree = usePoll(
    executionId === undefined ? "" : `session-reminders:${executionId}`,
    (signal) => getJson<Execution>(`/runs/${String(executionId)}`, signal),
  );
  const all = useMemo(
    () => (own === undefined || tree.data === undefined ? [] : sessionReminders(tree.data.runs, own.runId, own.session)),
    [tree.data, own?.runId, own?.session],
  );
  const reminders = useMemo(() => all.filter((reminder) => reminder.status === "pending"), [all]);
  const byId = useMemo(() => new Map(all.map((reminder) => [reminder.id, reminder])), [all]);
  const sessionContext = usePoll(
    `session-context:${conversation}`,
    (signal) => getJson<SessionContext>(`/sessions/${String(conversation)}/context`, signal),
  );
  const [view, setView] = useState<TranscriptView | undefined>();
  const [streamFailure, setStreamFailure] = useState<SessionStreamFailure | undefined>();
  const [earlierLoading, setEarlierLoading] = useState(false);
  const [filling, setFilling] = useState<ReadonlySet<string>>(new Set());
  const [actionError, setActionError] = useState<string | undefined>();
  const last = useRef<ConversationView | undefined>(undefined);
  const loadingEarlier = useRef(false);

  // A panel selected in another session must not reappear on this one when its row keys repeat.
  useEffect(() => closeActivity, []);

  useEffect(() => {
    const close = openSessionView(
      conversation,
      (event) => {
        const merged = mergeSession(transcript, event, last.current);
        last.current = merged.live;
        setView(merged.view);
      },
      (failure) => setStreamFailure(failure),
      () => setStreamFailure(undefined),
    );
    return close;
  }, [conversation, transcript]);

  const build = useMemo(() => (view === undefined ? undefined : buildTranscript(view, filling)), [view, filling]);
  const rows = useMemo(() => (build === undefined ? [] : transcriptRows(build.items, build.working, true)), [build]);
  const latestUsage = useMemo(() => {
    const items = build?.items ?? [];
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item?.type === "assistant" && item.entryId !== undefined && !item.streaming) return item.message.usage;
    }
    return undefined;
  }, [build]);

  const onEarlier = useCallback(() => {
    if (loadingEarlier.current) return;
    loadingEarlier.current = true;
    setEarlierLoading(true);
    void transcript
      .loadEarlier(BACKGROUND_CONTEXT)
      .then((next) => {
        setView(next);
        setActionError(undefined);
      })
      .catch((error: unknown) => setActionError(problemText(error)))
      .finally(() => {
        loadingEarlier.current = false;
        setEarlierLoading(false);
      });
  }, [transcript]);

  const fillGap = useCallback(
    (gap: Gap) => {
      const key = `gap-${gap.after}`;
      setFilling((before) => new Set(before).add(key));
      void transcript
        .fillGap(gap, BACKGROUND_CONTEXT)
        .then((next) => {
          setView(next);
          setActionError(undefined);
        })
        .catch((error: unknown) => setActionError(problemText(error)))
        .finally(() =>
          setFilling((before) => {
            const next = new Set(before);
            next.delete(key);
            return next;
          }),
        );
    },
    [transcript],
  );

  const scroll = useChatScroll({
    cache: `session-${conversation}`,
    rows,
    estimates: rowEstimates,
    history: {
      more: build?.earlier ?? false,
      loading: earlierLoading || filling.size > 0,
      size: view?.items.length ?? 0,
    },
    onEarlier,
  });

  const earlier: "more" | "loading" | "start" | undefined = earlierLoading
    ? "loading"
    : build === undefined
      ? undefined
      : build.earlier
        ? "more"
        : "start";

  return (
    <SessionReminders.Provider value={byId}>
      <section className="session">
        <header className="session-head">
          <nav className="crumbs">
            <a href="/ui/">Executions</a>
            <span>/</span>
            {executionId !== undefined && (
              <>
                <a href={`/ui/e/${executionId}`}>Execution {executionId}</a>
                <span>/</span>
              </>
            )}
            <span>Session {conversation}</span>
          </nav>
          {own !== undefined && (
            <span className="quiet">
              agent {own.agent === null ? "-" : agentLabel(own.agent)} · model {own.model === null ? "-" : `${own.model.provider}/${own.model.modelId}`}
            </span>
          )}
        </header>
        {(streamFailure !== undefined || actionError !== undefined) && (
          <p className="notice error">{actionError ?? streamFailureText(streamFailure)}</p>
        )}
        <div className="session-body">
          <div className="scroller transcript" ref={scroll.scroller}>
            {build === undefined ? (
              <p className="quiet centered">
                {streamFailure?.kind === "missing" || streamFailure?.kind === "unauthorized"
                  ? "Could not open the session."
                  : "Loading…"}
              </p>
            ) : (
              <FillGap value={fillGap}>
                <Messages
                  transcript={build}
                  rows={rows}
                  list={scroll.list}
                  range={scroll.range}
                  earlier={earlier}
                  onEarlier={onEarlier}
                />
              </FillGap>
            )}
          </div>
          <ActivityLayer rows={rows} />
        </div>
        <SessionStats usage={own?.usage} latestUsage={latestUsage} context={sessionContext.data} reminders={reminders} />
      </section>
    </SessionReminders.Provider>
  );
}

/** Every reminder of one session of one run, in due order; a run's reminders name the session that set them. */
function sessionReminders(runs: readonly ExecutionRun[], runId: number, session: string): ReminderRow[] {
  for (const run of runs) {
    if (run.id === runId) {
      return (run.reminders ?? [])
        .filter((reminder) => reminder.session === session)
        .sort((left, right) => left.dueAt - right.dueAt);
    }
    const found = sessionReminders(run.children, runId, session);
    if (found.length > 0) return found;
  }
  return [];
}

function streamFailureText(failure: SessionStreamFailure | undefined): string {
  if (failure?.kind === "unauthorized") return "Unauthorized. Open the link printed at start.";
  if (failure?.kind === "missing") return "The session does not exist.";
  return "Connection lost, reconnecting…";
}
