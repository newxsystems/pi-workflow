# M7l: Google Maps harvest — new leads, city by city, square by square

Status: requested by the owner on 2026-12-10, planned with the orchestrator. Every decision below is the owner's.

Read `AGENTS.md`, `docs/plan.md`, this file, then `apps/crm/{app,config,agents,lead,model-limit,peak-hours}.ts`,
`apps/crm/maps/{gate,scraper,lookup,csv}.ts`, `apps/crm/twenty/{client,tools,load,types,json}.ts`, the `defineAgent`
part of `src/engine/agents.ts`, and the Rules sections of `docs/tasks/mr1-reminders.md` and `docs/tasks/mc1-codemode.md`.
One task, one session. Report: `docs/reviews/m7l-coder.md` (at most 80 lines). No tests, no real model call, no Google
or Twenty call, no new dependency, no commit. Never read `.env`. Nothing of `apps/crm` is run: it would reach Google and
the CRM. The type check and reading are the check.

## Why

gmap-crawler searched one centre point per city. Second visits found almost nothing (Riverside, San Jose, Sacramento and
12 more: 0 new leads on 2026-12-08), because Google returns the same results around the same point. The owner wants 200
new leads a day in Twenty, found by an agent that works through California city by city and square by square. The agent
finds leads; research judges each lead later.

## Measured (2026-12-10, `gosom/google-maps-scraper` v1.30.1, fast mode, "carpet cleaning", downtown LA)

- `-zoom` changes nothing that matters: the viewport sent to Google is fixed. Zoom 12 and 16 gave 17 of the same 18 places.
- Moving `-geo` 2 km kept only 10 of 18 places. **The centre point is what moves results.**
- A page is 20 places and one request. `-depth N` makes N requests (pages 1 to N); page 2 added 13 places, 11 of them
  within 2.1 km that page 1 missed.
- `-radius 50000` dropped nothing (rows up to 30 km out); the tool sorts rows by distance. `website` was filled in 70–85%
  of rows; `emails` is always empty. One search took 2–4 s. No block signs.

## Owner decisions

1. An agent drives the harvest. Its tools hold the hard rules: pacing, geometry, filter, duplicates, counts, Twenty writes.
2. Six runs a day, at 00, 04, 08, 12, 16 and 20 UTC. Goal 34 per run (200 / 6, rounded up). The goal is a minimum.
3. The agent knows when the next run starts. It sets reminders only before then, submits what it has before every sleep,
   and abandons (submits and ends) when the goal cannot be reached before then.
4. Filter **strict**: `Carpet store`, `Rug store`, `Oriental rug store`, `Carpet cleaning service`, `Carpet installer`,
   `Carpet wholesaler`. A website is required.
5. A duplicate is the same place ID or the same website, in Twenty or in the harvest database. Names and emails are not
   compared; nothing extra is fetched for emails.
6. New companies get stage `NEW` and `researchOn: true`.
7. The harvest keeps its own small database; its tools search Twenty for duplicates.
8. California first, from `apps/crm/harvest/cities-ca.json`, in its order.
9. Reminders on for the harvester. Code mode on for the whole CRM host, so every agent gets it.
10. It always runs and ignores DeepSeek peak prices. `MAX_AGENTS` grows by one.
11. The CRM host and Twenty on the owner's Mac are the test environment.
12. (2026-12-10, after the live runs.) The harvester finds leads; it does not judge them. The research workflow checks
    every lead later. A lead is every place a search returns inside the square that is strict (decision 4) and not a
    duplicate (decision 5), and `crawl_square` accepts it itself. The agent researches, verifies, filters and rejects
    nothing, and has no Twenty search tool.
13. The run stops at the goal and Google is not searched again. Once this run's accepted plus submitted reach the goal,
    `crawl_square` refuses. Every lead of the search that crossed the goal still counts and is submitted: with a goal of
    40, a search that brings the count to 57 ends the run with 57 submitted.
14. One square at a time, in order: a square is finished (closed `done` or `empty`, or split) before the next square
    is started; decision 16 says which searches it gets. The harvest must not use more of Google than the goal needs.
15. The prompt is strict: the agent follows the procedure exactly and does nothing it does not name. The tools enforce
    the goal (decision 13), the square order (decision 14) and the depth rule; decision 16's steps are prompt only.
