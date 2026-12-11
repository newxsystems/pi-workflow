// A small Twenty client: one serialized, rate-limited queue for every GraphQL and upload request of the process.
import type { JsonValue } from "@earendil-works/chord/json";
import { asArray, asObject, type JsonObject } from "./json.ts";

const RETRY_DELAYS = [2_000, 5_000, 15_000];
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const TIMEOUT_MS = 30_000;

/** A bulk write may repeat only on a 429 refusal; any other failure may already have committed. */
type RequestOptions = { readonly retry429Only?: boolean };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class TwentyClient {
  readonly appUrl: string;
  readonly #apiUrl: string;
  readonly #key: string;
  readonly #spacing: number;
  #tail: Promise<unknown> = Promise.resolve();
  #nextAt = 0;

  constructor() {
    const apiUrl = (process.env["TWENTY_API_URL"] ?? "").trim().replace(/\/+$/, "");
    const key = (process.env["TWENTY_API_KEY"] ?? "").trim();
    if (!apiUrl) throw new Error("TWENTY_API_URL is required");
    if (!key) throw new Error("TWENTY_API_KEY is required");
    this.#apiUrl = apiUrl;
    this.#key = key;
    this.appUrl = (process.env["TWENTY_APP_URL"] ?? apiUrl).trim().replace(/\/+$/, "");
    // Twenty's own API limit is 600 a minute; the client never asks for more than that.
    const requested = Number(process.env["TWENTY_RATE_PER_MINUTE"] ?? 80);
    const rate = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 600) : 80;
    this.#spacing = Math.ceil(60_000 / rate);
  }

  gql(query: string, variables: JsonObject = {}): Promise<JsonObject> {
    return this.#request("/graphql", query, variables);
  }

  metadata(query: string, variables: JsonObject = {}): Promise<JsonObject> {
    return this.#request("/metadata", query, variables);
  }

  async listAll(plural: string, typeName: string, fields: string, filter?: JsonObject, max = 5_000): Promise<JsonObject[]> {
    const out: JsonObject[] = [];
    let after: string | null = null;
    for (;;) {
      const data = await this.gql(
        `query($filter: ${typeName}FilterInput, $after: String) {
          ${plural}(filter: $filter, first: 100, after: $after) {
            edges { node { ${fields} } } pageInfo { hasNextPage endCursor }
          } }`,
        { filter: filter ?? {}, after },
      );
      const page = asObject(data[plural]);
      if (page === undefined) throw new Error(`Twenty returned no ${plural} connection`);
      for (const edge of asArray(page["edges"]) ?? []) {
        const node = asObject(asObject(edge)?.["node"]);
        if (node !== undefined) out.push(node);
      }
      const pageInfo = asObject(page["pageInfo"]);
      if (pageInfo?.["hasNextPage"] !== true) return out;
      if (out.length >= max) throw new Error(`Twenty returned more than ${max} ${plural}; refusing to truncate`);
      const cursor = pageInfo["endCursor"];
      if (typeof cursor !== "string" || cursor === "") return out;
      after = cursor;
    }
  }

  async getOne(plural: string, typeName: string, fields: string, id: string): Promise<JsonObject | null> {
    const rows = await this.listAll(plural, typeName, fields, { id: { eq: id } }, 1);
    return rows[0] ?? null;
  }

  async create(single: string, data: JsonObject, fields = "id"): Promise<JsonObject> {
    const result = await this.gql(`mutation($data: ${single}CreateInput!) { create${single}(data: $data) { ${fields} } }`, { data });
    const created = asObject(result[`create${single}`]);
    if (created === undefined) throw new Error(`Twenty did not return the created ${single}`);
    return created;
  }

  /** Bulk create; Twenty takes at most 100 records per mutation, so the caller chunks. */
  async createMany(plural: string, typeName: string, data: readonly JsonObject[], fields = "id"): Promise<JsonObject[]> {
    const mutation = `create${plural.charAt(0).toUpperCase()}${plural.slice(1)}`;
    // A bulk create may have been committed before a network, timeout or 5xx failure: only a 429 wrote nothing.
    const result = await this.#request(
      "/graphql",
      `mutation($data: [${typeName}CreateInput!]!) { ${mutation}(data: $data) { ${fields} } }`,
      { data: [...data] },
      { retry429Only: true },
    );
    return (asArray(result[mutation]) ?? []).flatMap((row) => {
      const node = asObject(row);
      return node === undefined ? [] : [node];
    });
  }

  async update(single: string, id: string, data: JsonObject): Promise<JsonObject> {
    const result = await this.gql(`mutation($id: UUID!, $data: ${single}UpdateInput!) { update${single}(id: $id, data: $data) { id } }`, { id, data });
    const updated = asObject(result[`update${single}`]);
    if (updated === undefined) throw new Error(`Twenty did not return the updated ${single}`);
    return updated;
  }

  /** Uploads bytes through the same serialized, rate-spaced queue as every GraphQL request. */
  async put(url: string, body: Uint8Array, contentType: string): Promise<void> {
    const run = () => this.#upload(url, body, contentType);
    const result = this.#tail.then(run, run);
    this.#tail = result.then(() => undefined, () => undefined);
    await result;
  }

  async #upload(url: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.#reserveSlot();
    const headers: Record<string, string> = { "Content-Type": contentType };
    if (new URL(url).origin === new URL(this.#apiUrl).origin) headers["Authorization"] = `Bearer ${this.#key}`;
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        // Undici accepts a Uint8Array; the fetch typings only name their own body members.
        response = await fetch(url, { method: "PUT", headers, body: body as unknown as NonNullable<RequestInit["body"]>, signal: AbortSignal.timeout(60_000) });
      } catch (error) {
        if (attempt < RETRY_DELAYS.length) {
          await sleep(RETRY_DELAYS[attempt] ?? 0);
          continue;
        }
        throw new Error(`Evidence upload failed: ${message(error)}`);
      }
      if (RETRYABLE_STATUS.has(response.status) && attempt < RETRY_DELAYS.length) {
        await response.text().catch(() => "");
        await sleep(RETRY_DELAYS[attempt] ?? 0);
        continue;
      }
      if (!response.ok) throw new Error(`Evidence upload failed: HTTP ${response.status}`);
      return;
    }
  }

  #request(path: string, query: string, variables: JsonObject, options: RequestOptions = {}): Promise<JsonObject> {
    const run = () => this.#send(path, query, variables, options);
    const result = this.#tail.then(run, run);
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async #send(path: string, query: string, variables: JsonObject, options: RequestOptions): Promise<JsonObject> {
    await this.#reserveSlot();
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.#apiUrl}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${this.#key}` },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        if (options.retry429Only !== true && attempt < RETRY_DELAYS.length) {
          await sleep(RETRY_DELAYS[attempt] ?? 0);
          continue;
        }
        throw new Error(`Twenty request failed: ${message(error)}`);
      }
      if (RETRYABLE_STATUS.has(response.status)) {
        // A bulk create does not repeat after a 5xx: Twenty may have committed it; the next submit finds it by place ID.
        if (options.retry429Only === true && response.status !== 429) {
          await response.text().catch(() => "");
          throw new Error(`Twenty request failed: HTTP ${response.status}`);
        }
        if (attempt < RETRY_DELAYS.length) {
          await response.text().catch(() => "");
          await sleep(RETRY_DELAYS[attempt] ?? 0);
          continue;
        }
      }
      if (!response.ok) throw new Error(`Twenty request failed: HTTP ${response.status}`);
      const text = await response.text();
      // JSON.parse returns a value of unknown shape; the checks below narrow it.
      let parsed: JsonValue;
      try {
        parsed = JSON.parse(text) as JsonValue;
      } catch {
        throw new Error("Twenty returned invalid JSON");
      }
      const payload = asObject(parsed);
      const errors = asArray(payload?.["errors"]) ?? [];
      if (errors.length > 0) {
        const text = errors.map((error) => String(asObject(error)?.["message"] ?? "unknown")).join("; ");
        throw new Error(`Twenty GraphQL error: ${text}`);
      }
      return asObject(payload?.["data"]) ?? {};
    }
  }

  async #reserveSlot(): Promise<void> {
    const wait = this.#nextAt - Date.now();
    if (wait > 0) await sleep(wait);
    this.#nextAt = Date.now() + this.#spacing;
  }
}
