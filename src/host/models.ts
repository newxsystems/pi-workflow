// Models from pi-ai's built-in providers, with a read-only credential store over pi's auth.json.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore,
  MutableModels,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { errorText } from "../engine/bounds.ts";

/** The default location of pi's own credential file. */
export function defaultAuthFile(): string {
  return join(homedir(), ".pi", "agent", "auth.json");
}

/** A store that reads only literal API keys from the file and refuses every write. */
class AuthFileStore implements CredentialStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async read(providerId: string, _options?: AuthOperationOptions): Promise<Credential | undefined> {
    const file = await readAuthFile(this.#path);
    const entry = file[providerId];
    if (entry === undefined) return undefined;
    if (!isObject(entry) || entry["type"] !== "api_key") {
      throw new Error(`Provider "${providerId}" does not have a literal API key`);
    }
    const key = entry["key"];
    if (typeof key !== "string" || key === "" || key.startsWith("!") || key.startsWith("$")) {
      throw new Error(`Provider "${providerId}" does not have a literal API key`);
    }
    const rawEnv = entry["env"];
    const env: Record<string, string> = {};
    if (isObject(rawEnv)) {
      for (const [name, value] of Object.entries(rawEnv)) {
        if (typeof value === "string") env[name] = value;
      }
    }
    return {
      type: "api_key",
      key,
      ...(Object.keys(env).length === 0 ? {} : { env }),
    };
  }

  async list(_options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    const file = await readAuthFile(this.#path);
    const found: CredentialInfo[] = [];
    for (const [providerId, entry] of Object.entries(file)) {
      if (!isObject(entry)) continue;
      const type = entry["type"];
      if (type === "api_key" || type === "oauth") found.push({ providerId, type });
    }
    return found;
  }

  async modify(
    providerId: string,
    _fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    _options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    throw new Error(`Provider "${providerId}" uses a read-only credential store`);
  }

  async delete(providerId: string, _options?: AuthOperationOptions): Promise<void> {
    throw new Error(`Provider "${providerId}" uses a read-only credential store`);
  }
}

/**
 * `openModels()`: every built-in provider, reading credentials from pi's auth.json at each use. The collection stays
 * mutable so an app can add a provider's models the catalog does not list yet.
 */
export function openModels(options?: { authFile?: string }): MutableModels {
  return builtinModels({ credentials: new AuthFileStore(options?.authFile ?? defaultAuthFile()) });
}

async function readAuthFile(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = isObject(error) ? error["code"] : undefined;
    if (code === "ENOENT") return {};
    throw new Error(`Could not read the credential file: ${errorText(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown; // the auth file is JSON data
  } catch {
    throw new Error("The credential file is not JSON");
  }
  if (!isObject(parsed)) throw new Error("The credential file is not a JSON object");
  return parsed;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