16. (2026-12-10, after run 748.) The square procedure is the agent's strict guideline, in its prompt; the tools do
    not enforce it. Conditions to start work on a square that no earlier run searched, then the work.
    "Shows results" means the search returned at least one place inside the square (`inside` > 0): nothing is
    compared with the CRM or the harvest database for these conditions.
    - **Start:** search `rug`. If it shows results, work the square. If not, search `carpet`; if that shows results,
      work the square. If neither shows results, skip the square (closed `empty`) with no more searches.
    - **Work:** the first five, `carpet store`, `carpet shop`, `rug store`, `carpet cleaning`, `rug cleaning`. If any of
      them showed results, then the other five, `oriental rug store`, `area rug store`, `carpet installation`,
      `carpet remnants`, `carpet wholesale`. Then the square is closed `done`.
    - A square an earlier run already searched skips the start conditions and continues with its next keyword of the
      first five, then the other five on the same condition.
    - The goal is unique businesses: when a square is finished and the goal is not reached, the next square follows.
      Only the leads count (new, strict, not a duplicate by place ID or website), as before.
    - Only businesses not already in Twenty are added and counted: `submit_leads` checks each place against Twenty
      again, by place ID and website, right before its create; a match becomes `duplicate` and leaves the count. When
      that drops the run below the goal, the agent goes on searching.
17. The gate's random pause between searches is 15–20 s (was 20–60 s); owner: never longer than 20 s.
18. (2026-12-10, after run 748.) The harvest has no Google limit: no hourly ceiling, no hourly budget wait, no pause.
    Its searches only queue one at a time and wait the random 15–20 s gap. When Google limits a search (block signs, or
    five empty searches in a row), the agent submits, sets a reminder and retries the same search; after three retries
    still limited, or when no retry fits before `stopBy`, it submits and calls `give_up`. A clean search resets the
    count.
19. (2026-12-11, after the first server run.) When neither `rug` nor `carpet` showed results, the square gets no other
    search: neither the first five nor the other five. The other five are decided by the first five's `inside` only,
    never by `rug` or `carpet`. A script works ONE square and never loops over squares. In a script every tool answer is
    a JSON string, parsed before it is read; a script stops at a refusal, a `dense` answer or the goal.
