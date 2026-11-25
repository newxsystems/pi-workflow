// Drives the spike: webhook, SIGKILL between review 1 and coder 2, restart, approval, schedule, parallel children.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const dir = mkdtempSync(join(tmpdir(), "wf-spike-"));
const port = 18_799;
const url = `http://127.0.0.1:${port}`;
const start = async () => {
	const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server.ts", dir, String(port)], { stdio: "inherit" });
	for (let i = 0; i < 200; i++) {
		try {
			await fetch(`${url}/runs`);
			return child;
		} catch {
			await delay(25);
		}
	}
	throw new Error("The server did not start");
};
const post = async (path: string, value: unknown) =>
	(await fetch(url + path, { method: "POST", body: JSON.stringify(value) })).json() as Promise<any>;
const get = async (path: string) => (await fetch(url + path)).json() as Promise<any>;
const calls = () => readFileSync(`${dir}/calls.log`, "utf8").trim().split("\n");
const until = async <T>(what: string, probe: () => Promise<T | undefined> | T | undefined): Promise<T> => {
	for (let i = 0; i < 800; i++) {
		const value = await probe();
		if (value !== undefined && value !== false) return value;
		await delay(10);
	}
	console.log(calls().join("\n"), await get("/runs").catch(String), await get("/graph").catch(String));
	throw new Error(`Timed out: ${what}`);
};
const check = (name: string, ok: boolean, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
	if (!ok) process.exitCode = 1;
};

let server = await start();
const first = await post("/hooks/feature", { id: "F-1", text: "hard feature" });
const again = await post("/hooks/feature", { id: "F-1", text: "hard feature" });
check("a repeated webhook finds the same run", first.started && !again.started && first.id === again.id);
await post("/hooks/feature", { id: "F-2", text: "easy feature" });

// Kill once coder round 2 has been created (review 1 rejected) and while its model request is running.
await until("coder round 2", () => calls().some((line) => line.includes("[coder] Fix")) || undefined);
server.kill("SIGKILL");
await new Promise((resolve) => server.once("exit", resolve));
const before = calls().length;
console.log(`--- killed after ${before} log lines ---`);
server = await start();

const approval = await until("approval", async () =>
	(await get("/graph")).find((node: any) => node.kind === "wf.wait" && node.status === "sleeping"),
);
const waiting = (await get("/runs"))["feature:F-1"];
check("the run waits for approval without a process", waiting.status === "waiting", waiting.status);
// Seven more kills while it waits for a person: more than the crash limit of 5, which parked work does not use up.
for (let i = 0; i < 7; i++) {
	server.kill("SIGKILL");
	await new Promise((resolve) => server.once("exit", resolve));
	server = await start();
}
check("approve", (await post(`/events/${approval.id}`, "yes")).result === "delivered");
const done = await until("feature end", async () => {
	const state = (await get("/runs"))["feature:F-1"];
	return state.status === "terminal" ? state.outcome : undefined;
});
check("published after round 2", done.result?.status === "published" && done.result.rounds === 2, JSON.stringify(done));
const easy = (await get("/runs"))["feature:F-2"];
check("the easy path used one worker", easy.outcome?.result?.rounds === 0);
const leads = await until("leads", async () => {
	const runs = await get("/runs");
	const rows = ["lead:acme", "lead:globex"].map((key) => runs[key]);
	return rows.every((row) => row?.status === "terminal") ? rows : undefined;
});
check("children ran and joined", leads.every((row) => row.outcome.result.split(" | ").length === 3));
await until("more ticks", () => calls().filter((line) => line.startsWith("tick")).length >= 4 || undefined);
check("schedule started each lead once", Object.keys(await get("/runs")).filter((key) => key.startsWith("lead:")).length === 2);

const lines = calls();
const count = (text: string) => lines.filter((line) => line.startsWith(`model ${text}`)).length;
const paid = ["[triage] hard", "[planner]", "Your answer was not usable", "[coder] Implement", "[reviewer] round 1", "[reviewer] round 2"].map((text) => [text, count(text)] as const);
check("every finished model call was paid once", paid.every(([, n]) => n === 1), paid.map(([text, n]) => `${text}: ${n}`).join(", "));
check("only the request cut off by the kill was sent again", count("[coder] Fix") === 2, `${count("[coder] Fix")}`);
check("coder 2 kept coder 1's session", lines.some((line) => line.includes("[coder] Fix") && line.includes("turn 2")));
check("the publish effect ran once", lines.filter((line) => line === "publish F-1").length === 1);
check("never more than 2 agents at once", Math.max(...lines.map((line) => Number(/(\d+) at once/.exec(line)?.[1] ?? 0))) === 2);
check("no reports", !lines.some((line) => line.startsWith("REPORT")), lines.filter((line) => line.startsWith("REPORT")).join("; "));
console.log(`memory of the server: ${await rss(server.pid!)} MB`);
server.kill("SIGKILL");
console.log("\nlog:\n" + lines.join("\n"));

async function rss(pid: number): Promise<number> {
	const { execFileSync } = await import("node:child_process");
	return Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString()) / 1024);
}
