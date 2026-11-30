// Inline steps: run host code, store its result or final failure, and wait durably between attempts.
import type { JsonValue } from "@earendil-works/chord/json";
import type { EnvironmentReference, WorkspaceHandle } from "./environments.ts";
import type { OutcomeInfo, StepState } from "./state.ts";
import type { StepInfo, StepOptions } from "./context.ts";
import { boundValue, errorText } from "./bounds.ts";

const DEFAULT_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 5 * 60_000;

/** The part of the workflow execution a step needs. */
export type StepHost = {
  readonly signal: AbortSignal;
  readonly steps: Record<string, StepState>;
  readonly outcomes: Map<string, OutcomeInfo>;
  now(): number;
  /** Ready when the retry timer is terminal; pending while it is live or scheduled for the parking commit. */
  timer(key: string, until: number, counted: boolean): "ready" | "pending";
  /** Commit the step state and the delivery order so far as a running checkpoint. */
  commitStep(key: string): Promise<void>;
  /** A step commit failed after the run was not aborted; the executor must end the run with it. */
  commitFailed(error: unknown): void;
  /** A step state changed in memory; the next commit must store it. */
  stepChanged(key: string): void;
  /** Something changed; the executor may make progress now. */
  touch(): void;
  /** Opens the environment a step names for host code, aborted with that step attempt. */
  workspace(reference: EnvironmentReference, signal: AbortSignal): Promise<WorkspaceHandle>;
};

type ParsedOptions = { attempts: number; backoffMs: number; timeoutMs: number | undefined };

const TIMEOUT = Symbol("step-timeout");

/** Runs inline steps for one workflow execution. */
export class StepRunner {
  readonly #host: StepHost;
  readonly #inflight = new Set<Promise<void>>();
  readonly #controllers = new Set<AbortController>();
  #stopped = false;

  constructor(host: StepHost) {
    this.#host = host;
  }