20. (2026-12-11, after the first server run.) A search can be `dense` and reach the goal at once; the square stays
    open, and the next run must still split it. `harvest_city` marks each search `dense` (the same rule as
    `crawl_square`'s answer), and a square whose searches include a `dense` one is split before any other search
    (a 500 m square searches that keyword at the next depth instead).
21. (2026-12-11, after the 04:00 server run.) Durable cuts every tool answer at 50 KB, and the list of every square
    outgrew it. `harvest_city` returns the city, grid, `centreSquare`, `nextSquare`, that one square's record
    (status, note, searches with `dense`, counts) and the city's square counts by status; never every square.
22. (2026-12-11.) `submit_leads` and the leftovers step save in batches: the place IDs are looked up with one `in`
    query per chunk, the websites with one `or` of `ilike` per chunk, and the rest are created with Twenty's
    `createCompanies` per chunk (Twenty takes at most 100 records per mutation). The place ID lookup still comes first,
    so a crash between a create and its database update is found and marked submitted, never written twice.
23. (2026-12-11.) Twenty is the owner's own server (`/Users/ammi1378/Documents/neuxsystems/twenty`): its API limit
    `API_RATE_LIMITING_LONG_LIMIT` goes from 100 to 600 a minute. The CRM's Twenty client allows up to 600
    (`TWENTY_RATE_PER_MINUTE`, was capped at 100), and the compose default goes from 80 to 300, half of Twenty's limit.
24. (2026-12-12, after two days on the server.) Research of a harvest lead reuses the listing the harvest's search
    read: `crawl_square` keeps the listing of every place with a strict category that a search returns (fast mode
    gives the same columns as the browser: rating, reviews, hours, status), and research's lookup takes a listing the
    harvest read the same day instead of opening Google. The customer search of PROFILE still runs, since fast mode
    sorts by distance.
25. (2026-12-12.) Google never blocked us in two days at about 200 harvest loads an hour plus research, so the gate's
    gap goes from 15–20 s to 8–12 s, and research's hourly budget counts research's own loads only and goes from 100
    to 200. Before, the harvest's loads used it up, and research skipped 42% of its lookups, nearly all right after a
    harvest.

## Design

### Cities

`apps/crm/harvest/cities-ca.json` exists; do not edit it. The orchestrator built it from TIGER 2024 place boundaries and
the 2020 redistricting population (`POP100`): every California place of 10,000 people or more, 496 entries, largest
first. Each entry: `{ id, name, kind: "city" | "cdp", population, centre: { lat, lng }, bbox: { south, west, north,
east }, landKm2 }`. The current city is the first one whose status in the database is not `done`.

### Squares

- A city's base grid: squares of 4 km side from the south-west corner of its bbox, `rows = ceil(height / 4 km)`,
  `cols = ceil(width / 4 km)`, width measured at the bbox's middle latitude. Base id `r<row>c<col>`, row 0 in the south,
  column 0 in the west.
- Splitting makes four children: `/0` south-west, `/1` south-east, `/2` north-west, `/3` north-east, for example
  `r3c5/2/0`. Smallest side 500 m (three splits).
- Geometry is code; an id is checked against the grid. Nothing is computed ahead: a square is stored when the agent first
  uses it.
- A search for a square uses its centre as `-geo`. A place belongs to the square that holds its coordinates (south and
  west edges inclusive), so it belongs to exactly one square of the city.

### Database `data/harvest.sqlite` (`node:sqlite`, `DatabaseSync`)

Small on purpose. Writes are upserts, so any tool can run twice after a crash without a second effect.

- `cities(id PRIMARY KEY, status 'open' | 'done', note, updated_at)`
- `squares(city_id, id, status 'open' | 'split' | 'done' | 'empty', searches, note, updated_at, PRIMARY KEY (city_id, id))`;
  `searches` is a JSON list of `{ keyword, depth, rows, inside, newInside, at }`.
- `places(place_id PRIMARY KEY, site_key, category, city_id, square_id, verdict, run_key, reason, company_id, first_seen,
  details)`; `verdict` is `accepted`, `submitted` or `duplicate`. Only strict places are stored. `details` (JSON: name,
  website, phone, street, city, state, postcode, country, lat, lng, link) is kept while a place is `accepted` and set to
  null when it becomes `submitted` or `duplicate`. The orchestrator deletes the live tests' `seen` and `rejected` rows
  before the next run; the code knows only the three verdicts.
- `listings(place_id PRIMARY KEY, listing, read_at)`: the newest listing (JSON, research's `MapsListing`) a search read
  for each place with a strict category, inside its square or not; research uses it on the day it was read
  (decision 24).

### Google

- `maps/scraper.ts` gains fast mode for one keyword: `-fast-mode -geo <lat>,<lng> -zoom 16 -radius 50000 -depth <N>`, the
  same image, `--pull never`, block signs and timeout handling.
- The `MapsGate` instance moves out of `lookup.ts` into one shared module, so research and harvest use the same one: same
  IP, same pause state.
- A harvest search goes through the gate with `expectedLoads = depth` and the option `unlimited`: it takes its turn
  in the queue and waits the random gap, but never checks the pause, the hourly budget or the queue wait (decision 18).
  Its loads do not count in research's budget (decision 25), but a block it meets still sets the pause, so the research
  lookups stop as today; a
  clean harvest search ends a pause, as any clean job does. The gate answers such a block with a new result kind
  `{ kind: "limited", reason }`. The `busy` kind and the harvest ceiling are gone.
- Five harvest searches in a row that return no row at all count as a block ("5 searches in a row returned nothing"). One
  empty search is normal; a square without businesses still returns farther places at this radius.

### Twenty

- **The website key** of a URL: lowercase host without `www.` or `m.`. For shared platforms (`facebook.com`,
  `instagram.com`, `yelp.com`, `linktr.ee`, `sites.google.com`, `google.com`), the host plus the path, so two businesses
  with Facebook pages are not duplicates of each other.
- **A duplicate** is a company in Twenty with the same `placeId`, or whose website has the same key. Search Twenty with
  `eq` on `placeId` and `ilike` on the host, and compare keys in code. A place in the harvest database that is `accepted`
  or `submitted`, or whose `site_key` matches one, is a duplicate too.
- **Create**:
  - `name`, `website` (no scheme, no `www.`, no trailing `/`, as gmap-crawler's leads were stored), `mainPhone`, `placeId`
  - `address` (street, city, state, postcode, country, from the row's `complete_address` JSON and `address`)
  - `source: "gmaps-harvest"`, `sourceDetail: "<run key>:<city id>:<square id>"`
  - `stage: "NEW"`, `researchOn: true`
- Right before each create, `placeId` and the website are looked up again; a match marks the place `duplicate`
  instead, and it no longer counts.

### Tools

Host tools, `replay: "safe"`, `executionMode: "sequential"`. They read the run key, goal and next run time from the
session tags `harvest`, `goal` and `next`, as `scopeOf` in `twenty/tools.ts` reads its scope. `stopBy` is 15 minutes
before the next run.

| Tool | Does | Refuses |
|---|---|---|
| `harvest_status` | Goal; accepted and submitted for this run; now, next run, `stopBy`; the current city | |
| `harvest_city` | The current city: name, bbox, grid size, the city's square counts by status, and `nextSquare` with that one square's record (status, note, searches with keyword, depth, inside and `dense`, counts); never every square (decision 21). `nextSquare` is the only square `crawl_square` accepts: (1) an open square with searches, else (2) an open square with none (a split's children, depth first), each nearest the centre first (the ring of its base square, then its id), else (3) the unused base square nearest `centreSquare` (ring, then row, then column); null when the city has none | |
| `close_city({ note })` | Marks the current city done | While the city still has a `nextSquare` |
| `crawl_square({ square, keyword, depth? 1–3 })` | One search; `keyword` is one of the probes or the ten keywords. Every new strict place inside the square is checked for duplicates (harvest database, then Twenty) and stored `accepted` for this run, or `duplicate`. Returns rows, rows inside, the new leads' names, duplicates, non-strict and known places as counts, this run's accepted plus submitted and the goal, and a `dense` hint when rows ≥ 15 × depth and at least half are inside | After `stopBy`; once this run's accepted plus submitted reach the goal; any square but `nextSquare` (names it); the same keyword at the same depth twice on one square; `depth` N above 1 unless the square is 500 m and this keyword's depth N−1 search there came back `dense`; an id outside the current city's grid |
| `close_square({ square, outcome: "done" \| "empty", note })` | Records the outcome: `empty` for a skipped square, `done` for a worked one | A split square |
| `split_square({ square, reason })` | Returns the four child ids | Below 500 m |
| `submit_leads()` | Checks the `accepted` places of this run against Twenty again in batches (place IDs, then websites) and creates the rest with `createCompanies`, in chunks; returns created and duplicates | |

The keywords are gmap-crawler's `queries/carpet-keywords.txt` in `config.ts`, in decision 16's three groups:
`HARVEST_PROBES` (`rug`, then `carpet`), `HARVEST_KEYWORDS_FIRST` (5) and `HARVEST_KEYWORDS_MORE` (5). Each search record
already stores its `inside` count, which the conditions of decision 16 read.

### The agent (`harvester`) and its prompt (`apps/crm/prompts/harvest.md`)

`defineAgent({ name: "harvester", model: HARVEST_MODEL, thinking: "high", reminders: true, tools: [the seven above],
maxTurns: 300 })`, no environment. `HARVEST_MODEL` is fixed in `config.ts` as `opencode-go/deepseek-v4.1-flash`
(owner, 2026-12-10), not `RESEARCH_MODEL`, which the app's environment may set to another model. The prompt says:

- **Strict:** the prompt opens with the rules: do exactly the procedure, nothing else; no search after the goal; no
  research, verification, judgement or lookup of places; no square before the current one is finished; depth 1 except
  the 500 m case. A refusal from a tool is followed, never worked around.
- **The mission** is the goal, and nothing past it: when `crawl_square` says the goal is reached, call `submit_leads`
  and end with `done`. Cost is not a reason to stop before it.
- **No judgement:** the agent does not research, verify, filter or reject places. `crawl_square` makes every new strict
  place that is not a duplicate a lead; research checks the leads later.
- **The procedure:**
  - Work the current city until it is exhausted, then close it.
  - Work `nextSquare` from `harvest_city`: the centre square first, then outward ring by ring.
  - One square at a time, by decision 16's conditions, which the prompt gives as numbered strict steps: `rug`, then
    `carpet` only when `rug` showed no results; skip (`close_square` `empty`) when neither did; else the first five,
    then the other five only when one of the first five showed results; then `close_square` `done`. "Showed results"
    is the search's `inside` > 0. A square an earlier run searched continues with its next keyword.
  - When a search comes back `dense`: split the square if it is larger than 500 m; its children each follow the
    same steps, one at a time. On a 500 m square, search that keyword again at depth 2, and at depth 3 when depth 2 is
    `dense` too.
  - When `crawl_square` says the goal is reached: `submit_leads`; if duplicates found there drop the run below the
    goal, go on with `nextSquare`; else end with `done`.
- **Time:** check `harvest_status` often. There is no Google budget to manage: search as the procedure says; the tools
  wait between searches. When `crawl_square` answers that Google limited the search: call `submit_leads`; if a retry
  15 minutes from now is before `stopBy` and this is not yet the third retry, set a reminder for it with the note
  `retry <n> of 3: <square> <keyword>` and end the turn with `sleeping`; on waking, repeat that same search. After the
  third retry still limited, or when no retry fits before `stopBy`: call `submit_leads`, then `give_up` with the
  reason. Never set a reminder after `stopBy`. When the goal is reached, call `submit_leads` and end with `done`.
- **Code mode:** a script may run the steps for ONE square, deciding by each answer's `inside`, and close it; it never
  loops over squares. Every tool answer in a script is a JSON string: `JSON.parse` it before reading a field. The script
  stops at the first refusal, at a `dense` answer (the agent splits after it) and when the goal is reached. The other
  five are decided by the first five's `inside` only, never by `rug` or `carpet` (decision 19).

### Workflow and schedule

- **`apps/crm/harvest/workflow.ts`:** `crm-harvest`, version 1, input `{ slot: str, goal: int (≥ 1), nextRunAt: int }`.
  1. `ctx.step("leftovers")` submits the `accepted` places of earlier runs that were never submitted (a run that failed
     or was cancelled).
  2. `ctx.agent("harvest", { agent: "harvester", session: "harvester", prompt, schema, tags: { harvest, goal, next },
     timeoutMs })`
     - `schema`: `{ outcome: "done" | "sleeping" | "abandoned", accepted: int, note: str }`
     - `timeoutMs`: until `nextRunAt`
     - A `StepFailed` is caught.
  3. `ctx.step("submit")` submits this run's `accepted` places, whatever the turn did.

  Reminder turns then continue the same session; the run completes when no reminder is pending (MR rule 9).
- **`apps/crm/harvest/schedule.ts`:** `crm-harvest`.
  - `everyMs` 5 minutes, `maxActive: 1`.
  - The slot is now floored to 4 hours UTC. Key `harvest:<slot ISO>`, input
    `{ slot, goal: HARVEST_GOAL, nextRunAt: slot + 4 h }`.
  - In `app.ts` it is wrapped by `skipWhenLimited` only, never by `skipPeakHours`.
- **`config.ts`:**
  - `HARVEST_GOAL = 34`
  - `HARVEST_MODEL = { provider: "opencode-go", modelId: "deepseek-v4.1-flash" }`
  - `MAX_HARVESTS = 1`, added to `MAX_AGENTS`
  - the keywords
  - `HARVEST_DATABASE = join(DATA_DIR, "harvest.sqlite")`
- **`app.ts`:** `codemode: {}`, plus the workflow, the agent and the schedule.

## Work items

1. `maps/`: fast mode in the scraper; the shared gate module; `busy` and the harvest ceiling in the gate; `lookup.ts`
   uses the shared gate and handles the new result kind.
2. `harvest/`: one concept per file: geometry (grid, ids, split, inside), the database, the site key and duplicate checks,
   the Twenty create, the tools, the workflow, the schedule.
3. `agents.ts`, `config.ts`, `app.ts`, `prompts/harvest.md` as above.

## Out

Other states; emails; searching a closed square again; a coverage view in the UI; changes to research; city polygons;
editing `cities-ca.json`.

## Acceptance

1. `pnpm check` is clean. No `any`, no TODO, no tests, no new dependency.
2. The report names the code that handles each of these:
   - a crash in `crawl_square` between storing a place `accepted` and its result
   - a crash in `submit_leads` between a create and the database update
   - a reminder turn after `stopBy`
   - the same square searched twice
   - a block during a search
   - a run that fails before submitting
   - a place on the edge between two squares
