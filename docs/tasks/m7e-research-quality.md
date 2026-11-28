# M7e: research quality fixes from the 26 Nov batch audit

The owner asked for it on 2026-11-27. Audit: `data/eval-2026-11-27/REPORT.md` (20 leads, 95 sessions) with the per-lead
reports in `data/eval-2026-11-27/reports/`. The owner's decisions are below. A reference implementation of the same
decisions exists in the old engine (`/Users/ammi1378/Documents/Personal/temporal-test`, uncommitted diff, read-only:
`git -C /Users/ammi1378/Documents/Personal/temporal-test diff` and its `docs/plan-2026-11-27-research-quality*.md`).
Use it as a guide for wording and logic, never copy blindly: this engine has no gateway, no Temporal, and its rules
live in code.

Read `AGENTS.md`, this file, `apps/crm/**/*.ts`, `apps/crm/prompts/*.md`, `apps/crm/image/*`. No tests, no real model
call, no new dependency, no commit. Nothing of `apps/crm` is run or imported (it would reach the CRM). Never read `.env`
or `data/crm.sqlite*`. Never run docker. Run `pnpm check` (and the examples, as AGENTS.md says) before you report.

## Owner decisions (already made, do not reopen)

1. Out-of-scope leads: no new research type. PROFILE writes a short "Fit hints" section (Google primary category, signs
   it is not a rug or carpet business); BUSINESS_FIT reads it. BUSINESS_FIT lists the lookalikes (tile, stone,
   hardware, furniture without rugs, garment dry cleaners, building/janitorial cleaners, restoration, hardwood-only,
   kitchen and bath) as `NOT_OUR_BUSINESS`, segment `F`.
2. Exits are confirmed on creation (all codes `needsReview:false`). Prompts must stop calling them "proposals". The
   engine enforces: an exit this run recorded (and did not retract) makes the stored BUSINESS_FIT verdict `BLOCKER`,
   and `NOT_OUR_BUSINESS` sets segment `F`; it appends one "Engine note: …" line to the report.
3. Phone checks: no new tool. A playwright-cli phone config (390×844, deviceScaleFactor 3, isMobile, hasTouch, iPhone
   Safari user agent, locale en-US) in the image; DESIGN_REVIEW opens the phone check with it. A desktop window resized
   to 390 px is not phone evidence. `HORIZONTAL_SCROLL` moves from TECHNICAL to DESIGN_REVIEW. A page without a
   viewport tag: TECHNICAL records `NO_VIEWPORT_TAG`; DESIGN_REVIEW records `TEXT_TOO_SMALL` with the effective size
   (computed px × 390 ÷ innerWidth), never `PHONE_LAYOUT_BROKEN`/`BANNER_CUT_OFF` for it. Definitions with "not this"
   lines for `PHONE_LAYOUT_BROKEN`, `BANNER_CUT_OFF`, `TEXT_TOO_SMALL`, `NO_CLEAR_CTA`, `DATED_DESIGN`.
4. No VERIFY step.
5. Stuck work: a bash call with no timeout gets 120 s; any bash timeout above 600 s is cut to 600 s. An idle watchdog
   only if this engine has nothing that already ends a silent agent turn: check first and report what exists.
6. CHANNEL_HUNT runs only when no usable written way exists: an email, a contact form or a social account. The check
   happens **after** its `waitsFor` (today `rules.ts` checks it first). Rename `NO_EMAIL_CHANNEL` → `NO_WRITTEN_CHANNEL`.
7. Contacts: only this location's. Brand/HQ/other-branch contacts only when the local page publishes them for this
   location (note "brand-level"), otherwise in the report. HR/careers/press inboxes are not channels. Personal
   addresses are fine when the business publishes them. A `mailto:`-only address is a channel and also
   `EMAIL_ONLY_IN_CODE`. Rotating call-tracking numbers: record the Google listing's number.
8. People: at most 2 per company (the owner and one manager), `jobTitle` required, the role must be published next to
   the name. No `PRESS` name source. Never complete or rebuild a name: a heading "Mahmoud" followed by "Mahmoud is
   Jahann's son" is not "Mahmoud Mahmoud". No people for a lead that is closed.
