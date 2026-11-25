// Example 10: the web UI with a real model. The app itself makes no call: a run does, and every run is paid.
import { join } from "node:path";
import { arr, bool, obj, str } from "@earendil-works/pi-schema";
import { defineAgent, defineApp, defineWorkflow, openModels } from "../src/index.ts";
import { webUi } from "../ui/index.ts";

const model = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" } as const;
const Outline = obj({ points: arr(str()) });
const Draft = obj({ title: str(), body: str() });
const Review = obj({ issues: arr(str()), approved: bool() });

const planner = defineAgent({
  name: "planner",
  model,
  instructions: "You plan short briefs. Give three to five points, one short sentence each.",
  maxTurns: 6,
});

const writer = defineAgent({
  name: "writer",
  model,
  instructions: "You write briefs in Markdown, about 150 words, with a title and short paragraphs.",
  maxTurns: 6,
});

const reviewer = defineAgent({
  name: "reviewer",
  model,
  instructions:
    "You review briefs. List concrete problems only, and approve only when the brief is clear and complete.",
  maxTurns: 6,
});

// plan → write → review, and one revision when the reviewer says no. Three sessions, so the UI has three to show.
const brief = defineWorkflow({
  name: "brief",
  version: 1,
  input: obj({ topic: str() }),
  async run(ctx, input) {
    const outline = await ctx.agent("plan", {
      agent: "planner",
      prompt: `Plan a brief about: ${input.topic}`,
      schema: Outline,
      session: "planner",
      tags: { role: "planner" },
    });

    const points = outline.points.map((point) => `- ${point}`).join("\n");
    const first = await ctx.agent("draft", {
      agent: "writer",
      prompt: `Write the brief about "${input.topic}" from these points:\n${points}`,
      schema: Draft,
      session: "writer",
      tags: { role: "writer" },
    });

    const review = await ctx.agent("review", {
      agent: "reviewer",
      prompt: `Review this brief about "${input.topic}".\n\nTitle: ${first.title}\n\n${first.body}`,
      schema: Review,
      session: "reviewer",
      tags: { role: "reviewer" },
    });
    if (review.approved) return { ...first, rounds: 1, issues: [] };

    const fixed = await ctx.agent("revise", {
      agent: "writer",
      prompt: `Fix these issues in the brief about "${input.topic}":\n${review.issues.map((issue) => `- ${issue}`).join("\n")}\n\nCurrent text:\n${first.body}`,
      schema: Draft,
      session: "writer",
      tags: { role: "writer" },
    });
    return { ...fixed, rounds: 2, issues: review.issues };
  },
});

console.log("Example 10: the web UI with the real model opencode-go/deepseek-v4.1-flash");
console.log(
  '  node src/cli.ts start brief first-run \'{"topic":"why durable workflows matter"}\' --url http://127.0.0.1:8791',
);

export default defineApp({
  database: join(import.meta.dirname, "..", "data", "example-10.sqlite"),
  workflows: [brief],
  agents: [planner, writer, reviewer],
  models: openModels(),
  defaultModel: model,
  limits: { agents: 2 },
  http: { port: 8791, hostname: "127.0.0.1" },
  ui: webUi(),
});
