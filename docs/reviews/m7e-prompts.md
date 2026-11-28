# M7e prompts (Builder P): what changed and what it depends on

Scope: `apps/crm/prompts/*.md` only. Nothing ran against the CRM; no tests, no commit, no docker, no network.

## `common.md`

- Observe only, named: cart, checkout, booking, quote request, newsletter, any form. Reading a product page and its
  price or "Add to cart" button is the proof; clicking is not.
- Visible text only: `document.body.innerText`, or HTML with comments, scripts, styles, hidden and closed blocks
  removed; "all/every/none" re-checked against the list produced. Blocked sites, proxies and archives: 403/429/503 is
  not `SITE_DOWN`, an archived or proxied read is named in the evidence, no archive older than 2 weeks for design.
- One fact, one signal: `lead.signals` first, then `appended`, `trimmed`, `full`, `rejected`, `restored` with what to
  do for each, and `twenty_retract_signal` for a wrong signal of this run; a defect with no fitting code goes to
  "Other observations" in `resultMd`, never dropped; a partly met definition records nothing.
- Time limits: `timeout 120` on every `playwright-cli` line, bash default 120 s and ceiling 600 s, loops bounded at 50
  URLs or `xargs -P 8`. Search: curl to Google/Bing/DDG gets a challenge or a Finnish page, so use `playwright-cli`
  with `hl=en&gl=us`. `finish`: `value` is one object (a string is refused), `summary` ≤ 500, the four verdicts
  defined, `BLOCKER` = cannot be researched or written to.

## Type prompts

- `profile.md`: Fit hints; this location's channels only, brand-level only when the local page publishes it (note
  "brand-level"), no other branch, no HR/press/job inboxes, personal addresses fine, `mailto:`-only is a channel and
  `EMAIL_ONLY_IN_CODE`, rotating numbers from the listing; people ≤ 2, `jobTitle` and the role beside the name, names
  never rebuilt, none for a closed lead, which gets no channels or people and is said first.
- `business-fit.md`: reads PROFILE's Fit hints from the PROFILE row's `resultMd` in `lead.research`; lookalikes listed
  for `NOT_OUR_BUSINESS` with segment `F`; "proposal" wording gone — exits are findings, effective at once, `BLOCKER`
  verdict, `F` for `NOT_OUR_BUSINESS`, engine note named; the five stock codes are alternatives;
  `CATALOG_NO_CHECKOUT` excluded by a price request or inquiry form; `VENDOR_BUILT_SITE` needs proof beyond a credit.
- `technical.md`: viewport tag only, phone-width test and `HORIZONTAL_SCROLL` gone; `measured.platform` is a lead
  (verify platform and version, jQuery `?ver=` example); page-level defects only from pages a visitor reaches;
  `MIXED_CONTENT` only from a loaded resource, never an `<a href>`.
- `content.md`: visible evidence only; Places API not connected, hours come from Google Maps with `hl=en&gl=us`, two
  tries, then Bing Maps or the social page; `HOURS_MISMATCH` needs two differing days or the full table and no
  implausible value ("2:30 am"); `OLD_DATED_CONTENT` needs a visible date, `NO_ABOUT_PAGE` only when nothing says who
  they are, `PLACEHOLDER_TEXT` visible only, `STALE_IMAGES` as "n of m" with dates, `NO_BEFORE_AFTER` for cleaners and
  repairers only.
- `design-review.md`: phone session first with `--config=/opt/crm/playwright-cli.mobile.config.json`, measurements there
  (`innerWidth`, `scrollWidth`, viewport tag, computed font size), then the desktop session; `HORIZONTAL_SCROLL`
  added; "not this" lines for five codes; the no-viewport rule with the effective-size formula (16 × 390 ÷ 980
  ≈ 6.4 px) and the `scrollWidth > innerWidth` exception; `PLACEHOLDER_TEXT` vs `BAD_COPY`.
- `channel-hunt.md`: only without a usable written way (email, form, social); starts from PROFILE's people, handles
  and `resultMd`; `CHANNEL_FOUND` only for an email, form or social account, never a postal address or a phone alone;
  people ≤ 2 with `jobTitle`.

