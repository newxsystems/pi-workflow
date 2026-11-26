# Guide: run code every N minutes and start a run for each new item

Use a schedule. Its `poll` function runs every `everyMs` and returns the runs to start. A start key that already has a
run is skipped, so `poll` can return the same items on every tick.

Coming from the Twenty source in the old project:

| Old | Here |
|---|---|
| `tick()` every `pollIntervalMs` | `poll()` every `everyMs` |
| `core.send({ kind: "observe", issues })` | `return [...]`, one entry per run to start |
| Item ID `company_TYPE`, attempt number in its state ID | the start `key`: `company:TYPE:attempt` |
| The coordinator decides what is new | the start key decides |

## Files to write

```
apps/crm/
  crm.ts        your CRM client: read the eligible work, write results
  workflow.ts   what happens to one item
  intake.ts     the schedule
  app.ts        the app file that `serve` opens
```

The CRM is the source of truth. An item leaves the list when its result is written there.

### 1. `crm.ts`: the CRM client

Fill in these functions with the Twenty queries and `researchPlan`.

```ts
// The CRM client: which work is open, and the results written back.
export type Work = {
  readonly companyId: string;
  readonly name: string;
  readonly type: string;
  /** "run" or "skip", from the planner. */
  readonly kind: "run" | "skip";
  /** Number of FAILED rows this type already has for this company. */
  readonly attempt: number;
};

/** Everything that can run now, in a stable order. Finished and exhausted work is not in it. */
export async function listOpenWork(signal: AbortSignal): Promise<Work[]> {
  signal.throwIfAborted();
  // Query the eligible companies, rows and signals; pass `signal` to fetch. Run researchPlan() on them.
  // Keep state RUN or SKIP with attempt < maxAttempts.
  throw new Error("Not implemented");
}

/** Writes the DONE row. Safe to repeat: the same company, type and attempt is one row. */
export async function saveDone(work: Work, summary: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  throw new Error(`Not implemented: ${work.companyId} ${summary}`);
}

/** Writes the FAILED row. Safe to repeat: the same company, type and attempt is one row. */
export async function saveFailed(work: Work, reason: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  throw new Error(`Not implemented: ${work.companyId} ${reason}`);
}
```

The writes must be safe to repeat. If the process dies after the CRM write and before the step is stored, the step runs
again.

### 2. `workflow.ts`: one item

```ts
// One research item: an agent does the research, and the result goes back to the CRM.
import { num, obj, str } from "@earendil-works/pi-schema";
import { defineAgent, defineWorkflow, StepFailed } from "../../src/index.ts";
import { saveDone, saveFailed } from "./crm.ts";

export const researcher = defineAgent({
  name: "researcher",
  instructions: "You research one company.",
  maxTurns: 30,
});

export const crmResearch = defineWorkflow({
  name: "crm-research",
  version: 1,
  input: obj({ companyId: str(), name: str(), type: str(), attempt: num() }),
  async run(ctx, input) {
    try {
      const result = await ctx.agent("research", {
        agent: "researcher",
        prompt: `Do the ${input.type} research for ${input.name}.`,
        schema: obj({ summary: str() }),
        tags: { type: input.type },
      });
      await ctx.step(
        "save-done",
        async ({ signal }) => {
          await saveDone(input, result.summary, signal);
          return null;
        },
        { attempts: 5, backoffMs: 5_000 },
      );
      return { summary: result.summary };
    } catch (error) {
      // Only a failed operation is recorded; anything else, such as a closing host, must pass through.
      if (!(error instanceof StepFailed)) throw error;
      const reason = error.message;
      await ctx.step(
        "save-failed",
        async ({ signal }) => {
          await saveFailed(input, reason, signal);
          return null;
        },
        { attempts: 5, backoffMs: 5_000 },
      );
      throw error;
    }
  },
});
```

`save-failed` raises the attempt number in the CRM. The next tick then offers the item under a new key.

### 3. `intake.ts`: the schedule

```ts
// Intake: every five minutes, one run for each open item that has none yet.
import { defineSchedule } from "../../src/index.ts";
import { listOpenWork } from "./crm.ts";
import { crmResearch } from "./workflow.ts";

export const intake = defineSchedule({
  name: "crm-intake",
  everyMs: 5 * 60_000,
  timeoutMs: 60_000,
  maxActive: 3,
  groups: { PROFILE: 2, TECHNICAL: 2 }, // name every type the poll offers
  poll: async ({ signal }) => {
    const open = await listOpenWork(signal);
    return open.map((work) => ({
      workflow: crmResearch,
      key: `${work.companyId}:${work.type}:${work.kind}:${work.attempt}`,
      input: { companyId: work.companyId, name: work.name, type: work.type, kind: work.kind, attempt: work.attempt },
      tags: { company: work.companyId, type: work.type },
      group: work.type,
    }));
  },
});
```

