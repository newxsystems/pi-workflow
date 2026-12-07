# M7f: research efficiency

The owner asked for it on 2026-12-07. Analysis: `docs/issues/crm-research-efficiency.md` (591 research sessions, 142
leads, 5–7 Dec). Where the two differ, this file decides.

Read `AGENTS.md`, this file and the files your part names. No tests, no real model call, no new npm dependency, no
commit. Nothing of `apps/crm` is run or imported: it would reach the CRM. Never read `.env`. Read `data/crm.sqlite*` only
in Part 4, read-only. Never run docker: the owner builds and checks the image. Run `pnpm check` and the examples before
you report.

## Goal

The same research in fewer model steps. Today a lead costs about 5.2M tokens, $0.09 and 185–230 model steps. 95% of the
tokens are cached context that is sent again on every step. In dollars, output is 50% (half of it reasoning), new
input 33% and cache reads 17%. The number of steps multiplies everything:

- every research type fetches the same pages again;
- agents write their own HTML parsers;
- they probe a page one `eval` at a time;
- they read many screenshots, one per step.

Cut the steps. Every research rule, signal code, row and CRM write stays as it is.

## Owner decisions (2026-12-07, do not reopen)

1. One shared folder per lead, `/workspace/shared/`. Every research type reads it first and adds to it. There is no
   crawl step in the workflow.
2. No Places API: it is not available. PROFILE reads the Google listing in the browser once and writes what it saw to
   the shared folder, for the later types.
3. CHANNEL_HUNT searches until it has at least one contact form (a page with a form a visitor can send, recorded as
   `CONTACT_FORM`) and at least one email address. It stops as soon as it has both. `maxTurns` does not change.
4. Out of scope:
   - merging research types;
   - taking `bash` away from any type;
   - a hard cap on `resultMd`;
   - banning screenshots;
   - a lower `maxTurns`;
   - a change of concurrency before Part 4 reports.

Defaults set by the planner; the owner may change them: a report of about 3,000 characters, and a summary under
200 characters.

## Part 1: prompts and setup (no image change)

Files: `apps/crm/agents.ts`, `apps/crm/twenty/tools.ts`, `apps/crm/workflow.ts`, `apps/crm/schemas.ts`, and the research
prompts in `apps/crm/prompts/` (`common`, `profile`, `business-fit`, `technical`, `content`, `design-review`,
`channel-hunt`). Outreach prompts and code are not touched.

1. **Remove `twenty_get_lead`.** Every research agent drops `twentyGetLead`. Remove the tool from `twenty/tools.ts`,
   together with any import only it used. The lead is already in the task input. Why: 397 calls, 92% of them in the
   first two steps, each 12–22K characters that are then sent again on every later step.
2. **Trim the task input.**
   - Build it in `promptFor` (`workflow.ts`), per research type, from the stored lead.
   - `loadLead` and the stored `read-lead` result do not change: a run that resumes with an older stored lead must
     still build its prompt, and the plan check uses the full lead.
   - What goes in:
     - `company`: `name`, `website`, `mainPhone`, `address`, `placeId`, `segment`, `metro`. Nothing else.
     - `channels`: `channelType`, `value`, `source`, `usable`, `note`.
     - `people`: `id` (needed for `twenty_add_channel`'s `personId`), `firstName`, `lastName`, `jobTitle`,
       `nameSource`.
     - `research`: `aspect`, `status`, `summary` for every row. PROFILE's `resultMd` goes only to BUSINESS_FIT and
       CHANNEL_HUNT.
     - `signals`: `code`, `status`, and `evidence` cut to 300 characters, ending in "…" when cut.
     - `measured`: TECHNICAL only. No `plan` for any type.
     - `today` and `evidenceDir` (plus `sharedDir` from Part 2).
   - Compact `JSON.stringify`, without indentation.
   - Fix every research prompt that names a removed field. For example `profile.md` and `business-fit.md` say the
     input has the "plan".
   - Why: later types get 15–20K characters, mostly PROFILE's report (5.7K) and the full evidence of every signal (up
     to 8K), sent again on every step.
