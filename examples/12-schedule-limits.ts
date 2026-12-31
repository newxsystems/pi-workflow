// Example 12: schedule limits. A full schedule or group leaves work for the next poll, a failed run frees its place,
// closing and opening the host while the schedule is full starts nothing more, and groupLimit caps every group name.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { bool, obj, str } from "@earendil-works/pi-schema";
import {
  defineSchedule,
  defineWorkflow,
  openHost,
  type Host,
  type HostOptions,
  type RunId,
} from "../src/index.ts";

const Done = obj({ fail: bool() });

const work = defineWorkflow({
  name: "work",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    const answer = await ctx.waitFor("done", { schema: Done });
    if (answer.kind === "value" && answer.value.fail) throw new Error(`work ${input.id} failed`);
    return { id: input.id };
  },
});

type Offer = { readonly key: string; readonly group: string };

const profile = (key: string): Offer => ({ key, group: "PROFILE" });
const technical = (key: string): Offer => ({ key, group: "TECHNICAL" });

// Each schedule holds its poll until the example hands it the next list. The tick's commit then happens before the
// next poll can enter, so the example sees each tick whole and decides itself when a wait ends.
type Held = {
  offers: readonly Offer[];
  entered: (() => void) | undefined;
  release: (() => void) | undefined;
};

function held(): Held {
  return { offers: [], entered: undefined, release: undefined };
}

const limitedHeld = held();
const sharedHeld = held();

function startsOf(offers: readonly Offer[]) {
  return offers.map((offer) => ({
    workflow: work,
    key: offer.key,
    input: { id: offer.key },
    group: offer.group,
  }));
}

async function offer(state: Held, signal: AbortSignal): Promise<ReturnType<typeof startsOf>> {
  await new Promise<void>((resolve) => {
    const release = (): void => {
      if (state.release === release) state.release = undefined;
      resolve();
    };
    // A poll the host aborts (a close) must not leave its release behind for the next host.
    signal.addEventListener("abort", () => {
      if (state.release === release) state.release = undefined;
    }, { once: true });
    state.release = release;
    state.entered?.();
    state.entered = undefined;
  });
  return startsOf(state.offers);
}

const limited = defineSchedule({
  name: "limited",
  everyMs: 1_000,
  timeoutMs: 30_000,
  maxActive: 3,
  groups: { PROFILE: 2, TECHNICAL: 2 },
  poll: ({ signal }) => offer(limitedHeld, signal),
});

// One place per group name: two starts of one group never run together, but the document remembers the active one.
const shared = defineSchedule({
  name: "shared",
  everyMs: 1_000,
  timeoutMs: 30_000,
  maxActive: 2,
  groupLimit: 1,
  poll: ({ signal }) => offer(sharedHeld, signal),
});

/** Resolves once the schedule's poll waits for the example: immediately when one waits already, otherwise at the next one. */
async function waitForPoll(state: Held): Promise<void> {
  if (state.release !== undefined) return;
  await new Promise<void>((resolve) => {
    state.entered = resolve;
  });
}

/** Hands the next offers to a waiting poll; the tick commits before a following poll can enter. */
async function offerNext(state: Held, next: readonly Offer[]): Promise<void> {
  await waitForPoll(state);
  state.offers = next;
  const release = state.release;
  state.release = undefined;
  if (release === undefined) throw new Error("The schedule poll was not waiting");
  release();
}

const tick = (next: readonly Offer[]): Promise<void> => offerNext(limitedHeld, next);
const tickShared = (next: readonly Offer[]): Promise<void> => offerNext(sharedHeld, next);

/** Lets a held poll return nothing, so its tick commits the next sleep before the host closes. */
function stopPolling(state: Held): void {
  state.offers = [];
  state.release?.();
  state.release = undefined;
}

const dir = join(import.meta.dirname, "..", "data");
const database = join(dir, "example-12.sqlite");
const models = createModels();
const reports: string[] = [];

function options(): HostOptions {
  return {
    database,
    workflows: [work],
    schedules: [limited, shared],
    models,
    defaultModel: { provider: "faux", modelId: "faux-1" },
    limits: { agents: 1 },
    onReport: (report) => reports.push(`${report.kind}: ${messageOf(report.error)}`),
  };
}

async function runId(host: Host, key: string): Promise<RunId | undefined> {
  return host.runs.find(work, key);
}

async function statusOf(host: Host, key: string): Promise<string | undefined> {
  const id = await runId(host, key);
  return id === undefined ? undefined : (await host.runs.get(id))?.status;
}

/** Delivers the event that ends one run, and waits until the run is over. */
async function end(host: Host, key: string, fail: boolean): Promise<void> {
  const id = await until(`run ${key}`, () => runId(host, key));
  const delivered = await host.runs.deliver(id, "done", { fail });
  expect(delivered.result === "delivered", `The event to ${key} was ${delivered.result}`);
  await until(`${key} to end`, async () => {
    const status = (await host.runs.get(id))?.status;
    return status === "completed" || status === "failed" ? status : undefined;
  });
}

console.log("Example 12: schedule limits");
await mkdir(dir, { recursive: true });
await cleanup(database);

