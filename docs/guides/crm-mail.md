# Guide: the CRM's mailbox

| Folder | What is in it |
|---|---|
| Inbox | Answers that need you: interest, questions, a wrong business, or no lead found. Unread until you dealt with them |
| Archive | Refusals and thanks: the CRM has dealt with them |
| Auto-replies | Confirmations, refusals by software, absence notices, bounces and verification codes |
| Promotions | Newsletters and offers |
| Junk | NightMail's spam. An answer of a person found there is moved out |

An answer of a person pauses the lead's outreach; a refusal also marks it as do not contact. Each is reported in the Telegram group for mail. Set the
lead's outreach to `ACTIVE` in Twenty to go on.

## Setting it up

1. Telegram must work first: `docs/guides/crm-supervisor.md`. Make a second group, add the same bot, and note the group's ID.
   To get the ID, open the group on `https://web.telegram.org/a/`: it is the number after `#` in the address, with its minus sign. The bot only
   writes in this group; talk to it in the first one.
2. Create an API key that can read and change this one mailbox, and not send. NightMail's page offers only keys for the whole workspace; the API makes
   this one. `$ADMIN_KEY` is a key with full access, which you can revoke afterwards; the answer shows the new key once, as `secret`:

   ```sh
   curl https://nightmail.dev/v1/api-keys -H "Authorization: Bearer $ADMIN_KEY" -H "Content-Type: application/json" \
     -d '{"name":"crm-mail","access":{"type":"inbox","inboxId":"mbx_…","mail":["read","modify"]}}'
   ```
3. Make `https://<your domain>/hooks/nightmail` reachable from the internet, like `/hooks/telegram`.
4. In NightMail create an inbound webhook with that URL, format `nightmail`, events `message.received` and `message.junk`, junk included, and only for
   this mailbox. Note its signing secret.
5. Set the variables. Without `NIGHTMAIL_API_KEY` the mailbox is not read; with it, the others are required.

   | Variable | Value |
   |---|---|
   | `NIGHTMAIL_API_KEY` | the key of step 2 |
   | `NIGHTMAIL_INBOX` | the mailbox's ID, `mbx_…` |
   | `NIGHTMAIL_WEBHOOK_SECRET` | the secret of step 4, `whsec_…` |
   | `TYPESAFE_API_KEY` | from TypeSafe; without credit every mail is treated as one of a person |
   | `TELEGRAM_MAIL_HOME` | the ID of the second group |

6. Deploy. Only mail that arrives from then on is read.

To stop it: `pi-workflows schedules pause crm-mail`. New mail then waits in the queue. A message is handled once: moving it back to the Inbox does not
start it again.
