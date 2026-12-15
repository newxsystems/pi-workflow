// App-defined HTTP routes and mounted dashboards under `/app/...`: definitions, validation, and JSON responses.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Host } from "./host.ts";
import type { WebUi } from "./http.ts";

/** What an app route or dashboard API handler receives on each matched request. */
export type AppRouteContext = {
  readonly host: Host;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  /** The path after the route's mount prefix (or after `/api` for UI route APIs): `""` on exact match, else `/...`. */
  readonly subpath: string;
};

/** Optional extra Content-Security-Policy sources a mounted dashboard may need, such as map tile hosts. */
export type AppRouteCsp = {
  readonly imgSrc?: readonly string[];
  readonly connectSrc?: readonly string[];
  readonly styleSrc?: readonly string[];
};

export type AppRouteReferrerPolicy = "no-referrer" | "strict-origin-when-cross-origin" | "origin";

/** One link advertised to the built-in `/ui/` header bar for a labeled app route. */
export type AppRouteLink = {
  readonly label: string;
  readonly path: string;
};

/** A custom route mounted under `/app/...`: either a plain authenticated handler or a bundled UI with optional API. */
export type AppRoute =
  | {
      readonly kind: "handler";
      readonly path: string;
      readonly label?: string;
      readonly auth: "read" | "bearer";
      readonly handle: (ctx: AppRouteContext) => void | Promise<void>;
    }
  | {
      readonly kind: "ui";
      readonly path: string;
      readonly label?: string;
      readonly ui: WebUi;
      readonly csp?: AppRouteCsp;
      readonly referrerPolicy?: AppRouteReferrerPolicy;
      readonly api?: (ctx: AppRouteContext) => void | Promise<void>;
    };

export type RouteDefinition = {
  /** Mount path under `/app/`, such as `"/app/metrics"`. No trailing slash. */
  readonly path: string;
  /** Optional label shown in `/ui/`'s top bar linking to `${path}/`. */
  readonly label?: string;
  /** `"read"` (default) allows the UI cookie on GET/HEAD and Bearer on any method; `"bearer"` requires Bearer always. */
  readonly auth?: "read" | "bearer";
  readonly handle: (ctx: AppRouteContext) => void | Promise<void>;
};

export type UiRouteDefinition = {
  /** Mount path under `/app/`, such as `"/app/harvest"`. Served at `${path}/` and `${path}/*`. */
  readonly path: string;
  /** Optional label shown in `/ui/`'s top bar linking to `${path}/`. */
  readonly label?: string;
  /** Built page and hashed assets from `bundleUi()`. */
  readonly ui: WebUi;
  /** Optional extra CSP origins (e.g. map tiles in `imgSrc`) while keeping scripts own-origin only. */
  readonly csp?: AppRouteCsp;
  /** Referrer policy for the dashboard page and assets; defaults to `"no-referrer"`. */
  readonly referrerPolicy?: AppRouteReferrerPolicy;
  /** Optional authenticated API handler mounted under `${path}/api` and `${path}/api/...`. */
  readonly api?: (ctx: AppRouteContext) => void | Promise<void>;
};