let host = await openHost(options());
try {
  // Tick 1: two PROFILE runs fill the group of 2; the schedule has one more place.
  await tick([profile("P1"), profile("P2")]);
  const p1 = await until("P1", () => runId(host, "P1"));
  await until("P2", () => runId(host, "P2"));
  await until("P1 to wait", async () => ((await statusOf(host, "P1")) === "waiting" ? true : undefined));
  console.log("tick 1: P1 and P2 started, 2 of 3 places used, PROFILE 2 of 2");

  // Tick 2: the poll returns P1 again, then P3, T1 and T2. P1's key keeps its run; PROFILE is full, so P3 is left;
  // T1 starts in the last place; T2 then finds the schedule full. This is a full group while another group starts.
  await tick([profile("P1"), profile("P3"), technical("T1"), technical("T2")]);
  await until("T1", () => runId(host, "T1"));
  expect((await runId(host, "P1")) === p1, "The tick started P1 a second time");
  expect((await runId(host, "P3")) === undefined, "PROFILE was full but P3 started");
  expect((await runId(host, "T2")) === undefined, "The schedule was full but T2 started");
  console.log("tick 2: P1 skipped (its key has a run); P3 left (PROFILE full) while T1 started; T2 left (schedule full)");

  // Tick 3: P2 has ended, so P3 fits; T1 already has a run; T2 still finds the schedule full.
  await end(host, "P2", false);
  console.log("P2 completed");
  await tick([profile("P1"), profile("P3"), technical("T1"), technical("T2")]);
  await until("P3", () => runId(host, "P3"));
  expect((await runId(host, "T1")) !== undefined, "T1 lost its run");
  expect((await runId(host, "T2")) === undefined, "The schedule was full but T2 started");
  console.log("tick 3: P3 started; T1 already has a run; T2 left (schedule full)");

  // Tick 4: P1 has ended, leaving one place; T2 takes it. A finished run's key stays skipped.
  await end(host, "P1", false);
  console.log("P1 completed");
  await tick([profile("P1"), profile("P3"), technical("T1"), technical("T2")]);
  await until("T2", () => runId(host, "T2"));
  console.log("tick 4: T2 started in the one free place; P1's finished key is still skipped");

  // Tick 5: T2 fails, so its place is free again and P4 starts.
  await end(host, "T2", true);
  expect((await statusOf(host, "T2")) === "failed", "T2 did not fail");
  console.log("T2 failed");
  await tick([profile("P1"), profile("P3"), technical("T1"), technical("T2"), profile("P4")]);
  await until("P4", () => runId(host, "P4"));
  console.log("tick 5: T2's failure freed its place: P4 started");

  // Tick 6: DESIGN is not a listed group, so X1 is reported and skipped while T5 starts in the free place.
  await end(host, "T1", false);
  console.log("T1 completed");
  const beforeUnlisted = reports.length;
  await tick([{ key: "X1", group: "DESIGN" }, technical("T5")]);
  await until("T5", () => runId(host, "T5"));
  await until("the unlisted group report", () =>
    reports.slice(beforeUnlisted).some((text) => text.includes("DESIGN")) ? true : undefined,
  );
  console.log("tick 6: X1 reported and skipped for unlisted group DESIGN; T5 started, 3 of 3 places used");

  // Tick 7: close and open the host while P3, P4 and T5 are active. The document, not the task's checkpoint,
  // remembers them, so T6 is not started.
  const before = await host.runs.list({ workflow: "work", limit: 100 });
  expect(before.runs.length === 7, `Expected 7 runs before the restart, found ${before.runs.length}`);
  stopPolling(limitedHeld);
  stopPolling(sharedHeld);
  await delay(25);
  await host.close();
  console.log("host closed while the schedule is full");
  host = await openHost(options());
  await tick([technical("T6")]);
  await waitForPoll(limitedHeld); // the next poll proves the tick committed; the poll itself is held
  expect((await runId(host, "T6")) === undefined, "The restart forgot the three active runs and started T6");
  const after = await host.runs.list({ workflow: "work", limit: 100 });
  expect(after.runs.length === before.runs.length, "The restart started another run");
  console.log(`host opened: T6 not started, ${after.runs.length} runs still`);

  // Tick 8: groupLimit 1 on the shared schedule. S1 starts, S2 of the same group waits for S1 to end.
  await tickShared([{ key: "S1", group: "COMPANY" }, { key: "S2", group: "COMPANY" }]);
  await until("S1", () => runId(host, "S1"));
  expect((await runId(host, "S2")) === undefined, "groupLimit was full but S2 started");
  console.log("groupLimit: S1 started, S2 left (one of one place of COMPANY used)");
  await end(host, "S1", false);
  await tickShared([{ key: "S1", group: "COMPANY" }, { key: "S2", group: "COMPANY" }]);
  await until("S2", () => runId(host, "S2"));
  console.log("groupLimit: S1 ended, S2 started in its place");

  // Close and open while S2 holds the group: the document keeps it, so S3 waits after the reopen as before.
  stopPolling(sharedHeld);
  await delay(25);
  await host.close();
  host = await openHost(options());
  await tickShared([{ key: "S3", group: "COMPANY" }]);
  await waitForPoll(sharedHeld);
  expect((await runId(host, "S3")) === undefined, "The reopen forgot the active group and started S3");
  console.log("groupLimit: host reopened while S2 runs, S3 not started");
  await end(host, "S2", false);
  await tickShared([{ key: "S3", group: "COMPANY" }]);
  await until("S3", () => runId(host, "S3"));
  console.log("groupLimit: S2 ended, S3 started");
  console.log("Example 12 ok");
} finally {
  stopPolling(limitedHeld);
  stopPolling(sharedHeld);
  try {
    await host.close();
  } finally {
    await cleanup(database);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 10_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(10);
  }
}

async function cleanup(path: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", ".lock", ".alive", ".index.sqlite", ".index.sqlite-wal", ".index.sqlite-shm"]) {
    await rm(`${path}${suffix}`, { force: true });
  }
}