9. Listing hours: the Places API is not provided yet; say so in the prompt and give the fallbacks (Google Maps with
   `hl=en&gl=us`, two tries to expand the week, then Bing Maps or the business's social page). `HOURS_MISMATCH` needs
   two differing days or the full weekly table, and not an implausible listing value (e.g. "2:30 am").
10. `finish.summary` limit 500 characters, stated in the schema description and the prompt. `measured` is a lead,
    not proof: the agent verifies the platform/version itself (jQuery `?ver=3.7.1` is not WordPress 3.7.1).
11. Outreach is out of scope.

## Part 1: code (Builder C)

- **C1 `twenty_add_signal` (`twenty/tools.ts`).** For an existing code on the company:
  - `REJECTED` and not retracted by this run → `{created:false, appended:false, rejected:true, id, reason}`.
  - retracted earlier by this run → restore it: default status, the new evidence + "\n\n(Earlier version retracted in
    this run.)", `{created:false, restored:true, id, status}`.
  - otherwise append `"\n\n— also (<TYPE>): <evidence>"` within a 2 000-character evidence limit →
    `{created:false, appended:true, id, reason}`, with `trimmed:true` and the kept length when cut, and a note when an
    `evidenceFile` was passed (it is not added); evidence already full → `{created:false, appended:false, full:true}`.
  - The tool is `replay: "safe"`: a replay must not append twice. Skip the append when the existing evidence already
    contains that exact addition.
- **C2 `twenty_retract_signal` (new tool, every research agent).** `{id, reason}`. Only a signal this run created
  (prove it from data that survives a restart, e.g. the signal's link to this run's research row or a run-scoped
  record — say in the report what you used), on this company. Sets `REJECTED`, appends "Retracted by the research
  agent: <reason>". UUID check on `id`; clean errors.
- **C3 exit enforcement (`twenty/write.ts` writeResearch).** Decision 2. Exits = this run's signals, not `REJECTED`,
  code in the stop-all list; all of them, not the first. If the DONE row already exists (replay), update its verdict
  and add the note once.
- **C4 people (`twenty/tools.ts`).** `jobTitle` required (min 1); at most 2 people per company, refused with a clear
  message after the identical-person check.
- **C5 rules (`rules.ts`).** Decision 6 (order + rename + the written-way check: email, FORM, or a social channel
  type — use the channel types in `twenty/types.ts`), decision 3 (`HORIZONTAL_SCROLL` → DESIGN_REVIEW).
- **C6 `finish` (`schemas.ts`).** `summary` max 500 with the description "One line for a list view, at most 500
  characters." If `value` arrives as a JSON string it must be refused every time with "value must be a JSON object,
  not a string" (the audit saw it accepted sometimes and evidence files lost); find where finish input is parsed and
  report whether this needs an engine change.
- **C7 `Lead.research`.** The PROFILE row's `resultMd` (trimmed to 6 000 characters) is in the lead the agents read,
  so BUSINESS_FIT can read the Fit hints. Other rows unchanged.
- **C8 bash timeout.** Decision 5. Find the cleanest place (an option of the docker environment or the bash tool's
  `prepare`/input path in `src/host`); keep the change minimal and generic, and say where it lives.
- **C9 phone config.** `apps/crm/image/playwright-cli.mobile.config.json` (the desktop config's launch options + the
  phone `contextOptions`), copied in the Dockerfile next to the desktop one, at a path the `playwright-cli` wrapper and
  `--config=<path>` can use. Give the exact `open` command for the prompt in your report.
- **C10 `insecureSubresources` (`twenty/measure.ts`).** Count only resources a page loads (img/script/link
  stylesheet/iframe/source/video/audio src or href), not `<a href>`; keep the field name.
- Report: `docs/reviews/m7e-coder.md` (at most 80 lines): each item done / not done, where, risks. Last line exactly
  `M7E CODE COMPLETE`.

## Part 2: prompts (Builder P, `apps/crm/prompts/*.md` only)

Everything from the owner decisions that is a prompt matter, in the right file, plus these audit fixes:

- `common.md`:
  - **Observe only, named**: never add to cart, open checkout, book, request a quote, sign up or submit anything; reading
    a product page and its visible price or button is enough proof of a checkout.
  - One fact, one signal; read `lead.signals` first; the tool reply fields (`appended`, `trimmed`, `full`, `rejected`,
    `restored`) and what to do for each; retract your own wrong signal with `twenty_retract_signal`, never leave a
    "please discard" note.
  - If no code fits a clear defect, write it under "Other observations" in `resultMd`; never drop it. Never stretch a
    code: if part of its definition is not in your evidence, record nothing.
  - Quote only text a visitor sees: from `document.body.innerText` or HTML with comments, scripts, styles, hidden and
    closed blocks removed. Quote only what a tool result shows; re-check "all/every/none" claims against the list you
    produced.
  - Time limits: `timeout 120` in every playwright-cli example; bash calls default to 120 s, up to 600 s; bound loops
    (at most 50 URLs, or `xargs -P 8`).
  - Search: Google/Bing/DuckDuckGo via curl return a challenge or a Finnish page from this box; use playwright-cli on
    Google Maps/Search with `hl=en&gl=us`.
  - `finish`: `value` is an object; `summary` at most 500 characters; what `verdict` means (OK nothing, MINOR small
    issues, BAD a visitor-visible defect worth fixing, BLOCKER the lead cannot be researched or written to).
  - Blocked sites, proxies and archives must be named in the evidence (from the reference plan).
