# Guide: the personal assistant in Telegram

## Settings

```sh
pi-workflows settings --url http://127.0.0.1:8793
pi-workflows settings set assistant.model opencode-go/deepseek-v4.1-flash --url http://127.0.0.1:8793
pi-workflows settings set assistant.thinking high --url http://127.0.0.1:8793
pi-workflows settings set assistant.idle-hours 48 --url http://127.0.0.1:8793
```

All commands need `PI_WORKFLOWS_TOKEN`. In Docker: `docker exec <personal container> node src/cli.ts settings --url http://127.0.0.1:8793`.
The full list of settings is in `apps/personal/settings.ts`.

## Telegram

1. Create a bot with @BotFather. If you talk to it in a group, turn privacy mode off (`/setprivacy`) before adding it to the group.
2. Find your user ID and chat ID: send a message in your group (or DM the bot), then open
   `https://api.telegram.org/bot<token>/getUpdates` and read `from.id` and `chat.id`. For a private DM, `chat.id` equals `from.id`.
3. Set the environment variables (in `apps/personal/.env` locally, or in Dokploy); without `TELEGRAM_BOT_TOKEN` the bot stays off, and with it all
   four are required:

   | Variable | Value |
   |---|---|
   | `PUBLIC_URL` | external HTTPS base URL (e.g. `https://personal.yourdomain.com`); prints the UI login link with this URL and calls Telegram `setWebhook` automatically on startup |
   | `TELEGRAM_BOT_TOKEN` | from @BotFather |
   | `TELEGRAM_WEBHOOK_SECRET` | a long random text of letters, digits, `_` and `-` |
   | `TELEGRAM_ALLOW` | the user IDs that may use the bot, separated by commas |
   | `TELEGRAM_HOME` | the chat ID the bot listens in (a personal group ID, or your user ID for DMs) |

4. Point your HTTPS domain in Dokploy to the `personal` service on port 8793 (either `/` for all future webhooks + UI, or `/hooks` for webhooks only).
5. Deploy. On startup, the server prints `UI login: https://<your domain>/ui/login?code=...` and registers `https://<your domain>/hooks/telegram` with Telegram automatically (you can verify with `getWebhookInfo`).
6. For mini apps, once: in @BotFather send `/mybots`, pick the bot, then Bot Settings, Configure Mini App, Enable Mini App, and send
   `https://<your domain>/hooks/telegram/app`.

Mention the bot (`@<bot>`) to begin a new conversation; reply to one of its messages to continue it. A conversation is one run (`assistant-chat`),
ending after `assistant.idle-hours` (24) without a message; a later reply continues it in a new run that remembers the session.

## Dokploy

Create a Docker Compose service with Compose Path `./apps/personal/docker-compose.yml` and set **Watch Paths** (Auto Deploy, On Push) to:

```text
src/**
ui/**
apps/personal/**
package.json
pnpm-lock.yaml
tsconfig.json
.dockerignore
```

## Google Calendar

`apps/personal` bundles `@cocal/google-calendar-mcp` as a host MCP server (deferred under `codemode`). Setup is one-time:

1. In [Google Cloud Console](https://console.cloud.google.com), create or select a project and enable **Google Calendar API**.
2. Configure **OAuth consent screen** (External, add your email as a test user, scopes `.../auth/calendar` and `.../auth/calendar.events`).
   - To avoid weekly token expiry, click **Publish App** (Production) on the Audience / OAuth consent screen. You don't need Google verification for personal use — click **Advanced → Continue** once when signing in.
3. Under **Credentials → Create Credentials → OAuth client ID**, pick **Desktop app**, and download the JSON file as `google-calendar-oauth.keys.json`.
4. Sign in once from your local machine (with a browser) to generate the token file:

   ```sh
   GOOGLE_OAUTH_CREDENTIALS=./google-calendar-oauth.keys.json \
   GOOGLE_CALENDAR_MCP_TOKEN_PATH=./google-calendar-tokens.json \
   node node_modules/@cocal/google-calendar-mcp/build/index.js auth
   ```

5. Copy both files into your Dokploy `personal` container's `/app/data/` volume (must be writable for token refresh):

   ```sh
   docker cp ./google-calendar-oauth.keys.json <personal-container>:/app/data/google-calendar-oauth.keys.json
   docker cp ./google-calendar-tokens.json <personal-container>:/app/data/google-calendar-tokens.json
   ```

   (Locally, place both files in `data/google-calendar-oauth.keys.json` and `data/google-calendar-tokens.json`, or set `GOOGLE_OAUTH_CREDENTIALS` and `GOOGLE_CALENDAR_MCP_TOKEN_PATH`.)

## SSH

The assistant can run commands on allowlisted servers through host-only `ssh_list_servers` and `ssh_exec` tools. The private key never enters the
agent's `/workspace` container.

1. Copy your private key (`id_air`) into the `personal` container's persistent `/app/data/ssh/` folder:

   ```sh
   docker exec <personal-container> mkdir -p /app/data/ssh
   docker cp ~/.ssh/id_air <personal-container>:/app/data/ssh/id_air
   docker exec <personal-container> sh -c "chmod 700 /app/data/ssh && chmod 600 /app/data/ssh/id_air"
   ```

2. Set the allowlisted servers live (no redeploy needed; people-only setting so the agent cannot add hosts itself):

   ```sh
   docker exec <personal-container> node src/cli.ts settings set ssh.servers \
     '[{"name":"hetzner","host":"1.2.3.4","user":"root","port":22,"description":"Main server"}]' \
     --url http://127.0.0.1:8793
   ```


