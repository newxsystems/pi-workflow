// Example 04: a signed webhook delivered twice, a schedule ticking over the same item, and a run answered and read over HTTP.
import { createHmac } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { createModels } from "@earendil-works/pi-ai/models";
import { bool, obj, str } from "@earendil-works/pi-schema";
import {
  defineSchedule,
  defineWebhook,
  defineWorkflow,
  hmacSha256,
  openHost,
  serveHttp,
  type RunId,
} from "../src/index.ts";

const DAY = 24 * 60 * 60 * 1_000;
const SECRET = "example-lead-secret";
const TOKEN = "example-token";
const Approval = obj({ approved: bool() });

const lead = defineWorkflow({
  name: "lead",
  version: 1,
  input: obj({ id: str(), email: str() }),
  async run(ctx, input) {
    const approval = await ctx.waitFor("approve", { schema: Approval, timeoutMs: DAY });
    const approved = approval.kind === "value" && approval.value.approved;
    return { id: input.id, approved };
  },
});

const note = defineWorkflow({
  name: "note",
  version: 1,
  input: obj({ id: str() }),
  run: async (_ctx, input) => ({ id: input.id }),
});

// The raw body is signed; a delivery whose signature does not match is refused before its JSON is parsed.
const leadHook = defineWebhook({
  path: "/hooks/lead",
  verify: hmacSha256({ header: "x-signature", secret: () => SECRET, encoding: "hex", prefix: "sha256=" }),
  handle: (request) => {
    const body = asObject(request.json);
    const id = body?.["id"];
    const email = body?.["email"];
    if (typeof id !== "string" || typeof email !== "string") return { kind: "ignore" };
    return { kind: "start", workflow: lead, key: id, input: { id, email }, tags: { source: "crm" } };
  },
});

// The poll returns the same item on every tick; the start key decides that the second tick starts nothing.
let polls = 0;
const newLeads = defineSchedule({
  name: "new-leads",
  everyMs: 1_000,
  poll: () => {
    polls++;
    return [
      { workflow: note, key: "S-1", input: { id: "S-1" } },
      { workflow: note, key: "S-2", input: { id: "S-2" } },
    ];
  },
});

console.log("Example 04: webhook, schedule and HTTP API");

const models = createModels();
const dir = join(import.meta.dirname, "..", "data");
const database = join(dir, "example-04.sqlite");
await mkdir(dir, { recursive: true });
await cleanup(database);

const host = await openHost({
  database,
  workflows: [lead, note],
  schedules: [newLeads],
  models,
  defaultModel: { provider: "faux", modelId: "faux-1" },
  limits: { agents: 1 },
  onReport: (report) => console.log(`report ${report.kind}: ${String(report.error)}`),
});

const api = await serveHttp(host, { port: 0, token: TOKEN, webhooks: [leadHook] });
const auth = { authorization: `Bearer ${TOKEN}` };
console.log(`HTTP on ${api.url}`);

try {
  const payload = JSON.stringify({ id: "L-1", email: "lead@example.com" });
  const first = await signed(payload);
  const firstBody = await jsonOf(first);
  console.log(`webhook delivery 1: ${first.status} ${JSON.stringify(firstBody)}`);
  const second = await signed(payload);
  console.log(`webhook delivery 2: ${second.status} ${JSON.stringify(await jsonOf(second))}`);
  const bad = await fetch(`${api.url}/hooks/lead`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": "sha256=00" },
    body: payload,
  });
  console.log(`webhook bad signature: ${bad.status}`);
  expect(first.status === 202 && second.status === 202 && bad.status === 401, "The webhook answers were not 202/202/401");

  const runId = numberField(firstBody, "id") as RunId; // the API answers the numeric run ID
  await until("the run to park", async () => {
    const run = await host.runs.get(runId);
    return run?.status === "waiting" ? run : undefined;
  });

  const listResponse = await fetch(`${api.url}/runs?workflow=lead&limit=10`, { headers: auth });
  const list = await jsonOf(listResponse);
  const leadRuns = asObject(list)?.["runs"];
  const listed = Array.isArray(leadRuns) ? leadRuns.length : 0;
  console.log(`lead runs through the API: ${listed}`);
  expect(listed === 1, "The repeated delivery started a second run");

  const delivered = await fetch(`${api.url}/runs/${runId}/events/approve`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ value: { approved: true }, by: "example" }),
  });
  console.log(`delivery through the API: ${delivered.status} ${JSON.stringify(await jsonOf(delivered))}`);
  expect(delivered.status === 200, "The API refused the delivery");

  const tree = await until("the run tree", async () => {
    const response = await fetch(`${api.url}/runs/${runId}`, { headers: auth });
    if (!response.ok) throw new Error(`The tree request answered ${response.status}`);
    const summary = treeSummary(await jsonOf(response));
    return summary.status === "completed" ? summary : undefined;
  });
  console.log(`tree through the API: ${tree.text}`);

  await until("two schedule ticks", () => (polls >= 2 ? true : undefined), 15_000);
  const scheduled = await host.runs.find(note, "S-1");
  if (scheduled === undefined) throw new Error("The schedule started no run");
  const scheduledRun = await host.runs.get(scheduled);
  const noteRuns = await host.runs.list({ workflow: "note", limit: 10 });
  console.log(`schedule: ${polls} ticks over the same items, ${noteRuns.runs.length} runs ${String(scheduledRun?.status)}`);
  expect(noteRuns.runs.length === 2, "A repeated schedule item started a run twice");
} finally {
  try {
    await api.close();
  } finally {
    try {
      await host.close();
    } finally {
      await cleanup(database);
    }
  }
}

async function signed(body: string): Promise<Response> {
  const signature = createHmac("sha256", SECRET).update(body).digest("hex");
  return fetch(`${api.url}/hooks/lead`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": `sha256=${signature}` },
    body,
  });
}

async function jsonOf(response: Response): Promise<JsonValue> {
  return (await response.json()) as JsonValue; // a JSON response body is a JsonValue
}

function asObject(value: JsonValue | undefined): { [key: string]: JsonValue } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value;
}

function numberField(value: JsonValue, key: string): number {
  const field = asObject(value)?.[key];
  if (typeof field !== "number") throw new Error(`The answer has no numeric "${key}"`);
  return field;
}

function treeSummary(value: JsonValue): { text: string; status: string } {
  const root = asObject(value);
  const runs = root?.["runs"];
  const first = Array.isArray(runs) ? runs[0] : undefined;
  const run = asObject(first);
  if (run === undefined) throw new Error("The tree has no root run");
  const status = String(run["status"]);
  const operations = run["operations"];
  const ops = Array.isArray(operations)
    ? operations.map((operation) => {
        const entry = asObject(operation);
        return entry === undefined
          ? "?"
          : `${String(entry["kind"])} ${String(entry["key"])} ${String(entry["status"])}`;
      })
    : [];
  const trigger = asObject(run["trigger"]);
  const triggerText = trigger === undefined ? "parent" : `${String(trigger["kind"])} ${String(trigger["name"])}`;
  return {
    text: `${String(run["workflow"])} ${status} trigger=${triggerText} ops=[${ops.join(", ")}]`,
    status,
  };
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
