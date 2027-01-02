// The personal app's fixed configuration: database, models, workspace image, port and prompts.
import "./env.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openModels, type EnvironmentReference } from "../../src/index.ts";
import { withExtraModels } from "./extra-models.ts";

const PROMPT_DIR = new URL("./prompts/", import.meta.url);

export const DATA_DIR = join(import.meta.dirname, "..", "..", "data");
export const DATABASE = (process.env["PERSONAL_DATABASE"] ?? "").trim() || join(DATA_DIR, "personal.sqlite");

/**
 * The credentials this app uses. `PERSONAL_AUTH_FILE` names a JSON file of API keys, like pi's own auth.json; without
 * it the host's pi credentials are used.
 */
const AUTH_FILE = (process.env["PERSONAL_AUTH_FILE"] ?? "").trim();
export const MODELS = withExtraModels(AUTH_FILE === "" ? openModels() : openModels({ authFile: AUTH_FILE }));

const image = (process.env["PERSONAL_WORKSPACE_IMAGE"] ?? "").trim();
export const WORKSPACE_IMAGE = image === "" ? "pi-workflows-personal-workspace:1" : image;
/** The assistant's own workspace, one per conversation; starts on first use, so plain text replies work without Docker. */
export const CHAT_ENV: EnvironmentReference = { kind: "docker", image: WORKSPACE_IMAGE, workspace: "chat", onUse: true };

/** Simultaneous conversations plus headroom for background workflows added later. */
export const MAX_AGENTS = 8;

const port = Number(process.env["PERSONAL_PORT"] ?? 8793);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  throw new Error(`PERSONAL_PORT must be a port number, not ${String(process.env["PERSONAL_PORT"])}`);
}
export const PORT = port;

export const ASSISTANT_PROMPT = await readFile(new URL("assistant.md", PROMPT_DIR), "utf8");

/** Host-only SSH key and known_hosts paths; never mounted into the agent's Docker workspace. */
export const SSH_KEY_PATH = (process.env["SSH_KEY_PATH"] ?? "").trim() || join(DATA_DIR, "ssh", "id_air");
export const SSH_KNOWN_HOSTS = (process.env["SSH_KNOWN_HOSTS"] ?? "").trim() || join(DATA_DIR, "ssh", "known_hosts");
