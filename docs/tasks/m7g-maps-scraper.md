# M7g: Google Maps lookups through one paced scraper

Status: built 2026-12-07 by the orchestrator at the owner's request ("you pick the right path and implement it").
Not run yet: the owner pulls the image and makes the first run.

## Why

Google Search refused every search check from the research server (12 of 12 on 2026-12-07), and the agents read
Google Maps by hand in bursts: six leads at once, 3 to 6 Google pages each within minutes. gmap-crawler pulled about
5,000 places from Google Maps on 2026-12-06 with one browser at 80 to 120 page loads an hour and no block.

## What was built

- `apps/crm/maps/scraper.ts`: runs `gosom/google-maps-scraper` in Docker for one query (`-c 1 -depth 1 -lang en`,
  `--pull never`) and reads its CSV. A block sign in its log, or a run past its timeout, is `blocked`; Docker or tool
  failures are `failed`.
- `apps/crm/maps/gate.ts`: one job at a time for the whole host; a random 20 to 60 s gap; at most 60 Google pages an
  hour; a lookup that would wait over 20 minutes is skipped as `paused`; after a block, a pause of 6, then 24, then
  72 hours, kept in `data/gmaps-state.json` across restarts.
- `apps/crm/maps/lookup.ts`: per lead, the listing (a search for name and street address, matched on `placeId`) and,
  for PROFILE, the customer's search (`<category> <city> <state>`) with this business's position. Listings and
  searches are kept per day in memory; a query already running is shared; every place a search returns is kept, so
  later leads in the same results cost no Google page.
- `apps/crm/maps/csv.ts`: the CSV parser.
- `crm-research` runs the lookup as step `maps` for PROFILE, BUSINESS_FIT and CONTENT and passes it as `maps` in the
  task input. On by default with `gosom/google-maps-scraper:v1.30.1`; `GMAPS_IMAGE=` (empty) turns it off.
- Prompts: no agent opens Google Search any more. PROFILE, BUSINESS_FIT and CONTENT use `maps`; while it is `paused`
  they do not open Google at all; when it is `not_found` or `failed` they read the listing by hand once, as before.

## Signal changes

- `NOT_IN_MAP_PACK` and `RANKS_WELL` now rest on the Google Maps results for the query, not the map block of a Google
  Search page.
- `NOT_ON_PAGE_ONE` is not recorded: it needs the regular Google results, which nothing reads now.
- `crm-search-check` stays in the image, unused.

## Owner steps before the first run

1. Done 2026-12-07: `gosom/google-maps-scraper:v1.30.1` is pulled on this machine (image `0e6f6f270853`), the same
   version as gmap-crawler's binary. The local `latest` is v1.19.0 and is not used.
2. Restart the host. Lead runs already in progress keep the input they had.

## Checks on the first run

The owner ran one listing lookup by hand on 2026-12-07 (Off Price Carpet & Flooring, the code's own arguments): one
search page and one place page, 12 s, the tool exited by itself at once, one row with the lead's `place_id`, the
columns below, rating 4.7 with 72 reviews, the full week of hours. Checks 1, 3 and 4 (the exit) held. Its `status`
column held the listing's tagline, so check 5 stays open. Still open: 2, the block signs of 4, and 5.


1. A name and street address search opens the one place, and the CSV has that lead's `place_id`.
2. The rows of a category search come out in the order Google Maps lists them (compare one search by hand).
3. The column names match gmap-crawler's raw CSV of v1.30.1 (`title`, `category`, `review_rating`, `open_hours`, ...).
4. The tool exits by itself 45 s after its last result, and a refusal shows one of the block signs in its log.
5. `statusText` shows "Permanently closed" for a closed business (gmap-crawler's rows show it empty or a tagline).
