// MCP servers for the personal app. Adding or updating a server requires `node src/cli.ts mcp pull apps/personal/app.ts`.
import { join } from "node:path";
import { mcpStdio, type McpOptions } from "../../src/index.ts";
import { DATA_DIR } from "./config.ts";

const CALENDAR_MCP_BIN = join(
  import.meta.dirname, "..", "..", "node_modules", "@cocal", "google-calendar-mcp", "build", "index.js",
);

const variable = (name: string): string => (process.env[name] ?? "").trim();

/** Locked MCP tool definitions and server processes for the personal assistant. */
export const MCP: McpOptions = {
  lock: join(import.meta.dirname, "mcp.lock.json"),
  servers: {
    google_calendar: mcpStdio({
      environment: "host",
      command: [process.execPath, CALENDAR_MCP_BIN],
      env: {
        GOOGLE_OAUTH_CREDENTIALS: () =>
          variable("GOOGLE_OAUTH_CREDENTIALS") || join(DATA_DIR, "google-calendar-oauth.keys.json"),
        GOOGLE_CALENDAR_MCP_TOKEN_PATH: () =>
          variable("GOOGLE_CALENDAR_MCP_TOKEN_PATH") || join(DATA_DIR, "google-calendar-tokens.json"),
      },
    }),
  },
};