`maxActive` limits the runs this schedule started that have not ended; `groups` limits each kind of work. Return everything
open: the tick skips used keys, then starts what fits, in your order. The rest is offered again at the next tick. An entry
whose group is not listed is reported and skipped. A run that waits keeps its place. `groupLimit: 1` instead of
`groups` allows one active run for any group name; `apps/crm` uses it with the company as the group, so a lead has one run at
a time (`docs/tasks/m7b-crm-lead.md`).

### 4. `app.ts`: the app

```ts
// The CRM app: open it with `node src/cli.ts serve apps/crm/app.ts`.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { defineApp, openModels } from "../../src/index.ts";
import { webUi } from "../../ui/index.ts";
import { intake } from "./intake.ts";
import { crmResearch, researcher } from "./workflow.ts";

const data = join(import.meta.dirname, "..", "..", "data");
await mkdir(data, { recursive: true });

export default defineApp({
  database: join(data, "crm.sqlite"),
  workflows: [crmResearch],
  agents: [researcher],
  schedules: [intake],
  models: openModels(),
  defaultModel: { provider: "opencode-go", modelId: "deepseek-v4.1-flash" },
  limits: { agents: 3 },
  http: { port: 8792, hostname: "127.0.0.1" },
  ui: webUi(),
});
```

Add `apps` to `include` in `tsconfig.json` so `pnpm check` covers these files.

### 5. Run it

```sh
node src/cli.ts serve apps/crm/app.ts
```

The app loads `apps/crm/.env`, so the token, the Twenty credentials and the optional PSI key need no exports. The first tick runs at once, then every five minutes. **Every run makes paid model calls.** For the first
try, set `maxActive` to 1 and let `listOpenWork` return a single company.

There is no pause button. Runs that already started continue when one is added; see the [M6c schedule-limits task](../tasks/m6c-schedule-limits.md).

## What happens, tick by tick

```
10:00  poll → [A:PROFILE:0, B:PROFILE:0]    starts both
10:05  poll → [A:PROFILE:0, C:PROFILE:0]    B is done; A has a run; starts only C
10:08  A fails; save-failed writes a FAILED row
10:10  poll → [A:PROFILE:1, C:PROFILE:0]    new key: starts attempt 1 of A; C has a run
```

## What the schedule guarantees

- The new runs and the next tick are stored in one commit, so a crash starts nothing twice.
- Ticks never overlap. Ticks missed while the process was down become one tick.
- A poll that throws or times out is reported, and the next tick still runs. So is a single bad entry, and the other
  entries still start.
- At most 100 new runs start per tick; the rest wait for the next one.

## Rules

1. **A key works once, forever**, also after the run failed or was cancelled. Put what makes it new work into the key: an
   attempt number, or a version or date of the item.
2. **The key must not change while the work is the same.** A key with the current time starts a new run every tick.
3. **`key` is per workflow.** Two workflows may use the same key.
4. **An item can get stuck.** If `save-failed` itself fails, or the run is cancelled, the CRM does not change, and the key
   already has a run. It takes no place, but nobody works on it. Use `node src/cli.ts retry <run-id>` on it. Do not retry a run whose FAILED row was written: the
   next tick starts the next attempt by itself.
5. **`poll` only reads.** Put every write to the CRM inside a `ctx.step`.

## Optional: start at once with a webhook

```ts
export const companyHook = defineWebhook({
  path: "/hooks/company",
  verify: hmacSha256({
    header: "x-signature",
    secret: () => process.env["CRM_WEBHOOK_SECRET"],
    encoding: "hex",
    prefix: "sha256=",
  }),
  handle: ({ json }) => {
    if (typeof json !== "object" || json === null || Array.isArray(json)) return { kind: "ignore" };
    const { id, name } = json;
    if (typeof id !== "string" || typeof name !== "string") return { kind: "ignore" };
    return {
      kind: "start",
      workflow: crmResearch,
      key: `${id}:PROFILE:run:0`,
      input: { companyId: id, name, type: "PROFILE", kind: "run", attempt: 0 },
    };
  },
});
```

Add `webhooks: [companyHook]` to the app. The schedule and the webhook use the same key, so an item seen by both starts
once. Keep the schedule: it finds what a lost webhook missed. The header, prefix and body are an example; match them to
what your CRM sends.

## Limits today

- **A limit counts only what its schedule started.** Manual, webhook and retry starts are neither limited nor counted. Runs
  started before limits were first set, or under an old name of the schedule, are not counted either.
- **`poll` does not see the active runs.** With limits it does not need to.
- **No pause button.** Use your own switch in `poll`.
