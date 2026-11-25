// Example 05: one app file for `serve`, plus the commands that talk to the running server.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { obj, str } from "@earendil-works/pi-schema";
import {
  bearerToken,
  defineApp,
  defineSchedule,
  defineWebhook,
  defineWorkflow,
  localEnvironment,
} from "../src/index.ts";

const note = defineWorkflow({
  name: "note",
  version: 1,
  input: obj({ id: str() }),
  run: async (_ctx, input) => ({ id: input.id }),
});

// Parks until `send` delivers an event or `cancel` ends the run.
const approval = defineWorkflow({
  name: "approval",
  version: 1,
  input: obj({ id: str() }),
  async run(ctx, input) {
    const answer = await ctx.waitFor("approve");
    return {
      id: input.id,
      approved: answer.kind === "value" ? answer.value : null,
    };
  },
});

// A slow poll, so a stop can be tried while a schedule tick is running.
const slowPoll = defineSchedule({
  name: "slow-poll",
  everyMs: 2_000,
  timeoutMs: 60_000,
  poll: async ({ signal }) => {
    await delay(5_000, undefined, { signal });
    return [];
  },
});

// A slow handler, so a stop can be tried while one HTTP request is still running.
const slowHook = defineWebhook({
  path: "/hooks/slow",
  verify: bearerToken({ secret: () => process.env.PI_WORKFLOWS_WEBHOOK_SECRET }),
  handle: async () => {
    await delay(3_000);
    return { kind: "ignore" };
  },
});

const data = join(import.meta.dirname, "..", "data");
await mkdir(data, { recursive: true });

console.log("Example 05: an app file for the command line");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts serve examples/05-app.ts");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts start note N-1 '{\"id\":\"N-1\"}' --url http://127.0.0.1:8787");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts runs --workflow note --url http://127.0.0.1:8787");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts show <run-id> --url http://127.0.0.1:8787");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts events <run-id> --url http://127.0.0.1:8787");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts send <run-id> approve '{\"approved\":true}' --by me --url http://127.0.0.1:8787");
console.log("  PI_WORKFLOWS_TOKEN=<token> node src/cli.ts cancel <run-id> --url http://127.0.0.1:8787");

export default defineApp({
  database: join(data, "example-05.sqlite"),
  workflows: [note, approval],
  environments: { local: localEnvironment() },
  webhooks: [slowHook],
  schedules: [slowPoll],
  models: createModels(),
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 1 },
  http: { port: 8787, hostname: "127.0.0.1" },
});
