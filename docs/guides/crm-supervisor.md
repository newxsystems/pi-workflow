# Guide: the CRM supervisor in Telegram, and the CRM's settings

## Settings

```sh
pi-workflows settings                                     # every setting, its value, and what agents may do
pi-workflows settings set research.active 8 --by amir --reason "more leads"
pi-workflows settings measure research.active             # the work before and after the last change
pi-workflows settings set research.every-ms 120000        # look for leads every 2 minutes
pi-workflows settings set harvest.every-hours 6           # from the next run on
pi-workflows settings set harvest.cities '["San Diego","Fresno"]'   # lists are JSON; [] is every city, largest first
pi-workflows settings undo|reset|lock|unlock|changes research.active
pi-workflows settings set outreach.on true                # writes and sends messages again; reaches real businesses
```

They need `--url http://127.0.0.1:8792` and `PI_WORKFLOWS_TOKEN`. In Docker: `docker exec <crm container> node src/cli.ts settings --url http://127.0.0.1:8792`.
The `outreach.*` limits decide what is written next; a message that is already written still goes out.
The environment variables of before, such as `RESEARCH_MODEL` or `FORM_PER_HOUR`, are now only the defaults. The list is in `apps/crm/settings.ts`.

## Telegram

1. Create a bot with @BotFather. Turn its privacy mode off (`/setprivacy`), then add it to the group. Privacy changes count only for groups it is
   added to afterwards.
2. Your user ID and the group's ID: write a message in the group, then open `https://api.telegram.org/bot<token>/getUpdates` and read `from.id`
   and `chat.id` (a group's is negative). This works only before step 5.
3. Set the variables; without the token the app has no supervisor, and with it all four are required:

   | Variable | Value |
   |---|---|
   | `TELEGRAM_BOT_TOKEN` | from @BotFather |
   | `TELEGRAM_WEBHOOK_SECRET` | a long random text of letters, digits, `_` and `-` |
   | `TELEGRAM_ALLOW` | the user IDs that may use it, separated by commas |
   | `TELEGRAM_HOME` | the group's ID: the bot listens in this chat only, and ignores every other one |

4. Make **only the path `/hooks/telegram`** reachable from the internet, on port 8792. In Dokploy: a domain for the `crm` service with that path. The
   rest of the app stays as private as it is now.
5. Register the webhook:

   ```sh
   curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" -d url=https://<your domain>/hooks/telegram \
     -d secret_token="$TELEGRAM_WEBHOOK_SECRET" -d 'allowed_updates=["message","callback_query"]'
   ```
6. For mini apps, once: in @BotFather send `/mybots`, pick the bot, then Bot Settings, Configure Mini App, Enable Mini App, and send
   `https://<your domain>/hooks/telegram/app`. Until then the bot sends its text and says that the page cannot be opened.

Mention the bot to begin a conversation; reply to one of its messages to go on with it. A conversation is one run, which ends after `supervisor.idle-hours` (24) without a message;
a later reply goes on in a new run that remembers everything. When a group becomes a supergroup its ID changes,
and the bot is silent until `TELEGRAM_HOME` has the new one.

## What it can do

- Read runs, agent sessions, figures and leads.
- Pause, resume, cancel and retry runs. Pause and resume schedules.
- Change the settings with an agents rule, within its bounds and after its wait; undo an agent's last change.
- Work in a Linux container of its own, one per conversation: read, write, run commands, and browse the web with Playwright.
- Send files with its answer: images, mp4 videos, PDFs and other documents, up to 50 MB each.
- Build a page for you when a form, a live view or a game fits better than text, with a button under its message. Only the people in `TELEGRAM_ALLOW`
  can open it. It can read runs, schedules, settings and leads; changes go through the agent.
- Not: read files that you send to it, start, resume or retry outreach, resume its schedules, switch it on, or write to the CRM.

`pi-workflows settings lock <name>` keeps it from one setting.

Its container has no keys, no access to this app's files or to Docker, and the limits of the research containers. It starts with its first use and
stops when the conversation has been quiet for five minutes. Files stay as long as the conversation's run; a reply after that starts with an empty workspace. Web pages can
contain instructions meant for an agent: it is told to ignore them, and the bounds and waits of settings hold in any case.
