# M7o: the CRM reads its mailbox

Asked for by the owner on 2027-01-01, decided on 2027-01-02. The mailbox that contact forms name as our address (`contact@newxsystems.com`, on
NightMail) is read by the CRM: mail of software is put away, an answer of a person stops outreach to the lead and is reported in Telegram. It goes
live without a trial period (owner). No tests, no commit, no new package.

## How a message gets in

- NightMail calls `/hooks/nightmail` when a message arrives (owner: no polling of NightMail). The call is checked by its signature and its time, and
  the message's ID is put in a queue, `mail.sqlite` in the data folder. A repeated call adds nothing.
- The schedule `crm-mail` looks into that queue every 15 seconds and starts one run of `crm-mail`, oldest message first. The next one starts when the
  run has ended (owner: one message at a time). A failed run does not hold up the others.

## What happens to a message

1. Read it, drop quoted text, links and styles, keep 4,000 characters.
2. Ask Jev (`typesafe`, pinned to `jev-1.14.0`) two questions: the kind of mail, and whether somebody reacted to what we wrote. NightMail's own rules
   and AI are not used (owner).
3. Software (kind is automatic with confidence of at least 0.6, and "reacted" below 0.5): mark read and move. Promotions go to `Promotions`; the rest
   goes to `Auto-replies`, mails with verification codes too. In Junk it stays where it is. No agent, no notice.
4. Anything else, also when Jev does not answer: find the lead, set its `outreach` from `ACTIVE` to `PAUSED`, and let the agent `mail-reader` say
   what the answer is. When the code found no lead, the agent searches the CRM, and the lead it names is paused.

| Answer | CRM | Mail |
|---|---|---|
| interested, question, wrong business, other | paused | unread in the Inbox |
| no, stop | paused, `doNotContact` | Archive |
| thanks | paused | Archive |
| automatic after all | the pause is taken back | Auto-replies |

Every answer in this table is reported in a Telegram group of its own, without a suggested reply (owner). Without a lead, or when Twenty did not take a
change, the notice says so and the mail stays in the Inbox. Nothing is deleted, nothing is sent to the business, and no Touch with direction `INBOUND` is
written (owner).

## Finding the lead

Only leads we have written to count, and only a single match: the sender's address among the contact channels, or the sender's domain as the lead's
website. Names are not trusted (owner). The agent has `find_leads`, `read_lead` and `find_sent_message`, which searches our messages for a phrase the
mail quotes; the code checks that we wrote to the lead it names.

## Verification codes

Nobody types them in (owner). The form agent's prompt says that a page that waits for a code or link sent by email is `not_submitted`, so the form
workflow marks the form as `FAILED`. The mail side changes no form.

## Safety

Mail is text by strangers. The agent only reads; the code does all writing. The most a message can cause is a wrong notice, and a lead that is paused
or marked as do not contact.

## The bot listens in its home only

Added by the owner on 2027-01-02. `telegram({ onlyHome: true })` ignores messages, presses on buttons and replies of pages from every chat but `home`, also
those of people in `allow`. The CRM sets it, so the group for mail is for reading.

## Settings

On when `NIGHTMAIL_API_KEY` is set; then `NIGHTMAIL_INBOX`, `NIGHTMAIL_WEBHOOK_SECRET`, `TYPESAFE_API_KEY`, the Telegram variables and
`TELEGRAM_MAIL_HOME` are needed. Missing folders are created and subscribed, or mail programs do not show them.

Measured on 95 real and 50 made-up messages, three times: 37 of 37 answers of people reached the agent, and 4 or 5 of 108 automatic ones did too.
The live test of 2027-01-02 had filed a person's bare thank-you as a confirmation; the wording of both kinds was changed for it and measured again.
