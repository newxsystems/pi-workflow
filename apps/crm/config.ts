// The CRM app's configuration: environment, the six type prompts, the model, the research image and the limits.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEnvFile } from "node:process";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ModelRef } from "@earendil-works/pi-durable";
import { openModels, type EnvironmentReference } from "../../src/index.ts";
import type { ResearchType } from "./rules.ts";
import { withExtraModels } from "./extra-models.ts";
import { guardModelLimits } from "./model-limit.ts";
import { TwentyClient } from "./twenty/client.ts";

const PROMPT_DIR = new URL("./prompts/", import.meta.url);

// The app's own `.env`; a missing file means the variables are already in the environment.
try {
  loadEnvFile(join(import.meta.dirname, ".env"));
} catch {
  // No .env file.
}

function modelRef(value: string): ModelRef {
  const split = value.indexOf("/");
  const provider = split < 0 ? "" : value.slice(0, split);
  const modelId = split < 0 ? "" : value.slice(split + 1);
  if (provider === "" || modelId === "") throw new Error(`A model must be provider/model, not ${JSON.stringify(value)}`);
  return { provider, modelId };
}

function thinkingLevel(raw: string | undefined): ModelThinkingLevel {
  const value = (raw ?? "").trim() || "high";
  const level = (["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const).find((known) => known === value);
  if (level === undefined) throw new Error(`RESEARCH_THINKING is not a thinking level: ${JSON.stringify(raw)}`);
  return level;
}

export const DATA_DIR = join(import.meta.dirname, "..", "..", "data");
/** The engine's database: CRM_DATABASE names another file, so each benchmark run keeps its own record. */
export const DATABASE = (process.env["CRM_DATABASE"] ?? "").trim() || join(DATA_DIR, "crm.sqlite");
/** Where a benchmark keeps the Maps and PageSpeed answers every run shares; empty (the normal host) asks each time. */
export const PINNED_INPUTS_DIR = (process.env["BENCH_INPUTS_DIR"] ?? "").trim();
/** The harvest's own small database; its tools read and write it, not the engine's. */
export const HARVEST_DATABASE = join(DATA_DIR, "harvest.sqlite");
export const RESEARCH_MODEL = modelRef((process.env["RESEARCH_MODEL"] ?? "opencode-go/deepseek-v4.1-flash").trim());
/** The six research agents' effort: RESEARCH_THINKING, high unless set. */
export const RESEARCH_THINKING = thinkingLevel(process.env["RESEARCH_THINKING"]);
/** The outreach writers' and reviewers' model (owner, 2026-12-17: Muse is gone from OpenCode Go): DeepSeek V4.1 Flash unless WRITE_MODEL names another. */
export const WRITE_MODEL = modelRef((process.env["WRITE_MODEL"] ?? "opencode-go/deepseek-v4.1-flash").trim());
/** The contact-form agent's model (owner, 2026-12-17: Muse is gone from OpenCode Go): DeepSeek V4.1 Flash unless FORM_MODEL names another. */
export const FORM_MODEL = modelRef((process.env["FORM_MODEL"] ?? "opencode-go/deepseek-v4.1-flash").trim());
/** The harvester's fixed model (owner, 2026-12-18): SubQ Savant 1.4 Free, whatever RESEARCH_MODEL says. */
export const HARVEST_MODEL: ModelRef = { provider: "opencode-go", modelId: "subq-savant-1.4-free" };

/**
 * The credentials this app uses. `CRM_AUTH_FILE` names a JSON file of literal API keys, like pi's own auth.json
 * (`{"opencode-go": {"type": "api_key", "key": "…"}}`); without it the host's pi credentials are used. That file is the
 * whole store, so every provider named in RESEARCH_MODEL needs an entry there, and a stored key wins over
 * `OPENCODE_API_KEY` in the environment.
 */
const AUTH_FILE = (process.env["CRM_AUTH_FILE"] ?? "").trim();
export const MODELS = guardModelLimits(
  withExtraModels(AUTH_FILE === "" ? openModels() : openModels({ authFile: AUTH_FILE })),
  RESEARCH_MODEL,
);
const image = (process.env["RESEARCH_IMAGE"] ?? "").trim();
export const RESEARCH_IMAGE = image === "" ? "pi-workflows-research:1" : image;
export const RESEARCH_ENV: EnvironmentReference = { kind: "docker", image: RESEARCH_IMAGE, workspace: "research" };
export const FORM_ENV: EnvironmentReference = { kind: "docker", image: RESEARCH_IMAGE, workspace: "form" };
export const FORM_REPLY_TO = (process.env["FORM_REPLY_TO"] ?? "").trim();
/**
 * The Twenty workspace member that approves reviewer-passed form drafts (owner, 2026-12-18: no manual approval).
 * Empty turns auto-approval off and forms wait for a person, as before.
 */
export const FORM_AUTO_APPROVER_ID = (process.env["FORM_AUTO_APPROVER_ID"] ?? "").trim();
/** A form's required subject field; the approved message has none, so this one fixed line stands in. */
export const FORM_SUBJECT = "Your website";
/** The message in the form's workspace: filled from a file, its quotes and line breaks reach the form unchanged. */
export const FORM_MESSAGE_FILE = "/workspace/message.txt";
/** The field scan the form agent runs in the page, so it fills only fields a person can see (never a honeypot). */
export const FORM_FIELDS_FILE = "/workspace/form-fields.js";
export const FORM_FIELDS_SCRIPT = await readFile(new URL("./outreach/form-fields.js", import.meta.url), "utf8");
export const SENDER_NAME = (process.env["SENDER_NAME"] ?? "Amir").trim() || "Amir";
export const SENDER_WEBSITE = (process.env["SENDER_WEBSITE"] ?? "newxsystems.com").trim() || "newxsystems.com";
export const SENDER_EMAIL = (process.env["SENDER_EMAIL"] ?? FORM_REPLY_TO).trim();
export const SENDER_POSTAL_ADDRESS = (process.env["SENDER_POSTAL_ADDRESS"] ?? "").trim();
/** The sender's last name, for forms that require one (owner, 2026-12-18): SENDER_LAST_NAME, empty unless set. */
export const SENDER_LAST_NAME = (process.env["SENDER_LAST_NAME"] ?? "").trim();
/** Our phone number, for forms that require one: SENDER_PHONE, empty unless set. The form agent never makes one up. */
export const SENDER_PHONE = (process.env["SENDER_PHONE"] ?? "").trim();
/** Our company name as the writer gives it, for a form's company field. */
export const SENDER_COMPANY = "newxsystems";
/**
 * The Google Maps scraper's Docker image, pinned to the version gmap-crawler runs (its CSV columns are the ones read).
 * The host never pulls it. `GMAPS_IMAGE=` (empty) turns the lookups off, and the research types then read the Google
 * listing by hand as before.
 */
export const GMAPS_IMAGE = (process.env["GMAPS_IMAGE"] ?? "gosom/google-maps-scraper:v1.30.1").trim();
/** Survives a restart, so a restarted host does not go straight back to a Google that refused it. */
export const GMAPS_STATE_FILE = join(DATA_DIR, "gmaps-state.json");

export const EVIDENCE_DIR = "/workspace/evidence";
export const SHARED_DIR = "/workspace/shared";
export const MAX_ATTEMPTS = 2;
/** The most lead runs at once: RESEARCH_MAX_ACTIVE, 6 unless set. */
export const MAX_EXECUTIONS = intEnv("RESEARCH_MAX_ACTIVE", 6, 1, 20);
/** The most outreach-write runs at once, one per lead. */
export const MAX_WRITES = 2;
/** The most contact-form runs at once: FORM_MAX_ACTIVE, 1 unless set. */
export const MAX_FORMS_ACTIVE = intEnv("FORM_MAX_ACTIVE", 1, 1, 20);
/** The most contact-form submissions started in any rolling hour: FORM_PER_HOUR, 4 unless set. */
export const FORMS_PER_HOUR = intEnv("FORM_PER_HOUR", 4, 1, 1_000);
/** The leads' clock, for the form quiet hours (owner, 2026-12-12: Los Angeles time). */
export const FORM_TIME_ZONE = "America/Los_Angeles";
/** No form submission starts in this window of FORM_TIME_ZONE time: FORM_QUIET_HOURS, `00:00-08:00` unless set, empty for none. */
export const FORM_QUIET_HOURS = quietHours(process.env["FORM_QUIET_HOURS"] ?? "00:00-08:00");
/** When true, forms are submitted during the quiet hours too. */
export const FORM_IGNORE_QUIET_HOURS = boolEnv("FORM_IGNORE_QUIET_HOURS", false);
/** The most harvest runs at once. */
export const MAX_HARVESTS = 1;
/** The six harvest runs' goal: 200 leads a day, rounded up per 4-hour slot. It is a minimum. */
export const HARVEST_GOAL = 34;
/** The two probes that start a square no earlier run searched, in order. */
export const HARVEST_PROBES: readonly string[] = ["rug", "carpet"];
/** gmap-crawler's keywords, first group: the core trades, searched on every worked square. */
export const HARVEST_KEYWORDS_FIRST: readonly string[] = [
  "carpet store",
  "carpet shop",
  "rug store",
  "carpet cleaning",
  "rug cleaning",
];
/** gmap-crawler's keywords, second group: searched only when one of the first five showed results. */
export const HARVEST_KEYWORDS_MORE: readonly string[] = [
  "oriental rug store",
  "area rug store",
  "carpet installation",
  "carpet remnants",
  "carpet wholesale",
];
/** The app's agent limit: one slot for every run the schedules may start, so no run waits for a slot with old data. */
export const MAX_AGENTS = MAX_EXECUTIONS + MAX_WRITES + MAX_FORMS_ACTIVE + MAX_HARVESTS;
export const WRITE_MAX_ROUNDS = 3;
export const WRITE_ATTEMPTS = 2;
export const WRITE_MODEL_NAME = `${WRITE_MODEL.provider}/${WRITE_MODEL.modelId}`;
export const RESEARCH_STAGES = ["NEW", "CHECKED", "SCORED", "NEEDS_CHANNEL"] as const;

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = raw.trim().toLowerCase();
  if (value === "" || value === "false" || value === "0") return false;
  if (value === "true" || value === "1") return true;
  throw new Error(`${name} must be true or false, not ${JSON.stringify(raw)}`);
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, not ${JSON.stringify(raw)}`);
  return value;
}

/** A daily window as minutes after midnight, start inclusive, end exclusive; the end may be past midnight. */
export type QuietHours = { readonly start: number; readonly end: number } | undefined;

function quietHours(raw: string): QuietHours {
  const value = raw.trim();
  if (value === "") return undefined;
  const [start, end] = value.split("-").map(clockMinutes);
  if (start === undefined || end === undefined || value.split("-").length !== 2 || start === end) {
    throw new Error(`FORM_QUIET_HOURS must look like 00:00-08:00, not ${JSON.stringify(raw)}`);
  }
  return { start, end };
}

/** `HH:MM` as minutes after midnight, 00:00 to 24:00; undefined when it is not a clock time. */
function clockMinutes(text: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (match === null) return undefined;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= 24 * 60 ? minutes : undefined;
}

const port = Number(process.env["CRM_PORT"] ?? 8792);
if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`CRM_PORT must be a port number, not ${String(process.env["CRM_PORT"])}`);
export const PORT = port;
/** When true, scheduled polls start no new workflow runs during DeepSeek's 2x UTC peak windows. */
export const SKIP_PEAK_HOURS = boolEnv("SKIP_PEAK_HOURS", false);

/** One client for the whole process; its queue serializes every request and keeps the rate. */
export const TWENTY = new TwentyClient();

export const COMMON_PROMPT = await readFile(new URL("common.md", PROMPT_DIR), "utf8");
export const HARVEST_PROMPT = await readFile(new URL("harvest.md", PROMPT_DIR), "utf8");
export const FORM_PROMPT = await readFile(new URL("outreach-form.md", PROMPT_DIR), "utf8");
export const WRITE_COMMON = await readFile(new URL("outreach-write-common.md", PROMPT_DIR), "utf8");
export const WRITE_WRITER = await readFile(new URL("outreach-write-writer.md", PROMPT_DIR), "utf8");
export const WRITE_REVIEWER = await readFile(new URL("outreach-write-reviewer.md", PROMPT_DIR), "utf8");
export const FIRST_WRITER = await readFile(new URL("outreach-first-writer.md", PROMPT_DIR), "utf8");
export const FIRST_REVIEWER = await readFile(new URL("outreach-first-reviewer.md", PROMPT_DIR), "utf8");
/** The signal selection rules: the writer follows them, the reviewer checks the draft against them. */
export const WRITE_SELECTION = await readFile(new URL("outreach-signal-selection.md", PROMPT_DIR), "utf8");

const typePrompts = new Map<ResearchType, string>();
for (const [type, file] of [
  ["PROFILE", "profile.md"],
  ["BUSINESS_FIT", "business-fit.md"],
  ["TECHNICAL", "technical.md"],
  ["CONTENT", "content.md"],
  ["DESIGN_REVIEW", "design-review.md"],
  ["CHANNEL_HUNT", "channel-hunt.md"],
] as const) {
  typePrompts.set(type, await readFile(new URL(file, PROMPT_DIR), "utf8"));
}

/** The type prompt each agent appends to `common.md`. */
export function typePrompt(type: ResearchType): string {
  const prompt = typePrompts.get(type);
  if (prompt === undefined) throw new Error(`No prompt for research type ${type}`);
  return prompt;
}

