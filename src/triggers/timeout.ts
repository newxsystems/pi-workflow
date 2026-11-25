// A time limit for trigger callbacks: it stops waiting, aborts the work and leaves no timer or listener behind.

/** What a time limit answers: the work's value, or the fact that the limit passed first. */
export type Timed<T> = { kind: "value"; value: T } | { kind: "timed_out"; message: string };

/**
 * Runs `work` with a limit. On the limit, `work`'s signal is aborted and the answer is `timed_out`; a result that
 * arrives later is dropped and its rejection stays handled, so nothing escapes the race. A parent abort rejects
 * at once, without waiting for the work.
 */
export async function withTimeLimit<T>(
  work: (signal: AbortSignal) => Promise<T> | T,
  timeoutMs: number,
  message: string,
  parent?: AbortSignal,
): Promise<Timed<T>> {
  const controller = new AbortController();
  const signal = parent === undefined ? controller.signal : AbortSignal.any([parent, controller.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const limit = new Promise<Timed<T>>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error(message));
      resolve({ kind: "timed_out", message });
    }, timeoutMs);
  });
  const stopped = new Promise<never>((_, reject) => {
    if (parent === undefined) return;
    const stop = (): void => reject(parent.reason ?? new Error("The work was aborted"));
    if (parent.aborted) {
      stop();
      return;
    }
    onAbort = stop;
    parent.addEventListener("abort", stop, { once: true });
  });
  // The then() turns a synchronous throw into a rejection, and the race keeps every loser's rejection handled.
  const running = Promise.resolve()
    .then(() => work(signal))
    .then((value): Timed<T> => ({ kind: "value", value }));
  try {
    return await Promise.race([running, limit, stopped]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined && parent !== undefined) parent.removeEventListener("abort", onAbort);
    // Aborting detaches the combined signal's listener from the parent signal.
    if (!controller.signal.aborted) controller.abort();
  }
}
