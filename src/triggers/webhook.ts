// Webhook definitions: a path, a verifier that reads the raw request, and a handler that names an action.
import { createHmac } from "node:crypto";
import type { JsonValue } from "@earendil-works/chord/json";
import type { MiniApps } from "../engine/mini-app.ts";
import type { Workflow } from "../engine/context.ts";
import type { Reply, ReplyResult } from "../engine/replies.ts";
import { constantTimeEqual, constantTimeTextEqual } from "./compare.ts";

/** The raw request a verifier sees; the body is never re-serialized, so a signature over it stays valid. */
export type WebhookRequest = {
  readonly method: string;
  readonly path: string;
  /** Header names are lower case. */
  readonly headers: Readonly<Record<string, string>>;
  /** The raw body text exactly as received. */
  readonly body: string;
};

/** The request a handler sees: the verified request plus its parsed JSON body. */
export type WebhookCall = WebhookRequest & { readonly json: JsonValue };

/** Reports a broken verifier once; it is forwarded to the host's `onReport`. */
export type WebhookReporter = (error: unknown) => void;

/** Whether a request is genuine. It runs before the body is parsed. */
export type WebhookVerify = (request: WebhookRequest, report: WebhookReporter) => boolean | Promise<boolean>;

/** What a handler decides: start a run, deliver an event or a person's reply, answer itself, or ignore the request. */
export type WebhookAction =
  | {
      readonly kind: "start";
      readonly workflow: Workflow;
      readonly key: string;
      readonly input: JsonValue;
      readonly tags?: Record<string, string>;
      /** Called after the run was stored and the request answered, to tell the person's app. */
      readonly done?: () => Promise<void>;
    }
  | {
      readonly kind: "deliver";
      readonly workflow: Workflow;
      readonly key: string;
      readonly step: string;
      readonly value: JsonValue;
      readonly by?: string;
    }
  | ({
      readonly kind: "reply";
      /** Called after the reply was taken and answered, to tell the person's app. */
      readonly done?: (result: ReplyResult) => Promise<void>;
    } & Reply)
  /** Answers the request with this, for a path that serves a page. */
  | {
      readonly kind: "answer";
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
    }
  | { readonly kind: "ignore" };

export type WebhookHandler = (request: WebhookCall, miniApps: MiniApps) => WebhookAction | Promise<WebhookAction>;

/** Registers a webhook's public URL with its upstream service once the HTTP server is listening. */
export type WebhookRegister = (url: string, signal: AbortSignal) => Promise<void>;

/** One webhook: its path, how requests are verified, and what they do. */
export type WebhookDefinition = {
  readonly path: string;
  /** The path also serves a page: a GET without a body reaches the handler, with `null` as its JSON. */
  readonly page?: true;
  readonly verify: WebhookVerify;
  readonly handle: WebhookHandler;
  /** Called by `serve` when a public URL is configured, so the webhook registers itself on deploy. */
  readonly register?: WebhookRegister;
};

/** Defines a webhook, refusing an unusable path or a missing verifier or handler. */
export function defineWebhook(definition: WebhookDefinition): WebhookDefinition {
  if (typeof definition.path !== "string" || !definition.path.startsWith("/") || definition.path === "/") {
    throw new Error(`A webhook path must start with "/" and name something below the root, not ${String(definition.path)}`);
  }
  if (typeof definition.verify !== "function") {
    throw new Error(`Webhook "${definition.path}" needs a verify function`);
  }
  if (typeof definition.handle !== "function") {
    throw new Error(`Webhook "${definition.path}" needs a handle function`);
  }
  if (definition.register !== undefined && typeof definition.register !== "function") {
    throw new Error(`Webhook "${definition.path}" needs register to be a function`);
  }
  return definition;
}

export type HmacSha256Options = {
  /** Header that carries the signature; matched lower case. */
  header: string;
  /** Read at every request, so a missing secret refuses every request instead of accepting one. */
  secret: () => string | undefined;
  encoding: "hex" | "base64";
  /** A fixed prefix before the signature, such as "sha256=". */
  prefix?: string;
};

/** Verifies an HMAC-SHA256 over the raw body, compared in constant time against the header value. */
export function hmacSha256(options: HmacSha256Options): WebhookVerify {
  const header = options.header.toLowerCase();
  const prefix = options.prefix ?? "";
  let reported = false;
  return (request, report) => {
    const secret = options.secret();
    if (secret === undefined || secret === "") {
      if (!reported) {
        reported = true;
        report(new Error(`The secret of webhook header "${header}" is not set; every request is refused`));
      }
      return false;
    }
    const given = request.headers[header];
    if (given === undefined || !given.startsWith(prefix)) return false;
    const provided = decodeSignature(given.slice(prefix.length), options.encoding);
    const expected = createHmac("sha256", secret).update(Buffer.from(request.body, "utf8")).digest();
    return constantTimeEqual(provided, expected);
  };
}

export type BearerTokenOptions = {
  /** Read at every request, so a missing secret refuses every request instead of accepting one. */
  secret: () => string | undefined;
};

/** Verifies an `Authorization: Bearer <token>` header, compared in constant time against the secret. */
export function bearerToken(options: BearerTokenOptions): WebhookVerify {
  let reported = false;
  return (request, report) => {
    const secret = options.secret();
    if (secret === undefined || secret === "") {
      if (!reported) {
        reported = true;
        report(new Error("The webhook bearer secret is not set; every request is refused"));
      }
      return false;
    }
    const given = request.headers["authorization"];
    if (given === undefined) return false;
    const match = /^Bearer[ ]+(.+)$/i.exec(given);
    if (match === null) return false;
    return constantTimeTextEqual(match[1] ?? "", secret);
  };
}

/** A signature whose encoding is not decodable is compared as empty, so the comparison still runs in constant time. */
function decodeSignature(text: string, encoding: "hex" | "base64"): Buffer {
  if (encoding === "hex") {
    if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) return Buffer.alloc(0);
    return Buffer.from(text, "hex");
  }
  return Buffer.from(text, "base64");
}