## Dependencies on Builder C

- C1 reply fields and C2 `twenty_retract_signal` in `common.md`; C4 `jobTitle` and ≤ 2 people in `profile.md` and
  `channel-hunt.md`; C6 `summary` ≤ 500 and a string `value` refused in `common.md` (`schemas.ts` still says 300);
  C7 PROFILE's `resultMd` in `lead.research`, which `business-fit.md` reads.
- C9: `design-review.md` line 13 names `/opt/crm/playwright-cli.mobile.config.json`, the file the image copies into
  `/opt/crm`.

## Checks

- `pnpm check`: passes, no output. Examples `01`–`06`, `08`, `09`, `12`: exit 0; `07` and `10` need a real model and
  `11` needs docker, so they were skipped. No prompt runs without a model call, so the wording was read twice against
  `rules.ts`, `twenty/tools.ts` and the audit report. Risk: `design-review.md` cannot be run without a model call; the
  `value` sentence now only describes the shape, not a refusal.

M7E PROMPTS COMPLETE

## Part 3 (owner decisions of 2026-11-27, second round)

- D1 `PERMANENTLY_CLOSED`: `profile.md` gets the row "The listing or the business itself says it is permanently
  closed or sold. Stops all research at once.", and the closed-business section now records it with the quote and
  the date, then no channels and no people, said in the first paragraph of `resultMd`. `business-fit.md` says a
  closed or sold business is not `NOT_OUR_BUSINESS`, and that this type does not run for it. The CRM's
  `ResearchSignal.code` select needs the new option; the owner adds it in the CRM repo. Nothing else in this repo
  reads the CRM's rule list, so no rule file was touched here.
- D2 metro: `business-fit.md` now asks for the Census metro (CBSA) short name, `<principal city>, <ST>`
  (`Los Angeles, CA`, `Washington, DC`, `Dallas, TX`), never the long title (`Los Angeles–Long Beach–Anaheim`), and
  states that the tool refuses any other form.
- D3 `opportunity`: `common.md` carries one table (value, research type, when), with `NO_WEBSITE` for PROFILE,
  `CATALOG` for BUSINESS_FIT, `SECURITY` for TECHNICAL, `REDESIGN` for DESIGN_REVIEW or CONTENT, `MAINTENANCE` for
  CONTENT or TECHNICAL and `NONE` for anything else, plus "pick the value your own signals support; with no signal,
  `NONE`". No code change needed.
- D4 segment `C`: `business-fit.md` lists `C` "specialist, online store with checkout" between `B` and `D`, says a
  specialist with a checkout is `C` and not `D`, and keeps `C` in the segment list an exit preserves.
- Depends on Builder C: `rules.ts` (the signal, `needsReview:false`, the stop-all list), `segment: "C"` in
  `twenty_set_company`, and the metro check. None of the three is in the tree yet; `pnpm check` still passes on the
  Part 1–2 code. The phone config ships at `/opt/crm/playwright-cli.mobile.config.json`, and `design-review.md` now
  names it and closes an open session first.
- Checks: `pnpm check` passes; no prompt was run, so D1–D4 wording is unproven until the code lands.

M7E PART 3 PROMPTS COMPLETE

## Fix round 1

- F1: `design-review.md` now opens the phone session with the exact command
  `timeout 120 playwright-cli open <the site> --config=/opt/crm/playwright-cli.mobile.config.json`, and step 2 closes
  any open desktop session first. The path appears in no other prompt; the two stale "placeholder" lines in this
  report were corrected.
- F5: `common.md` no longer says a string `value` is refused. It says `value` is one JSON object holding all the
  fields, never a string.
- F8: `design-review.md` gives `TEXT_TOO_SMALL` the "Not:" line (not text inside an image, not 12 px or more, not a
  page without a viewport tag measured in a desktop window) and `DATED_DESIGN` the "Not:" line (not one old-looking
  element, not a modern template with old photos).
- Checks: `pnpm check` passes. No prompt was run, so the wording stays unproven until a model call.

M7E FIX 1 PROMPTS COMPLETE