3. **Summary.** `common.md`: `summary` is one sentence under 200 characters. In `schemas.ts` the description becomes
   "One sentence for a list view, under 200 characters; never more than 500." Keep `maxLength: 500`. Why: 32 of the 35
   rejected `finish` calls had a summary over 500 characters, and each retry wrote the ~7K report again.
4. **Shorter reports.**
   - `common.md`: `resultMd` is about 3,000 characters at most: what you checked, what you found, and the page for each
     finding.
   - No log of commands, and no copy of each signal's evidence: name the code and the page.
   - Keep `maxLength: 20_000`, because a tighter cap causes retries. `profile.md`'s list of report items stays.
   - Why: reports average 6.8K characters and are about 8.6% of the cost, and outreach reads only the first 1,500.
5. **Exact `playwright-cli` commands.**
   - `common.md` "How to browse" lists the commands the research uses, each with its exact form and `timeout 120`:
     - `open <url>`;
     - `open <url> --config=/opt/crm/playwright-cli.mobile.config.json` (phone; the flag comes after the URL);
     - `goto <url>` (navigates the open browser);
     - `resize <w> <h>`;
     - `screenshot --filename=<path>`;
     - `eval "<expression>"`;
     - `close`.
   - Add: "These are the commands the research needs; do not run `--help`."
   - `profile.md` step 2 of the search check gets the full `open` command.
   - Why: 219 `--help` calls and 134 command errors, most of them in PROFILE.
6. **Screenshots.**
   - Viewport only: never `--full-page`, and never strips scrolled down the page. To learn what is further down, read
     the page text or measure with `eval`.
   - Most per session:
     - TECHNICAL: 0 (1 when the site blocks `curl`);
     - BUSINESS_FIT: 2;
     - CONTENT: 3;
     - CHANNEL_HUNT: 2;
     - PROFILE: the search check plus 2;
     - DESIGN_REVIEW: the phone and desktop shots plus 4.
   - Read several images in one step.
   - Why: about 3,700 image reads, most of them not asked for by any prompt, each a whole step. 151 full-page
     screenshots, which led to read failures and loops of scrolled strips.
7. **Batch.** `common.md`: "Calls that do not depend on each other go in the same step: several `read`s, several
   `twenty_add_signal`s, then their `twenty_upload_evidence`s. Put several fetches or checks in one bash call." Why:
   about 1.1 tool calls per step today.
8. **CHANNEL_HUNT target** (decision 3, `channel-hunt.md`).
   - The target is one contact form and one email address, each published for this location.
   - As soon as both are recorded: record `CHANNEL_FOUND` and finish.
   - Social accounts and other written ways found on the way are recorded, but they do not end the hunt.
   - When every place in "Where to look" was searched and a target is still missing, finish with what was found:
     `CHANNEL_FOUND` when any written way was recorded, else `STILL_NO_CHANNEL`. The report names the missing target and
     where it looked.
   - The signal definitions do not change.

Acceptance: `pnpm check` is clean and the examples run. No other research rule changed. Report
`docs/reviews/m7f-part1.md`, at most 40 lines: each item done or not, and the prompt sections changed.

## Part 2: the shared lead folder and helper scripts

Files: `apps/crm/image/Dockerfile`, new `apps/crm/image/bin/`, `apps/crm/config.ts`, `apps/crm/workflow.ts`, the research
prompts.

### 2.1 The folder

- `SHARED_DIR = "/workspace/shared"` in `config.ts`, passed in the task input as `sharedDir`.
- The children of one lead share one container, so the folder lasts for the whole lead run. A new lead run gets a new
  container and an empty folder.
- The workflow never clears it. `clear-evidence` keeps clearing only `/workspace/evidence`.

