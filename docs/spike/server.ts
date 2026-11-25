// Spike host: two workflows, one schedule, one webhook, an approval endpoint. The model is scripted (no network).
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { arr, int, obj, oneOf, str } from "@earendil-works/pi-schema";
import { createRegistry, defineExtension, Harness, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { defineWorkflow, engineTasks, ensureSchedule, Event, Runs, startRun } from "./engine.ts";

const [dir, port] = [process.argv[2]!, Number(process.argv[3])];
const log = (line: string) => appendFileSync(`${dir}/calls.log`, `${line}\n`);
const context = BACKGROUND_CONTEXT;

// ─── Workflows: this is what a user of the framework writes ─────────────────────────────────────────────────────────

const Triage = obj({ complexity: oneOf(["low", "high"]) });
const Text = obj({ text: str() });
const Review = obj({ grade: int(), issues: arr(str()) });

const feature = defineWorkflow<{ id: string; text: string }, { status: string; rounds: number }>({
	name: "feature",
	version: 1,
	async run(ctx, input) {
		const triage = await ctx.agent<{ complexity: string }>("triage", { prompt: `[triage] ${input.text}`, schema: Triage });
		if (triage.complexity === "low") {
			await ctx.agent("worker", { prompt: `[worker] ${input.text}`, schema: Text });
			return { status: "done", rounds: 0 };
		}
		const plan = await ctx.agent<{ text: string }>("plan", { prompt: `[planner] ${input.text}`, schema: Text });
		let issues: string[] = [];
		for (let round = 1; round <= 3; round++) {
			const prompt = round === 1 ? `[coder] Implement this plan: ${plan.text}` : `[coder] Fix: ${issues.join("; ")}`;
			const code = await ctx.agent<{ text: string }>(`code-${round}`, { session: "coder", prompt, schema: Text });
			const review = await ctx.agent<{ grade: number; issues: string[] }>(`review-${round}`, {
				session: "reviewer",
				prompt: `[reviewer] round ${round}: ${code.text}`,
				schema: Review,
			});
			if (review.grade >= 90 && review.issues.length === 0) {
				const decision = await ctx.waitFor("approve", { timeoutMs: 86_400_000 });
				const ok = decision.kind === "value" && decision.value === "yes";
				if (ok) await ctx.step("publish", () => (log(`publish ${input.id}`), "published"));
				return { status: ok ? "published" : "rejected", rounds: round };
			}
			issues = review.issues;
		}
		throw new Error("Review did not pass after 3 rounds");
	},
});

const research = defineWorkflow<{ lead: string; topic: string }, string>({
	name: "research",
	version: 1,
	run: async (ctx, { lead, topic }) =>
		(await ctx.agent<{ text: string }>("research", { prompt: `[research] ${lead} ${topic}`, schema: Text })).text,
});

const lead = defineWorkflow<{ lead: string }, string>({
	name: "lead",
	version: 1,
	async run(ctx, input) {
		const parts = await Promise.all(
			["profile", "fit", "design"].map((topic) => ctx.child(topic, research, { lead: input.lead, topic })),
		);
		await ctx.sleep("pause", 200);
		return parts.join(" | ");
	},
});

// ─── Scripted model ─────────────────────────────────────────────────────────────────────────────────────────────────

let running = 0;
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses(
	Array.from({ length: 500 }, () => async (transcript: { messages: readonly { role: string; content: unknown }[] }) => {
		const users = transcript.messages.filter((message) => message.role === "user");
		const content = users.at(-1)!.content as string | { text?: string }[];
		const prompt = typeof content === "string" ? content : content.map((part) => part.text ?? "").join("");
		running++;
		log(`model ${prompt.slice(0, 60)} (turn ${users.length} of its session, ${running} at once)`);
		await delay(150);
		running--;
		const answer = prompt.includes("[triage]")
			? { complexity: prompt.includes("hard") ? "high" : "low" }
			: prompt.includes("[reviewer]")
				? prompt.includes("round 1")
					? { grade: 60, issues: ["missing test"] }
					: { grade: 95, issues: [] }
				: { text: `ok: ${prompt.slice(0, 24)}` };
		// The planner's first answer is prose, to exercise the schema retry.
		const prose = prompt.includes("[planner]") && !prompt.includes("not usable");
		return fauxAssistantMessage(prose ? "Here is a plan..." : JSON.stringify(answer));
	}),
);

// ─── Host ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const registry = createRegistry();
registry.install(defineExtension({ name: "workflows", tasks: [...engineTasks, feature.task, research.task, lead.task] }));
const harness = await Harness.open(
	await openNodeSqliteStorage(`${dir}/wf.sqlite`),
	{ models, registry, onReport: (report) => log(`REPORT ${report.kind} ${String(report.error)}`) },
	context,
);
const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
let ticks = 0;
await harness.commit(
	(tx) =>
		ensureSchedule(tx, root.id, {
			name: "leads",
			everyMs: 1_000,
			poll: async () => {
				log(`tick ${++ticks}`);
				return ["acme", "globex"].map((name) => ({ key: name, workflow: lead as never, input: { lead: name } }));
			},
		}),
	context,
);
harness.resume();

createServer(async (request, response) => {
	const reply = (status: number, value: unknown) => {
		response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
	};
	try {
		let body = "";
		for await (const chunk of request) body += chunk;
		const path = request.url ?? "/";
		if (request.method === "POST" && path === "/hooks/feature") {
			const input = JSON.parse(body) as { id: string; text: string };
			// Answered only once the run is stored; a retried delivery finds the same run.
			const run = await harness.commit(
				(tx) => startRun(tx, root.id, { key: input.id, workflow: feature as never, input }),
				context,
			);
			return reply(202, run);
		}
		if (request.method === "POST" && path.startsWith("/events/")) {
			const id = Number(path.slice("/events/".length)) as TaskId;
			return reply(200, { result: await harness.signal(id, Event, "event", { value: JSON.parse(body) }, context) });
		}
		if (path === "/runs") {
			const runs = (await harness.snapshot(Runs, context))?.byKey ?? {};
			const rows: Record<string, unknown> = {};
			for (const [key, id] of Object.entries(runs)) rows[key] = (await harness.getTask(id, context))?.state;
			return reply(200, rows);
		}
		if (path === "/graph") {
			const graph = await harness.watchTaskGraph(context);
			const nodes = Object.values(graph.value.tasks).map(({ id, kind, owner, state }) => ({ id, kind, owner, status: state.status }));
			await graph.stop();
			return reply(200, nodes);
		}
		reply(404, {});
	} catch (error) {
		reply(500, { error: String(error) });
	}
}).listen(port, "127.0.0.1", () => log("started"));