  /** Aborts host code the workflow left running and waits for its step commits to settle. */
  async stop(): Promise<void> {
    this.#stopped = true;
    for (const controller of this.#controllers) {
      controller.abort(new Error("The workflow ended before its step finished"));
    }
    this.#controllers.clear();
    await Promise.allSettled([...this.#inflight]);
  }

  /** Starts or resumes one step. Its result arrives through the executor's delivery pump. */
  start(key: string, fn: (info: StepInfo) => Promise<unknown> | unknown, options: StepOptions | undefined): void {
    if (this.#stopped) return;
    const state = this.#host.steps[key];
    if (state?.status === "done" || state?.status === "failed") {
      this.#publish(key, state);
      return;
    }
    if (state?.status === "retrying") {
      const readiness = this.#host.timer(state.timerKey, this.#host.now(), state.counted);
      if (readiness === "pending") return;
      this.#attempt(key, fn, options, state.nextAttempt);
      return;
    }
    this.#attempt(key, fn, options, state?.attempt ?? 1);
  }

  /** Waits for one running attempt, for the executor's quiet loop. */
  race(): Promise<unknown> | undefined {
    if (this.#inflight.size === 0) return undefined;
    return Promise.race(this.#inflight);
  }

  get running(): boolean {
    return this.#inflight.size > 0;
  }

  #attempt(
    key: string,
    fn: (info: StepInfo) => Promise<unknown> | unknown,
    options: StepOptions | undefined,
    attempt: number,
  ): void {
    const parsed = parseOptions(options, key);
    this.#host.steps[key] = { status: "running", attempt };
    this.#host.stepChanged(key);
    this.#host.touch();
    const controller = new AbortController();
    this.#controllers.add(controller);
    const signal = AbortSignal.any([this.#host.signal, controller.signal]);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<typeof TIMEOUT>((resolve) => {
      if (parsed.timeoutMs === undefined) return;
      timeout = setTimeout(() => {
        controller.abort(new Error(`Step "${key}" timed out after ${parsed.timeoutMs} ms`));
        resolve(TIMEOUT);
      }, parsed.timeoutMs);
    });
    const aborted = new Promise<typeof TIMEOUT>((resolve) => {
      if (signal.aborted) {
        resolve(TIMEOUT);
        return;
      }
      signal.addEventListener("abort", () => resolve(TIMEOUT), { once: true });
    });
    let running: Promise<unknown>;
    try {
      running = Promise.resolve(
        fn({ signal, attempt, workspace: (reference) => this.#host.workspace(reference, signal) }),
      );
    } catch (error) {
      running = Promise.reject(error);
    }
    // The workflow may never observe a failed step; never let that rejection escape the process.
    running.catch(() => {});
    const tracked = this.#track(key, running, timedOut, aborted, parsed, attempt).finally(() => {
      if (timeout !== undefined) clearTimeout(timeout);
      // Aborting the combined signal on completion detaches its listeners from the invocation's signal.
      if (!controller.signal.aborted) controller.abort();
      this.#controllers.delete(controller);
    });
    this.#inflight.add(tracked);
    void tracked
      .finally(() => {
        this.#inflight.delete(tracked);
        this.#host.touch();
      })
      .catch(() => {});
  }

  async #track(
    key: string,
    running: Promise<unknown>,
    timedOut: Promise<typeof TIMEOUT>,
    aborted: Promise<typeof TIMEOUT>,
    options: ParsedOptions,
    attempt: number,
  ): Promise<void> {
    let value: unknown;
    let failure: string | undefined;
    try {
      const result = await Promise.race([running, timedOut, aborted]);
      if (result === TIMEOUT) {
        failure = `Step "${key}" timed out after ${options.timeoutMs ?? 0} ms`;
      } else {
        value = result === undefined ? null : result;
      }
    } catch (error) {
      failure = errorText(error);
    }
    if (this.#stopped || this.#host.signal.aborted) return;
    if (failure === undefined) {
      const bounded = boundValue(value, `Step "${key}" result`);
      if ("value" in bounded) {
        await this.#succeed(key, attempt, bounded.value);
      } else {
        await this.#fail(key, attempt, bounded.message, options);
      }
      return;
    }
    await this.#fail(key, attempt, failure, options);
  }

  async #succeed(key: string, attempt: number, value: JsonValue): Promise<void> {
    const state: StepState = { status: "done", attempt, value, finishedAt: this.#host.now() };
    this.#host.steps[key] = state;
    this.#host.stepChanged(key);
    await this.#commit(key);
    if (this.#stopped || this.#host.signal.aborted) return;
    this.#publish(key, state);
  }

  async #fail(key: string, attempt: number, message: string, options: ParsedOptions): Promise<void> {
    if (attempt < options.attempts) {
      const nextAttempt = attempt + 1;
      const timerKey = `$retry:${key}:${attempt}`;
      const delay = Math.min(options.backoffMs * 2 ** (attempt - 1), MAX_BACKOFF_MS);
      const retry: Extract<StepState, { status: "retrying" }> = {
        status: "retrying",
        attempt,
        nextAttempt,
        lastError: message,
        timerKey,
        counted: false,
      };
      this.#host.steps[key] = retry;
      // Count the timer now, but create it with the parking commit; a crash before that keeps the count
      // allocated through the stored retry state, so a restart does not count it twice.
      retry.counted = this.#host.timer(timerKey, this.#host.now() + delay, false) === "pending";
      this.#host.stepChanged(key);
      await this.#commit(key);
      if (this.#stopped || this.#host.signal.aborted) return;
      this.#host.touch();
      return;
    }
    const state: StepState = { status: "failed", attempt, message, finishedAt: this.#host.now() };
    this.#host.steps[key] = state;
    this.#host.stepChanged(key);
    await this.#commit(key);
    if (this.#stopped || this.#host.signal.aborted) return;
    this.#publish(key, state);
  }

  async #commit(key: string): Promise<void> {
    try {
      await this.#host.commitStep(key);
    } catch (error) {
      if (this.#stopped || this.#host.signal.aborted) return;
      this.#host.commitFailed(error);
      throw error;
    }
  }

  #publish(key: string, state: StepState): void {
    if (state.status === "done") {
      this.#host.outcomes.set(key, {
        key,
        endedAt: state.finishedAt,
        taskId: undefined,
        outcome: { status: "completed", result: state.value },
      });
    } else if (state.status === "failed") {
      this.#host.outcomes.set(key, {
        key,
        endedAt: state.finishedAt,
        taskId: undefined,
        outcome: { status: "failed", error: { message: state.message } },
      });
    }
    this.#host.touch();
  }
}

function parseOptions(options: StepOptions | undefined, key: string): ParsedOptions {
  const attempts = options?.attempts ?? 1;
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new Error(`Step "${key}" has an invalid attempts value: ${String(attempts)}`);
  }
  const backoffMs = options?.backoffMs ?? DEFAULT_BACKOFF_MS;
  if (typeof backoffMs !== "number" || !Number.isFinite(backoffMs) || backoffMs < 0) {
    throw new Error(`Step "${key}" has an invalid backoffMs value: ${String(backoffMs)}`);
  }
  const timeoutMs = options?.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new Error(`Step "${key}" has an invalid timeoutMs value: ${String(timeoutMs)}`);
  }
  return { attempts, backoffMs, timeoutMs };
}