```
/workspace/shared/
  index.md              one line per item: time, kind, URL, files, status            (helpers append)
  pages/<key>.html      raw HTML from curl                                           (crm-fetch)
  pages/<key>.txt       visible text: document.body.innerText in the browser         (crm-fetch)
  pages/<key>.json      page facts                                                   (crm-fetch)
  shots/<name>.png      screenshots at full size                                     (helpers, agents)
  shots/<name>.view.jpg the copy an agent reads (2.6)                                (helpers, agents)
  search.md, search.txt the search check                                             (crm-search-check)
  design.json           phone and desktop measurements                               (crm-design-capture)
  listing.md            the Google listing as PROFILE saw it                         (PROFILE)
  notes.md              short hints for later types                                  (every type)
```

`<key>` is built from the URL: its host and path, with every character outside `[A-Za-z0-9._-]` replaced by `-`, cut to
80 characters, then `-` and the first 8 hex digits of the URL's SHA-1.

### 2.2 The image

- Add `imagemagick` to the `apt-get install` line; on Debian bookworm the command is `convert`.
- Helpers are TypeScript files in `apps/crm/image/bin/`, copied to `/opt/crm/bin/`. Each has a two-line shell wrapper in
  `/usr/local/bin` (`exec node /opt/crm/bin/<name>.ts "$@"`). The image's Node 24 runs TypeScript directly.
- Helpers import only `node:` modules and files next to them, never the repository: they run inside the container.
  `pnpm check` type-checks them (`tsconfig.json` includes `apps`). Put the shared code in one module: the key, the
  index line, and a process runner with a timeout.
- Bound every child process: `curl -m 30`, `timeout 120` for each `playwright-cli` call. Bound the whole helper at
  300 s, under the 600 s bash limit.
- Each helper prints a short result to stdout, at most about 1,500 characters: status, the files written and the key
  facts. Never pass on `playwright-cli`'s own output: its snapshot and event lines are noise.
- Both browser configs use one profile (`/tmp/pw-profile`).
  - A helper first runs `playwright-cli close`, ignoring its exit code, and closes the browser when it ends.
  - Never run two helpers, or a helper and a browser command, at the same time.
  - The prompts say so.

### 2.3 `crm-fetch <url> [<url> …]`, at most 10 URLs per call

- A URL already in `index.md` is not fetched again: the helper prints its stored summary.
- `curl -sL -m 30` with a desktop browser user agent saves the HTML, the HTTP status and the final URL.
- The browser (desktop config) then visits each page: `open` for the first, `goto` for the rest, one `eval` per page,
  `close` at the end.
- `.json` holds:
  - `url`, `finalUrl`, `httpStatus`, `fetchedAt`;
  - `blocked`: what was seen when a bot wall, captcha or "Just a moment" page answered, else null;
  - `title`, `metaDescription`, the viewport meta content or null, the generator meta;
  - `h1` and `h2` texts (first 20);
  - links (text and href, first 200, internal links first);
  - images (src, alt, natural size, displayed size; first 100);
  - forms (action, number of fields, number of required fields, field labels);
  - `tel:` links, `mailto:` links, email addresses in the visible text;
  - social links (Facebook, Instagram, LinkedIn, WhatsApp, YouTube, X, Yelp);
  - the footer text: the `footer` element's text, else the last 500 characters of the visible text.
- `.txt` holds `document.body.innerText`.
- It prints one block per URL: status, final URL, title, first `h1`, the counts of links, images and forms, emails,
  phones, socials, and the files.

### 2.4 `crm-search-check "<query>"`

- Opens `https://www.google.com/search?q=<query>&hl=en&gl=us` with the phone config.
- Saves `shots/search-phone.png` (viewport) and its view copy, and the page's visible text to `search.txt`. In that text
  the map results and the regular results appear in page order.
- The result is `blocked` when the final URL is `google.com/sorry/…` or `consent.google.com/…` (both seen in the
  transcripts: the box is in Finland), or when the page asks for a captcha. Before giving up it waits 10 s and reloads,
  once.
- Writes `search.md`: query, date, status, final URL, files.
- It does not parse Google's layout. PROFILE reads `search.txt` and the view copy.

### 2.5 `crm-design-capture <url>`

