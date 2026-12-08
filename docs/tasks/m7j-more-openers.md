# M7j: more findings may open a first message

Owner decision, 2026-12-08: bad copy, a stale copyright year, years-old content, a dated design, a phone number that
cannot be tapped, and a slow mobile site are real problems and good openers. Before this, a lead whose findings were
only of these kinds had no opener, its first message was blocked, and the lead was moved to NOT_A_FIT
(`SITE_ALREADY_GOOD`): 36 leads by 2026-12-08, with a median of 7 confirmed problems each.

## What changes

- `apps/crm/outreach/recipes.ts`:
  - new recipes `copy` (BAD_COPY), `stale` (STALE_COPYRIGHT, OLD_DATED_CONTENT), `dated` (DATED_DESIGN) and
    `tap-to-call` (NO_TAP_TO_CALL), each with its note for the writer and the reviewer;
  - the six codes join `OPENER_RULES`, ranked below every concrete bug, so a lead that has a broken link, a broken ask
    button, a placeholder, a phone layout fault, an hours mismatch or a gallery-only catalog still leads with it;
  - SLOW_MOBILE opens a message whenever it is confirmed (a mobile load over Google's 4-second line). The extra
    "score under 50 and at least 6 seconds" test goes, and with it the score parser that missed common wordings.
- `apps/crm/prompts/outreach-first-writer.md` and `outreach-first-reviewer.md`: how to write each new recipe, and the
  copyright line is the finding itself for `stale`, not a minor example to skip.
- `apps/crm/outreach/write.ts`: the blocked message lists the findings that qualify now.
- Owner decision, same day: no message states a year before 2023 (an old copyright line, a post date, a founding
  year, a study year). Code checks every first and later message for one; the writers say it in words instead
  ("an old year", "several years old") or use the business's own words. The prompts say so, and the reviewer no longer
  asks for the exact founding year.
- A quote from the site may end in a question mark (a `copy` finding quotes a heading as the site prints it); a
  question mark in the writer's own words is still refused. The reviewer judges grammar only in the writer's own words.

## Not changed

- SERVICES_ONLY stays out: it says the business sells services such as cleaning and no rugs, which is what the
  business is, not a fault of its site.
- NOT_IN_MAP_PACK stays out: map results depend on where the searcher stands.
- Later messages (`outreach-signal-selection.md`) keep their own rules.
- A lead with none of the opener findings is still moved to NOT_A_FIT with `SITE_ALREADY_GOOD`.

## Owner steps

Restart the server. The leads of the 2026-12-08 writing wave that were moved to NOT_A_FIT go back to SCORED with
outreach on, so the schedule writes them again with these rules (their second and last automatic attempt).
