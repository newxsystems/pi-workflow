// Mini apps: pages that agents write for a person. How an answer names one, where it is stored, and what it may read.
import { randomBytes } from "node:crypto";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDocFamily, type ConversationId, type Cursor, type Harness, type Storage, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { obj, str } from "@earendil-works/pi-schema";
import type { AgentDefinition } from "./agents.ts";
import { fileProblem } from "./answer-files.ts";
import { errorText } from "./bounds.ts";
import { schemaProblem } from "./schema.ts";
import { SessionDoc } from "./session-doc.ts";

const MAX_PAGE_BYTES = 1024 * 1024;
const KEEP_MS = 30 * 24 * 60 * 60_000;
/** Mini apps began on this day, and the first ones have no time. */
const FIRST_SENT = Date.UTC(2027, 0, 1);
/** Below the time that a webhook has for its answer. */
const READ_TIMEOUT_MS = 8_000;

/** The answer field for a mini app. Its description is all that an agent is told about them, so every agent can build one. */
export const MiniApp = obj(
  {
    path: str({ minLength: 1, description: "The HTML file in your workspace" }),
    title: str({ minLength: 1, maxLength: 40, description: "The text of the button that opens it" }),
  },
  {
    description: [
      "A page you wrote that opens from a button under your message. Most answers need none: leave it out when text, a question with choices",
      "or a file does the job. It is for what a person has to explore, fill in with several values, adjust or play, or when they ask for one.",
      "One HTML file of at most 1 MB with all styles, scripts and images inside it; it has no internet. Make it for a phone screen and touch.",
      "It gets window.app: user {name}; theme {dark, colors}, with the colors also as CSS variables such as --tg-bg-color, --tg-text-color,",
      "--tg-button-color, --tg-button-text-color, --tg-hint-color, --tg-secondary-bg-color;",
      "send(data), a promise: gives you JSON as the person's next message and starts your work, so it works only right after they pressed something; then show that it was sent;",
      "read(tool, input), a promise: the text that this tool of yours gives now, for live figures; close(). There is no storage, alert, confirm, prompt or iframe.",
    ].join(" "),
  },
);

/** One stored page. It never changes. */
export type MiniAppState = {
  html: string;
  title: string;
  /** The session its data goes to; null for a notice. */
  conversationId: ConversationId | null;
  /** The tags of the run that sent it, which say where it was asked for. */
  tags: Record<string, string>;
  /** When it was sent. */
  at?: number;
};