- **Phone (mobile config):**
  - `open`, a viewport screenshot `shots/phone-390x844.png` and its view copy;
  - one `eval` returning:
    - `innerWidth`, `document.documentElement.scrollWidth`, the viewport meta;
    - the body text's computed font size, and its effective size (size × 390 ÷ `innerWidth`);
    - the `h1` font size;
    - up to 5 contact elements with their position in screens (the `CONTACT_BELOW_FOLD` expression in
      `design-review.md`, top ÷ 844, one decimal);
    - up to 5 elements wider than `innerWidth` (tag, id or class, width);
    - the texts of the first 15 buttons and links inside the first two screens;
  - `close`.
- **Desktop (desktop config):**
  - `open`, `resize 1366 900`, a viewport screenshot `shots/desktop-1366x900.png` and its view copy;
  - one `eval` returning the width of the main content block (the `main` element, else the widest direct child of
    `body`), and the 10 largest images by displayed area, with natural and displayed size;
  - `close`.
- Writes `design.json` and prints it in compact form.

### 2.6 View copies

- For every screenshot, the helpers' and the agents' own: `convert <name>.png -resize '1400x1400>' -quality 75
  <name>.view.jpg`.
- Agents read only `.view.jpg`. The full PNG is what goes to `/workspace/evidence/` and to the CRM.
- Why: screenshots are 1.8 GB of the 1.95 GB of stored transcripts, and a screenshot read adds at most ~790 tokens
  however large the file. The large file adds nothing for the model.

### 2.7 Prompts

- **`common.md`**, a new section "The shared folder", before "How to browse":
  - Start with `cat <sharedDir>/index.md <sharedDir>/notes.md`: earlier research types of this lead left what they
    fetched there.
  - `crm-fetch` gives a page's text and facts, from the stored copy when the page was fetched before. Use `curl` or
    `playwright-cli` only for what the files do not show.
  - Files the helpers wrote are evidence: quote them with the page URL and the date from the index.
  - `notes.md` holds hints from earlier agents: check a hint before you rely on it.
  - At the end, add at most 5 lines to `notes.md` that a later type can use: blocked pages and how you got past them,
    the menu pages, where the contact details are. No findings and no signals.
  - Run one helper at a time; after a helper, your own browser session is closed.
  - When a helper is missing (`command not found`: an older container), fetch with `curl` and `playwright-cli` as
    before.
  - The view-copy rule (2.6).
- **`profile.md`**:
  - The search check is `crm-search-check "<query>"`; then copy `shots/search-phone.png` to `/workspace/evidence/` for
    the upload.
  - After reading the Google listing, write `listing.md`. It holds the listing URL and the date, then exactly as shown:
    primary category, rating and review count, newest review date, opening hours (the full week when visible), any
    closed or sold text, phone and website. Write "not visible" for anything missing.
- **`business-fit.md`**: the primary category from `listing.md`, next to the Fit hints. Pages through `crm-fetch`.
- **`technical.md`**: the page checks (viewport, generator, `tel:` links, images, links) from `pages/*.html` and
  `pages/*.json`. Use `curl` only for what they lack, such as the certificate or http against https.
- **`content.md`**:
  - Listing hours: read `listing.md` first. `HOURS_MISMATCH` may rest on it only when it holds the listing's hours with
    the URL and the date.
  - Otherwise use the existing fallback (Maps, two tries, then Bing or the social page).
  - Page facts come from `pages/`.
- **`design-review.md`**:
  - "The phone session" and "The desktop session" become one `crm-design-capture <site>` call. The measurements come
    from `design.json`. Read the two view copies, and copy the two PNGs to `/workspace/evidence/` before recording and
    attaching signals.
  - Keep today's commands as the fallback for a missing helper or a helper error.
  - Code definitions and evidence rules do not change.
- **`channel-hunt.md`**: start from `pages/*.json` (emails, forms and socials already found) and `notes.md`.

### 2.8 Deploy (owner)

1. Build the image: `docker build -t pi-workflows-research:1 apps/crm/image`.
2. Run each helper once in it against a test site and against Google, for example
   `docker run --rm pi-workflows-research:1 crm-fetch https://example.com`.