- `profile.md`: Fit hints; contacts (decision 7); people (decision 8); a closed business ("Permanently closed" on the
  listing, "sold", "closed"): record no channels and no people and say so first in the report.
- `business-fit.md`: decisions 1 and 2 (rewrite the "proposals" paragraphs); read Fit hints; the five stock codes are
  alternatives, pick the closest; `CATALOG_NO_CHECKOUT` is wrong with a price request or inquiry form;
  `VENDOR_BUILT_SITE` needs proof the vendor runs the site, a footer credit is not enough.
- `technical.md`: viewport tag only (no phone-width test); `HORIZONTAL_SCROLL` removed; `measured` can be wrong
  (bot pages, versions); page-level defects only from pages a visitor reaches; `MIXED_CONTENT` only from a loaded
  resource.
- `content.md`: visible evidence only; listing hours (decision 9); `OLD_DATED_CONTENT` needs a visible date;
  `NO_ABOUT_PAGE` only when nothing on the site says who the business is; `PLACEHOLDER_TEXT` only visible text;
  `STALE_IMAGES` "n of m" with dates; `NO_BEFORE_AFTER` only for cleaners/repairers.
- `design-review.md`: decision 3 in full: phone session with the config (exact command from Builder C's report, or
  write `<phone config path>` and Builder C fills it), measurements, desktop session, definitions, no-viewport rule
  with the effective-size formula and the `scrollWidth > innerWidth` exception; `PLACEHOLDER_TEXT` vs `BAD_COPY`.
- `channel-hunt.md`: decision 6 wording; start from PROFILE's people and handles; `CHANNEL_FOUND` only for an email,
  form or social account, never a postal address.
- Report: `docs/reviews/m7e-prompts.md` (at most 60 lines). Last line exactly `M7E PROMPTS COMPLETE`.

## Not in this task (owner to decide)

A `PERMANENTLY_CLOSED` code and planner stop; who owns `opportunity`; a segment for a specialist with checkout; a
canonical metro list.

## Part 3: owner decisions of 2026-11-27, second round (after Parts 1 and 2)

- **D1 `PERMANENTLY_CLOSED`** (Builder C in `rules.ts`, Builder P in prompts): a new PROFILE signal, "The listing or
  the business itself says it is permanently closed or sold." Stop-all like the other exits (add it to the stop-all
  list), `needsReview:false`. PROFILE records it when the Google listing says "Permanently closed" or the business's
  own site/social says it closed or sold, with the quote and date; it then records no channels and no people. The
  stop-all makes every other type `SKIPPED`. BUSINESS_FIT never uses `NOT_OUR_BUSINESS` to mean closed. Also add the
  code to the CRM repo's rule list only if this repo reads it (it does not: P3), and say in your report that the CRM's
  `ResearchSignal.code` select needs the new option (the owner adds it in the CRM repo).
- **D2 canonical metro** (Builder P in `business-fit.md`, Builder C in `twenty_set_company`): metro is the US Census
  metro (CBSA) short name, `<principal city>, <ST>`, e.g. `Los Angeles, CA`, `Washington, DC`, `Dallas, TX`, never the
  long CBSA title ("Los Angeles–Long Beach–Anaheim"). The tool rejects a metro that does not match
  `^[A-Z][A-Za-z .'-]+, [A-Z]{2}$`.
- **D3 `opportunity` per type** (Builder P, `common.md`, one table): `NO_WEBSITE` PROFILE, no site or a dead site ·
  `CATALOG` BUSINESS_FIT, rugs not shown or sold online (`NO_STOCK_ONLINE`, `GALLERY_ONLY`, `NO_ITEM_PAGES`,
  `CATALOG_NO_CHECKOUT`) · `SECURITY` TECHNICAL, SSL, mixed content, outdated platform · `REDESIGN` DESIGN_REVIEW or
  CONTENT, dated design, broken phone layout, no clear call to action · `MAINTENANCE` CONTENT or TECHNICAL,
  placeholders, broken links, stale content, wrong hours · `NONE` nothing this type found. Rule: "pick the value your
  own signals support; with no signal, `NONE`." The value stays per research row; no code change.
- **D4 segment `C`** "specialist, online store with checkout" (value 2). Builder C: add `C` wherever segments are
  listed or validated in `apps/crm` (types, `twenty_set_company`). Builder P: `business-fit.md` segment table gets the
  row, between `B` and `D`; a specialist whose rugs can be bought online with a checkout is `C`, not `D`.