const MiniAppDoc = defineDocFamily<MiniAppState, MiniAppState>({
  kind: "wf.mini-app",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

/** The key under which a mini app counts as a sent message, so that its data is a reply to it. */
export function miniAppKey(id: string): string {
  return `mini-app/${id}`;
}

/** What a connection needs to show stored mini apps. */
export type MiniApps = {
  open(id: string): Promise<Readonly<MiniAppState> | undefined>;
  /** Runs a tool that the agent's definition lists in `miniAppTools`. */
  read(id: string, tool: string, input: JsonValue): Promise<{ text: string } | { problem: string }>;
};

export type MiniAppStore = MiniApps & {
  /** Stores a page and returns its ID, which nobody can guess. */
  save(app: Omit<MiniAppState, "at">): Promise<string>;
  /** Deletes the pages sent more than 30 days ago. */
  prune(): Promise<void>;
};

export function miniAppStore(harness: Harness, storage: Storage, agents: ReadonlyMap<string, AgentDefinition>): MiniAppStore {
  const open = (id: string): Promise<Readonly<MiniAppState> | undefined> => harness.snapshot(MiniAppDoc, id, BACKGROUND_CONTEXT);
  return {
    open,
    async save(app) {
      if (Buffer.byteLength(app.html) > MAX_PAGE_BYTES) throw new Error(`A mini app has at most ${MAX_PAGE_BYTES} bytes`);
      const id = randomBytes(16).toString("hex");
      await harness.commit(async (tx) => void await tx.doc(MiniAppDoc, id, { ...structuredClone(app), at: Date.now() }), BACKGROUND_CONTEXT);
      return id;
    },
    async prune() {
      let cursor: Cursor | undefined;
      do {
        const query = { scope: { kind: "session" }, at: "current", kind: MiniAppDoc.definition.kind } as const;
        const page = await storage.scanDocuments(query, 100, cursor, BACKGROUND_CONTEXT);
        for (const { key } of page.items) {
          const app = key === undefined ? undefined : await open(key);
          if (key === undefined || app === undefined || Date.now() - (app.at ?? FIRST_SENT) < KEEP_MS) continue;
          await harness.commit((tx) => tx.retireDoc(MiniAppDoc, key), BACKGROUND_CONTEXT);
        }
        cursor = page.next;
      } while (cursor !== undefined);
    },
    async read(id, name, input) {
      const conversationId = (await open(id))?.conversationId;
      const session = conversationId == null ? undefined : await harness.snapshot(SessionDoc, conversationId, BACKGROUND_CONTEXT);
      const tool = agents.get(session?.agent ?? "default")?.miniAppTools.find((listed) => listed.name === name);
      if (conversationId == null || tool === undefined) return { problem: `A mini app cannot read "${name}"` };
      const problem = schemaProblem(tool.parameters, input);
      if (problem !== undefined) return { problem: `The input of ${name} does not fit: ${problem}` };
      const context = withAbortSignal(AbortSignal.timeout(READ_TIMEOUT_MS), BACKGROUND_CONTEXT);
      try {
        const result = await tool.execute(input as object, readApi(harness, conversationId), context); // its schema was checked
        const text = ("output" in result ? result.output ?? [] : []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
        return "isError" in result && result.isError === true ? { problem: text } : { text };
      } catch (error) {
        return { problem: `${name} failed: ${errorText(error)}` };
      }
    },
  };
}

/** The part of a tool's API that reading needs. Anything else is missing, so a tool that writes fails here. */
function readApi(harness: Harness, conversationId: ConversationId): ToolExecutionApi {
  const api: Pick<ToolExecutionApi, "conversationId" | "snapshot" | "env" | "now"> = {
    conversationId,
    snapshot: harness.snapshot.bind(harness),
    env: undefined,
    now: Date.now,
  };
  return api as ToolExecutionApi; // on purpose incomplete, as said above
}

/** Why the mini app in this field of an answer cannot be sent, or undefined when it can. */
export async function miniAppProblem(
  answer: JsonValue,
  field: string,
  env: ExecutionEnv | undefined,
  context: Context,
): Promise<string | undefined> {
  const app = typeof answer === "object" && answer !== null && !Array.isArray(answer) ? answer[field] : undefined;
  if (app === undefined || app === null) return undefined;
  const path = typeof app === "object" && !Array.isArray(app) ? app["path"] : undefined;
  if (typeof path !== "string") return `${field} needs a path`;
  if (env === undefined) return `${field} names a file, but this step has no workspace`;
  const root = await env.canonicalPath(env.cwd, context);
  if (!root.ok) return `the workspace cannot be read: ${root.error.message}`;
  const problem = await fileProblem(path, root.value, env, context, MAX_PAGE_BYTES);
  if (problem !== undefined) return `${field}: ${JSON.stringify(path)} ${problem}`;
  const html = await env.readTextFile(path, context);
  if (!html.ok) return `${field}: ${JSON.stringify(path)} cannot be read: ${html.error.message}`;
  const wrong = pageProblem(html.value);
  return wrong === undefined ? undefined : `${field}: ${JSON.stringify(path)} ${wrong}`;
}

function pageProblem(html: string): string | undefined {
  if (!/<[a-z!][^>]*>/i.test(html)) return "is not an HTML page";
  const loaded = /<(?:script|link|img|iframe|audio|video|source)\b[^>]*?\s(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi;
  for (const [, address = ""] of html.matchAll(loaded)) {
    // Anything else may be text that a script puts together.
    if (!/^(?:https?:|\/\/)|^[\w./-]+\.(?:m?js|css|svg|png|jpe?g|gif|webp|mp[34]|woff2?)$/i.test(address)) continue;
    return `loads ${address.slice(0, 200)}, but the page has no internet and no other files; put it inside`;
  }
  return undefined;
}
