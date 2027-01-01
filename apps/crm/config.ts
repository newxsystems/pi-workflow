// The CRM app's fixed configuration: environment, prompts, images and paths. What changes while it runs is in settings.ts.
import "./env.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openModels, type EnvironmentReference } from "../../src/index.ts";
import type { ResearchType } from "./rules.ts";
import { withExtraModels } from "./extra-models.ts";
import { guardModelLimits } from "./model-limit.ts";
import { MOST } from "./settings.ts";
import { TwentyClient } from "./twenty/client.ts";

const PROMPT_DIR = new URL("./prompts/", import.meta.url);

export const DATA_DIR = join(import.meta.dirname, "..", "..", "data");
/** The engine's database: CRM_DATABASE names another file, so each benchmark run keeps its own record. */
export const DATABASE = (process.env["CRM_DATABASE"] ?? "").trim() || join(DATA_DIR, "crm.sqlite");
/** Where a benchmark keeps the Maps and PageSpeed answers every run shares; empty (the normal host) asks each time. */
export const PINNED_INPUTS_DIR = (process.env["BENCH_INPUTS_DIR"] ?? "").trim();
/** The harvest's own small database; its tools read and write it, not the engine's. */
export const HARVEST_DATABASE = join(DATA_DIR, "harvest.sqlite");
/**
 * The credentials this app uses. `CRM_AUTH_FILE` names a JSON file of literal API keys, like pi's own auth.json
 * (`{"opencode-go": {"type": "api_key", "key": "…"}}`); without it the host's pi credentials are used. That file is the
 * whole store, so every provider a model setting names needs an entry there, and a stored key wins over
 * `OPENCODE_API_KEY` in the environment.
 */
const AUTH_FILE = (process.env["CRM_AUTH_FILE"] ?? "").trim();
export const MODELS = guardModelLimits(withExtraModels(AUTH_FILE === "" ? openModels() : openModels({ authFile: AUTH_FILE })));
const image = (process.env["RESEARCH_IMAGE"] ?? "").trim();
export const RESEARCH_IMAGE = image === "" ? "pi-workflows-research:1" : image;
export const RESEARCH_ENV: EnvironmentReference = { kind: "docker", image: RESEARCH_IMAGE, workspace: "research" };
export const FORM_ENV: EnvironmentReference = { kind: "docker", image: RESEARCH_IMAGE, workspace: "form" };
/** The supervisor's own workspace, one per conversation; the image has a browser. Without Docker it still answers. */
export const CHAT_ENV: EnvironmentReference = { kind: "docker", image: RESEARCH_IMAGE, workspace: "chat", onUse: true };
export const FORM_REPLY_TO = (process.env["FORM_REPLY_TO"] ?? "").trim();
/**
 * The Twenty workspace member that approves reviewer-passed form drafts (owner, 2026-12-18: no manual approval).
 * Empty turns auto-approval off and forms wait for a person, as before.
 */
export const FORM_AUTO_APPROVER_ID = (process.env["FORM_AUTO_APPROVER_ID"] ?? "").trim();
/** The message in the form's workspace: filled from a file, its quotes and line breaks reach the form unchanged. */
export const FORM_MESSAGE_FILE = "/workspace/message.txt";
/** The field scan the form agent runs in the page, so it fills only fields a person can see (never a honeypot). */
export const FORM_FIELDS_FILE = "/workspace/form-fields.js";
export const FORM_FIELDS_SCRIPT = await readFile(new URL("./outreach/form-fields.js", import.meta.url), "utf8");
/** Our mailbox on NightMail (docs/tasks/m7o-crm-mail.md); without the key nobody reads it. */
export const NIGHTMAIL_API_KEY = (process.env["NIGHTMAIL_API_KEY"] ?? "").trim();
/** The ID of the mailbox FORM_REPLY_TO names, `mbx_…`. */
export const NIGHTMAIL_INBOX = (process.env["NIGHTMAIL_INBOX"] ?? "").trim();
/** Signs NightMail's calls to us, `whsec_…`. */
export const NIGHTMAIL_WEBHOOK_SECRET = (process.env["NIGHTMAIL_WEBHOOK_SECRET"] ?? "").trim();
export const SENDER_NAME = (process.env["SENDER_NAME"] ?? "Amir").trim() || "Amir";
export const SENDER_WEBSITE = (process.env["SENDER_WEBSITE"] ?? "newxsystems.com").trim() || "newxsystems.com";
export const SENDER_EMAIL = (process.env["SENDER_EMAIL"] ?? FORM_REPLY_TO).trim();
export const SENDER_POSTAL_ADDRESS = (process.env["SENDER_POSTAL_ADDRESS"] ?? "").trim();
/** The sender's last name, for forms that require one (owner, 2026-12-18): SENDER_LAST_NAME, empty unless set. */
export const SENDER_LAST_NAME = (process.env["SENDER_LAST_NAME"] ?? "").trim();
/** Our phone number, for forms that require one: SENDER_PHONE, empty unless set. The form agent never makes one up. */
export const SENDER_PHONE = (process.env["SENDER_PHONE"] ?? "").trim();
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
/** The most harvest runs at once: two would work the same square. */
export const MAX_HARVESTS = 1;
/** Conversations with the supervisor at once, beside the work. */
const MAX_CHATS = 4;
/** One mail after the other (owner, 2027-01-02). */
export const MAX_MAILS = 1;
/** The app's agent limit: a slot for every run the limits can allow, so no run waits for one with old data. */
export const MAX_AGENTS = MOST.research + MOST.writes + MOST.forms + MAX_HARVESTS + MAX_CHATS + MAX_MAILS;
export const RESEARCH_STAGES = ["NEW", "CHECKED", "SCORED", "NEEDS_CHANNEL"] as const;

const port = Number(process.env["CRM_PORT"] ?? 8792);
if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`CRM_PORT must be a port number, not ${String(process.env["CRM_PORT"])}`);
export const PORT = port;
/** One client for the whole process; its queue serializes every request and keeps the rate. */
export const TWENTY = new TwentyClient();

export const COMMON_PROMPT = await readFile(new URL("common.md", PROMPT_DIR), "utf8");
export const HARVEST_PROMPT = await readFile(new URL("harvest.md", PROMPT_DIR), "utf8");
export const SUPERVISOR_PROMPT = await readFile(new URL("supervisor.md", PROMPT_DIR), "utf8");
export const MAIL_PROMPT = await readFile(new URL("mail-reader.md", PROMPT_DIR), "utf8");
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

