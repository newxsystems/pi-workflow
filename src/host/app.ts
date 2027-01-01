// An app definition: the plain data one project file exports, and that `serve` opens.
import type { Models } from "@earendil-works/pi-ai";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { AgentDefinition } from "../engine/agents.ts";
import type { Workflow } from "../engine/context.ts";
import type { EnvironmentDefinition } from "../engine/environments.ts";
import { isSetting, type ModelOption, type Setting } from "../engine/settings.ts";
import type { McpOptions } from "./mcp/runtime.ts";
import type { CodemodeOptions } from "./codemode.ts";
import type { ScheduleDefinition } from "../triggers/schedule.ts";
import type { WebhookDefinition } from "../triggers/webhook.ts";
import type { WebUi } from "./http.ts";
import { isAppRoute, type AppRoute } from "./routes.ts";

/** Where the HTTP server listens; the token is read here or by `serve` from PI_WORKFLOWS_TOKEN. */
export type AppHttp = {
  readonly port: number;
  readonly hostname?: string;
  readonly token?: string;
  /** External base URL, such as `https://app.example.com`; read here or by `serve` from PUBLIC_URL. */
  readonly publicUrl?: string;
};

/** What a project writes in its app file. */
export type AppDefinition = {
  readonly database: string;
  readonly workflows: readonly Workflow[];
  readonly agents?: readonly AgentDefinition[];
  readonly environments?: Readonly<Record<string, EnvironmentDefinition>>;
  readonly mcp?: McpOptions;
  readonly codemode?: CodemodeOptions;
  readonly webhooks?: readonly WebhookDefinition[];
  /** Custom app routes and internal dashboards mounted under `/app/...`. */
  readonly routes?: readonly AppRoute[];
  readonly schedules?: readonly ScheduleDefinition[];
  /** What people can change while the host runs; every setting used anywhere in the app. */
  readonly settings?: readonly Setting[];
  readonly models: Models;
  readonly defaultModel: ModelOption;
  readonly limits: { readonly agents: number | Setting<number> };
  readonly http: AppHttp;
  /** The web UI from `ui/index.ts`; absent means no UI and no login link. */
  readonly ui?: WebUi;
};

/** What `defineApp` returns: every optional list present, and nothing else. */
export type App = {
  readonly database: string;
  readonly workflows: readonly Workflow[];
  readonly agents: readonly AgentDefinition[];
  readonly environments: Readonly<Record<string, EnvironmentDefinition>>;
  readonly mcp?: McpOptions;
  readonly codemode?: CodemodeOptions;
  readonly webhooks: readonly WebhookDefinition[];
  readonly routes: readonly AppRoute[];
  readonly schedules: readonly ScheduleDefinition[];
  readonly settings: readonly Setting[];
  readonly models: Models;
  readonly defaultModel: ModelOption;
  readonly limits: { readonly agents: number | Setting<number> };
  readonly http: AppHttp;
  readonly ui?: WebUi;
};

/** Normalizes an app definition; `serve` opens exactly the returned value. */
export function defineApp(definition: AppDefinition): App {
  const app: App = {
    database: definition.database,
    workflows: [...definition.workflows],
    agents: [...(definition.agents ?? [])],
    environments: { ...(definition.environments ?? {}) },
    ...(definition.mcp === undefined
      ? {}
      : { mcp: { lock: definition.mcp.lock, ...(definition.mcp.authFile === undefined ? {} : { authFile: definition.mcp.authFile }), servers: { ...definition.mcp.servers } } }),
    ...(definition.codemode === undefined ? {} : { codemode: { ...definition.codemode } }),
    webhooks: [...(definition.webhooks ?? [])],
    routes: [...(definition.routes ?? [])],
    schedules: [...(definition.schedules ?? [])],
    settings: [...(definition.settings ?? [])],
    models: definition.models,
    defaultModel: definition.defaultModel,
    limits: { agents: definition.limits.agents },
    http: {
      port: definition.http.port,
      ...(definition.http.hostname === undefined ? {} : { hostname: definition.http.hostname }),
      ...(definition.http.token === undefined ? {} : { token: definition.http.token }),
      ...(definition.http.publicUrl === undefined ? {} : { publicUrl: definition.http.publicUrl }),
    },
    ...(definition.ui === undefined ? {} : { ui: definition.ui }),
  };
  if (!isApp(app)) {
    throw new Error("defineApp() needs a database, workflows, models, defaultModel, limits and http");
  }
  return app;
}

/** Whether a module's export has the shape `defineApp` returns; `serve` accepts nothing else. */
export function isApp(value: unknown): value is App {
  if (typeof value !== "object" || value === null) return false;
  const app = value as Record<string, unknown>; // checked field by field below
  if (typeof app.database !== "string" || app.database === "") return false;
  if (!Array.isArray(app.workflows) || !Array.isArray(app.agents)) return false;
  if (typeof app.environments !== "object" || app.environments === null || Array.isArray(app.environments)) return false;
  if (app.mcp !== undefined && !isMcpOptions(app.mcp)) return false;
  if (app.codemode !== undefined && !isCodemodeOptions(app.codemode)) return false;
  if (!Array.isArray(app.webhooks) || !Array.isArray(app.routes) || !Array.isArray(app.schedules)) return false;
  if (!app.routes.every(isAppRoute)) return false;
  if (!Array.isArray(app.settings) || !app.settings.every(isSetting)) return false;
  if (typeof app.models !== "object" || app.models === null) return false;
  if (!isSetting(app.defaultModel) && !isModelRef(app.defaultModel)) return false;
  if (typeof app.limits !== "object" || app.limits === null) return false;
  const limits = app.limits as Record<string, unknown>; // checked just below
  if (!isSetting(limits.agents) && typeof limits.agents !== "number") return false;
  if (typeof app.http !== "object" || app.http === null) return false;
  const http = app.http as Record<string, unknown>; // checked just below
  if (typeof http.port !== "number") return false;
  if (http.hostname !== undefined && typeof http.hostname !== "string") return false;
  if (http.token !== undefined && typeof http.token !== "string") return false;
  if (http.publicUrl !== undefined && typeof http.publicUrl !== "string") return false;
  if (app.ui !== undefined && !isWebUi(app.ui)) return false;
  return true;
}

function isMcpOptions(value: unknown): value is McpOptions {
  if (typeof value !== "object" || value === null) return false;
  const mcp = value as Record<string, unknown>; // checked field by field below
  if (typeof mcp["lock"] !== "string" || mcp["lock"] === "") return false;
  if (mcp["authFile"] !== undefined && typeof mcp["authFile"] !== "string") return false;
  return typeof mcp["servers"] === "object" && mcp["servers"] !== null && !Array.isArray(mcp["servers"]);
}

function isCodemodeOptions(value: unknown): value is CodemodeOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const codemode = value as Record<string, unknown>; // checked field by field below
  const memory = codemode["memoryLimitBytes"];
  if (memory !== undefined && typeof memory !== "number") return false;
  const budget = codemode["inlineBudget"];
  return budget === undefined || typeof budget === "number";
}

function isWebUi(value: unknown): value is WebUi {
  if (typeof value !== "object" || value === null) return false;
  const ui = value as Record<string, unknown>; // checked field by field below
  return typeof ui.page === "string" && typeof ui.assets === "object" && ui.assets !== null;
}

function isModelRef(value: unknown): value is ModelRef {
  if (typeof value !== "object" || value === null) return false;
  const model = value as Record<string, unknown>; // checked just below
  return typeof model.provider === "string" && typeof model.modelId === "string";
}