const APP_ROUTE_PATH = /^\/app(?:\/[a-z0-9][a-z0-9-]*)+$/;
const SAFE_CSP_SOURCE = /^[^\s;,"'`\\<>]+$/;
const MAX_LABEL_LENGTH = 60;

/** Defines an authenticated app HTTP route mounted under `/app/...`. */
export function defineRoute(definition: RouteDefinition): AppRoute {
  checkPath(definition.path);
  const label = checkLabel(definition.label, definition.path);
  const auth = definition.auth ?? "read";
  if (auth !== "read" && auth !== "bearer") {
    throw new Error(`Route "${definition.path}" auth must be "read" or "bearer"`);
  }
  if (typeof definition.handle !== "function") {
    throw new Error(`Route "${definition.path}" needs a handle function`);
  }
  return {
    kind: "handler",
    path: definition.path,
    ...(label === undefined ? {} : { label }),
    auth,
    handle: definition.handle,
  };
}

/** Defines a mounted dashboard UI under `/app/...`, with optional authenticated API routes under `${path}/api/...`. */
export function defineUiRoute(definition: UiRouteDefinition): AppRoute {
  checkPath(definition.path);
  const label = checkLabel(definition.label, definition.path);
  if (
    typeof definition.ui !== "object" ||
    definition.ui === null ||
    typeof definition.ui.page !== "string" ||
    typeof definition.ui.assets?.get !== "function"
  ) {
    throw new Error(`UI route "${definition.path}" needs a UI built by bundleUi()`);
  }
  const csp = checkCsp(definition.csp, definition.path);
  const referrerPolicy = checkReferrerPolicy(definition.referrerPolicy, definition.path);
  if (definition.api !== undefined && typeof definition.api !== "function") {
    throw new Error(`UI route "${definition.path}" api must be a function when given`);
  }
  return {
    kind: "ui",
    path: definition.path,
    ...(label === undefined ? {} : { label }),
    ui: definition.ui,
    ...(csp === undefined ? {} : { csp }),
    ...(referrerPolicy === undefined ? {} : { referrerPolicy }),
    ...(definition.api === undefined ? {} : { api: definition.api }),
  };
}

/** Validates a list of app routes for path format, uniqueness and non-overlapping prefixes. */
export function checkAppRoutes(routes: readonly AppRoute[]): void {
  const seen: string[] = [];
  for (const route of routes) {
    checkPath(route.path);
    checkLabel(route.label, route.path);
    if (route.kind === "ui") {
      checkCsp(route.csp, route.path);
      checkReferrerPolicy(route.referrerPolicy, route.path);
    }
    for (const other of seen) {
      if (other === route.path) {
        throw new Error(`Two app routes use the path "${route.path}"`);
      }
      if (route.path.startsWith(`${other}/`) || other.startsWith(`${route.path}/`)) {
        throw new Error(`App route "${route.path}" overlaps with "${other}"`);
      }
    }
    seen.push(route.path);
  }
}

/** Finds the app route whose mounted prefix matches `pathname`, plus the remaining subpath. */
export function matchAppRoute(
  routes: readonly AppRoute[],
  pathname: string,
): { readonly route: AppRoute; readonly subpath: string } | undefined {
  for (const route of routes) {
    if (pathname === route.path) return { route, subpath: "" };
    if (pathname.startsWith(`${route.path}/`)) {
      return { route, subpath: pathname.slice(route.path.length) };
    }
  }
  return undefined;
}

/** Navigation links for every labeled app route, surfaced by `/info` for `/ui/`'s top bar. */
export function appRouteLinks(routes: readonly AppRoute[]): AppRouteLink[] {
  const links: AppRouteLink[] = [];
  for (const route of routes) {
    if (route.label === undefined) continue;
    links.push({ label: route.label, path: route.kind === "ui" ? `${route.path}/` : route.path });
  }
  return links;
}

/** Builds a Content-Security-Policy header for a mounted dashboard UI, keeping scripts own-origin only. */
export function uiRouteCspHeader(csp: AppRouteCsp | undefined): string {
  const styleSrc = joinSources(["'self'"], csp?.styleSrc);
  const imgSrc = joinSources(["'self'", "data:"], csp?.imgSrc);
  const connectSrc = joinSources(["'self'"], csp?.connectSrc);
  return (
    `default-src 'self'; script-src 'self'; style-src ${styleSrc}; style-src-attr 'unsafe-inline'; ` +
    `img-src ${imgSrc}; font-src 'self'; connect-src ${connectSrc}; base-uri 'none'; form-action 'none'; ` +
    `object-src 'none'; frame-ancestors 'none'`
  );
}

/** Writes a non-cached JSON response from an app route handler. */
export function jsonResponse(response: ServerResponse, status: number, payload: unknown): void {
  if (response.writableEnded || response.headersSent) return;
  const text = JSON.stringify(payload) ?? "";
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
}

/** Checks that an unknown value has the shape returned by `defineRoute` or `defineUiRoute`. */
export function isAppRoute(value: unknown): value is AppRoute {
  if (typeof value !== "object" || value === null) return false;
  const route = value as Record<string, unknown>; // checked field by field below
  if (typeof route["path"] !== "string" || !APP_ROUTE_PATH.test(route["path"])) return false;
  if (route["label"] !== undefined && typeof route["label"] !== "string") return false;
  if (route["kind"] === "handler") {
    return (
      (route["auth"] === "read" || route["auth"] === "bearer") &&
      typeof route["handle"] === "function"
    );
  }
  if (route["kind"] === "ui") {
    const ui = route["ui"];
    if (typeof ui !== "object" || ui === null) return false;
    const built = ui as Record<string, unknown>; // checked just below
    if (typeof built["page"] !== "string" || typeof built["assets"] !== "object" || built["assets"] === null) {
      return false;
    }
    return route["api"] === undefined || typeof route["api"] === "function";
  }
  return false;
}

function checkPath(path: string): void {
  if (!APP_ROUTE_PATH.test(path)) {
    throw new Error(`App route path "${path}" must start with "/app/" using lowercase letters, digits and hyphens`);
  }
}

function checkLabel(label: string | undefined, path: string): string | undefined {
  if (label === undefined) return undefined;
  const trimmed = label.trim();
  if (trimmed === "" || trimmed.length > MAX_LABEL_LENGTH) {
    throw new Error(`App route "${path}" label must be 1 to ${String(MAX_LABEL_LENGTH)} characters`);
  }
  return trimmed;
}

function checkCsp(csp: AppRouteCsp | undefined, path: string): AppRouteCsp | undefined {
  if (csp === undefined) return undefined;
  const imgSrc = checkSources(csp.imgSrc, "imgSrc", path);
  const connectSrc = checkSources(csp.connectSrc, "connectSrc", path);
  const styleSrc = checkSources(csp.styleSrc, "styleSrc", path);
  if (imgSrc === undefined && connectSrc === undefined && styleSrc === undefined) return undefined;
  return {
    ...(imgSrc === undefined ? {} : { imgSrc }),
    ...(connectSrc === undefined ? {} : { connectSrc }),
    ...(styleSrc === undefined ? {} : { styleSrc }),
  };
}

function checkSources(
  sources: readonly string[] | undefined,
  field: string,
  path: string,
): readonly string[] | undefined {
  if (sources === undefined || sources.length === 0) return undefined;
  for (const source of sources) {
    if (!SAFE_CSP_SOURCE.test(source)) {
      throw new Error(`App route "${path}" csp.${field} has invalid source "${source}"`);
    }
  }
  return [...sources];
}

function checkReferrerPolicy(
  policy: AppRouteReferrerPolicy | undefined,
  path: string,
): AppRouteReferrerPolicy | undefined {
  if (policy === undefined) return undefined;
  if (policy !== "no-referrer" && policy !== "strict-origin-when-cross-origin" && policy !== "origin") {
    throw new Error(`App route "${path}" has unsupported referrerPolicy "${String(policy)}"`);
  }
  return policy;
}

function joinSources(base: readonly string[], extra: readonly string[] | undefined): string {
  if (extra === undefined || extra.length === 0) return base.join(" ");
  return [...base, ...extra].join(" ");
}