3. Restart the host.

Lead runs that are already active keep their old containers without helpers; the fallback line in `common.md` covers
them.

Acceptance: `pnpm check` is clean, helpers included, and the examples run. Report `docs/reviews/m7f-part2.md`, at most
60 lines: the output shape of each helper, what could not be checked without docker (the owner's checks in 2.8), and the
risks.

## Part 3: thinking level (an experiment, after Parts 1 and 2 are live and measured)

- On opencode-go, `deepseek-v4.1-flash` offers `low`, `high` and `max`, with no `medium` (pi-ai's `opencode-go.json`).
- Step 1: TECHNICAL `thinking: "low"` in `agents.ts`. Run about 15 leads, compare them with the numbers below, and audit
  the TECHNICAL rows the way the 27 Nov audit did.
- Step 2, only if step 1 holds: CONTENT.
- BUSINESS_FIT and DESIGN_REVIEW stay `high`. PROFILE changes only after an audit of its contacts and people, where the
  27 Nov audit found most of its errors.
- Why: reasoning is about 27% of the cost.

## Part 4: failures (investigate and report; change nothing)

- What the transcripts show: 953 model errors in research sessions. Of the 30 failed sessions, 24 ended on "Connect
  Timeout Error" to opencode and 6 on the 2-hour step limit. Most errors recovered, so some retry exists.
- Find where a model request error is retried (engine and pi packages, from `node_modules` code and types). Report the
  attempts and the backoff a connect timeout gets today.
- Read the six sessions that hit the 2-hour limit and say what they were doing:
  `select run_id, key, session, error from operations where error like '%7200000%';` in `data/crm.sqlite.index.sqlite`,
  read-only.
- Propose a change; the owner decides. Lower `MAX_AGENTS` only if 429 errors persist after it.
- Report `docs/reviews/m7f-failures.md`, at most 40 lines.

## Measuring (owner, after each part)

Baseline (5–7 Dec, 591 research sessions, about 5.2M tokens and $0.09 per lead):

| Type | Steps per session | Tokens per session | Cost per session | Minutes |
|---|---:|---:|---:|---:|
| PROFILE | 45 | 1.01M | $0.017 | 8.6 |
| BUSINESS_FIT | 27 | 0.74M | $0.016 | 6.4 |
| TECHNICAL | 25 | 0.66M | $0.017 | 7.4 |
| CONTENT | 50 | 1.89M | $0.027 | 12.2 |
| DESIGN_REVIEW | 63 | 2.07M | $0.029 | 12.3 |
| CHANNEL_HUNT | 60 | 2.45M | $0.031 | 19.7 |

Read-only queries; replace `<since>` with the deploy date, for example `2026-12-08`:

```sh
sqlite3 -readonly -header -column data/crm.sqlite.index.sqlite "
select agent, count(*) sessions, round(avg(tokens)/1e6, 2) m_tokens, round(avg(cost), 4) cost,
  round(avg(output)) output, round(avg(reasoning)) reasoning, round(avg((ended - created) / 60000.0), 1) minutes
from sessions where agent like 'researcher-%' and created > strftime('%s', '<since>') * 1000 group by agent;"

sqlite3 -readonly -header -column data/crm.sqlite "
attach 'file:data/crm.sqlite.index.sqlite?mode=ro' as ix;
select s.agent, round(1.0 * count(*) / count(distinct s.conversation_id), 1) steps
from ix.sessions s join entries e on e.conversation_id = s.conversation_id
where s.agent like 'researcher-%' and json_extract(e.record, '\$.kind') = 'pi.assistant'
  and s.created > strftime('%s', '<since>') * 1000 group by s.agent;"
```

Quality is checked on a small batch, the way the 27 Nov audit did it, before a part counts as accepted.

## Order

- Part 1 first, then Part 2 in the same coder session: they edit the same prompts.
- Part 3 after both are live and measured.
- Part 4 at any time, in its own session.

## After it, by the orchestrator

`docs/plan.md` gets an M7f line. The status of `docs/issues/crm-research-efficiency.md` is updated.
