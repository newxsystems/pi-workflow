# M7k: contact forms are sent in our name, recover before they fail, and a failed agent no longer strands a Touch

Owner decisions, 2026-12-09, before the first real contact form is sent.

## Why

- The form prompt put the lead's own business name in the form's name field, so a form to "Royal Rugs" would have
  come from "Royal Rugs". `SENDER_NAME` existed but the form task never had it.
- The prompt told the agent to "fill any required fields the form demands" with nothing to fill them with, so a
  required phone number invited a made-up one.
- `not_submitted` was the only way out and the prompt gave no recoveries: the agent could stop at the first bot check
  or missing form. Owner: reject only when nothing can be done to recover and finish the job.
- An agent step that failed (give_up, the turn limit, the 30-minute timeout) failed the run with nothing written back.
  The schedule never starts a key twice, so the Touch stayed QUEUED for good, and an open form Touch holds back every
  email to that lead (`dueMessages`). A failed read or write of Twenty did the same.

## What changes

- `apps/crm/config.ts`: `FORM_SUBJECT` ("Your website", the fixed line for a required subject field) and
  `FORM_MESSAGE_FILE` (`/workspace/message.txt`).
- `apps/crm/outreach/form-data.ts`: the task carries `fullName`, `firstName`, `lastName` from `SENDER_NAME` (first word,
  then the rest), `subject` and `messageFile`. A Touch with an empty body is skipped instead of sent.
- `apps/crm/outreach/form.ts`:
  - `put-message` writes the approved body to `FORM_MESSAGE_FILE` before the agent starts; the agent fills the message
    field from that file and reads it back, so quotes and line breaks reach the form unchanged;
  - a failed agent step is recorded as `unknown`, so the Touch becomes BLOCKED ("verify") for a person, since the agent
    may have pressed send before it stopped; the run still fails so the failure shows in the run list;
  - `read-form` and `write-form` retry Twenty 5 times, 5 seconds apart.
- `apps/crm/prompts/outreach-form.md`, rewritten:
  - our name in name fields, never the business's; `subject` in a subject field;
  - a required choice gets the neutral option ("General inquiry", "Other"); a required consent to the privacy policy
    is ticked, a marketing opt-in never is; a required field we have no value for (phone, address, ZIP, a last name
    when `SENDER_NAME` has none, a file) is never made up and ends the job;
  - the recoveries before giving up: waiting out a bot check, reload, reopen, the menu and footer and `/contact`
    pages, forms in frames and behind buttons, re-filling a field, a disabled send button, the phone layout;
  - after send, never send twice and never reload the sent page; no confirmation and no error is `unknown`;
  - the only ends as `not_submitted`: a captcha to answer, a login or account, a required field we cannot fill or a
    message field too short, no form on the site, a site or form that still fails after every recovery;
  - `give_up` is not used; `reason` (now up to 600 characters) says what stopped the agent and what it tried.
- `apps/crm/schemas.ts`: `reason` up to 600 characters, with its description.

### Honeypots (owner, same day)

Forms hide trap fields that only programs fill; the agent must fill only fields a person can see. Playwright's
snapshot drops `display:none` fields but keeps transparent, off-page, one-pixel and clipped ones, and `fill` types
into them, so the decision is made by code, not by the model:

- `apps/crm/outreach/form-fields.js` (browser JavaScript, run with `playwright-cli eval`): lists every field of the
  page. A field counts as visible only if it is not hidden by markup (`hidden`, `inert`, `aria-hidden`), is shown
  (display, visibility, opacity, on it and its ancestors), is at least 4×4 px, is not placed off the page, is not
  clipped (`clip`, `clip-path`) or cut off by a container that hides its overflow, and is what a click at its centre
  reaches (not covered). A field whose name, class or label says it is a trap ("honeypot", "leave this blank",
  "should be left unchanged", …) is never visible. Each visible field gets a mark (`data-crm-field=fN`) and the
  selector to fill it by; a styled checkbox is reached through its visible label; a hidden native dropdown only
  through a visible dropdown that asks the same question. Every field's value at its first scan is kept, so a later
  scan says whether a hidden field `changed`.
- `config.ts` reads the script at start (`FORM_FIELDS_SCRIPT`); `form.ts` writes it to `/workspace/form-fields.js`
  with the message (`put-files`, which replaces `put-message`). No image rebuild is needed.
- The prompt: fill only through the scan's selectors, never through snapshot refs (a trap often has the same label
  as the real field); scan again before send, and reload and refill if a hidden field changed; a form in a frame is
  filled at the frame's own address; a required field the scan still calls hidden ends the job as `not_submitted`,
  naming the field and why.
- Tried once by hand (2026-12-09), not kept as a test (owner decision): the form schedule and agent against a local
  Twenty and a throwaway contact page with 8 hidden trap fields (display none, off the page, opacity 0, clipped,
  cut off, added late by script, named as a trap, covered). The scan caught all 8 and they reached the page empty;
  name, email, subject, dropdown, consent and the message arrived as meant, and the Touch was written SENT.

### Filled fields in the answer (owner, 2026-12-09)

- The agent's answer gains `fields`: an object of strings, field label to value, for every field it filled, ticked
  or chose, so it is known exactly what the business received.
- The values come from the page, not from the agent's memory: the scan gives each visible field its `value` (the
  text, the chosen option, or `ticked` / `not ticked`), and the agent copies them from the last scan before sending.
  Two fields with one label are told apart by their name in brackets; hidden fields and empty ones are not listed.
- The run result keeps `fields` for every outcome. It is not written to Twenty: the Touch has no field for it.

## Not changed

- Statuses: `not_submitted` is still FAILED (the "Contact form: failed" view), `unknown` still BLOCKED, `submitted`
  still SENT. FAILED ends the form phase and the lead moves on to email, as before.
- Captchas are never solved.
- The screenshot is still taken and copied to `data/forms/<touchId>/`, and is not uploaded to Twenty (owner: not
  needed).
- One form at a time; the agent's 60 turns and 30 minutes.
- A skipped run (not approved any more, lead not writable, channel not usable, empty message) still leaves its Touch
  QUEUED with its key used, as before.

## Owner steps

- `SENDER_NAME` holds only a first name by default ("Amir"): set the full name where the forms should show one, or a
  form that requires a last name ends as `not_submitted`. Every written message (form and email) is also signed with
  `SENDER_NAME` (`recipes.ts`, `assemble`), so a full name changes that sign-off too.
- Restart the server. The first real form needs an approved form Touch.
