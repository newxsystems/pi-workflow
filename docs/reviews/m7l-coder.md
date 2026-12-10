# M7l coder report: Google Maps harvest
Implemented 2026-12-10 against `docs/tasks/m7l-maps-harvest.md`; rounds 1–10 were review and owner fixes, including the
post-live-run change (find leads, do not judge them). No tests, no real model/Google/Twenty call, no new dependency, no
commit. `pnpm check` is clean.

## Files
| File | What it does now |
|---|---|
| `apps/crm/maps/scraper.ts` | `scrapeFast(image, keyword, geo, depth, timeout)`: `-fast-mode -geo -zoom 16 -radius 50000 -depth N`, shared image/`--pull never`/block signs/timeout |
| `apps/crm/maps/gate.ts` | `run(..., { unlimited })`: a job queues and waits the random gap; a block gives `paused` (research) or `limited` (harvest) and still sets the research pause; one `mapsGate` |
| `apps/crm/maps/lookup.ts` | uses `mapsGate`; a `limited` result (impossible for research) is handled as `paused` |
| `apps/crm/harvest/geometry.ts` | 4 km grid, `r<row>c<col>` ids, `/0`–`/3` splits to 500 m, half-open `contains`, `baseSquareId` |
| `apps/crm/harvest/place.ts` | strict categories, `isStrict`, CSV details/address, USPS state table |
| `apps/crm/harvest/db.ts` | `data/harvest.sqlite`, only `accepted`/`submitted`/`duplicate`, `storePlace` and the submitted/duplicate updates |
| `apps/crm/harvest/site.ts` | website key and the stored URL form (no scheme, `www.`, query, fragment or trailing slash) |
| `apps/crm/harvest/duplicates.ts` | `duplicateOf`: harvest accepted/submitted site key, then Twenty placeId `eq`/website `ilike`, keys compared in code |
| `apps/crm/harvest/create.ts` | Company create (`NEW`, `researchOn`, E.164 phone, USPS state), crash-safe placeId then website lookup, submit loop |
| `apps/crm/harvest/search.ts` | one unlimited harvest search; a scraper block or five empty searches is `limited` |
| `apps/crm/harvest/tools.ts` | the seven tools: status (goal/counts/time/city), city (`nextSquare`/searches), close city, crawl (accepts, `Google limited this search:`), split, close square, submit |
| `apps/crm/harvest/workflow.ts` | `crm-harvest@1`: `leftovers`, stored clock, agent turn, `submit` |
| `apps/crm/harvest/schedule.ts` | `crm-harvest`, every 5 min, `maxActive: 1`, 4 h UTC slots |
| `apps/crm/agents.ts`, `app.ts`, `config.ts` | harvester with the seven tools, `HARVEST_MODEL`, `codemode: {}`, goal/keywords/limits |
| `apps/crm/prompts/harvest.md` | strict rules, mission, numbered procedure, time, code mode, finish |

## Acceptance 2: the code for each case
1. **Crash in `crawl_square` between storing a place `accepted` and its result** — `db.ts:147 storePlace` is `ON CONFLICT DO NOTHING`; a replay finds the place stored (`tools.ts:315`) and counts it known, or refuses the repeated keyword, so the accepted row and `runCounts` stay right.
2. **Crash in `submit_leads` between a create and the database update** — `create.ts:33 createCompany` looks up the place ID (a gmaps-harvest match becomes `submitted` with its id) and then the website key (a match becomes `duplicate`, off the count); no second company.
3. **A reminder turn after `stopBy`** — `crawl_square` refuses a search after `stopBy`; the prompt says submit and end at once; `workflow.ts:55` still runs the `submit` step whatever the turn did.
4. **The same square searched twice** — `tools.ts:315` counts a stored place known without a write, `storePlace` cannot duplicate a row, `addSearch` appends one record, and the same keyword at the same depth twice is refused before Google (`tools.ts:282`).
5. **A block during a search** — the scraper's block signs/timeout or the five-empty rule reach `search.ts` as `limited` with the reason; the gate still writes the research pause, and `crawl_square` names the square and keyword in `Google limited this search:`.
6. **A run that fails before submitting** — `workflow.ts:33 ctx.step("leftovers")` submits all `accepted` rows of earlier runs before the next agent turn.
7. **A place on the edge between two squares** — `geometry.ts:106 contains` is south/west-inclusive and north/east-exclusive; only rows inside the searched square are stored.

## Decisions and guards
- `crawl_square` accepts every new strict place itself; `accept_lead`, `reject_place` and `twenty_find_company` and their code are gone.
- Pre-search refusals: the goal reached, any square but `nextSquare` (named), the same keyword and depth twice on one square, and depth above 1 only on a 500 m square after its `dense` depth N−1 search.
- `close_city` takes `{ cityId, note }` and is replay-safe; `close_square` records `done`/`empty` with a note and refuses only a split square; `split_square` refuses below 500 m.
- The database knows only the three verdicts; `verdictOf` refuses an old `seen`/`rejected` row until the owner deletes it.

## Checks run
`pnpm check` clean (`tsc` app and `ui/`). Offline scripted examples 01–06, 08, 09, 12–18 ran clean in the earlier rounds; nothing of `apps/crm` is run in this task, and no live Google/Twenty call was made here.

## Risks / not verified
- `complete_address` field names were confirmed by the live runs (the state read as "California"); round 3 fixed the state, phone and website forms.
- Twenty's `ilike`, `CompanyFilterInput`, and the nested `address` in `CompanyCreateInput` follow the existing client's usage but were not called here.
- A `crawl_square` replay before its `addSearch` record searches Google again (a second gate load); after it, the repeated keyword/depth is refused. Either way places stay one row and one verdict.
- The live database's old `seen`/`rejected` rows must be deleted before the next run; `verdictOf` throws on them until then.

## Review round 6
1. `crawl_square` accepts each new strict place as `accepted`/`duplicate`, returns the counts, total, goal and `goalReached`; `harvest_city` adds `nextSquare`; the three extra tools and all seen/rejected handling are gone.
2. The prompt was rewritten with strict rules, a numbered procedure, time and one-square code mode; no judgement section.

## Review round 7
1. `nextSquare` is (1) the nearest open square with searches, (2) else the nearest open square with none (a split's children depth first, siblings, a failed base), each by ring of its base then id, (3) else the nearest unused base by ring, row, column; null when none (`tools.ts:118-153`).
2. `crawl_square` accepts only `nextSquare` and refuses any other square before Google, naming it, or says no next square exists (`tools.ts:273-275`).
3. The same keyword at the same depth twice on one square is refused before Google (`tools.ts:281-283`).
4. `close_city` refuses while the current city still has a `nextSquare`, naming it (`tools.ts:237-238`).
5. Prompt steps 1, 5 and 6 now say `crawl_square` takes only `nextSquare`, its children come from `nextSquare` one at a time, and `close_city` waits for no `nextSquare` (`prompts/harvest.md:20,29,32`).
## Round 8
1. Keywords split into `HARVEST_PROBES` (`rug`, `carpet`), `HARVEST_KEYWORDS_FIRST` and `HARVEST_KEYWORDS_MORE`; `crawl_square` accepts a probe or any of the ten (`config.ts:89-107`, `tools.ts:44,52`).
2. The gate's random gap is 15–20 s (`gate.ts:15-16`).
3. `close_square` belongs to the agent again: `done`/`empty` with a note, only a split square refused, the keyword rule gone (`tools.ts:393-406`); `harvest_city` gives each square's searches (keyword, depth, inside) and no next keyword (`tools.ts:213`); the seven tools stay (`agents.ts:161`).
4. `submit_leads` checks each accepted place by placeId (a gmaps-harvest match becomes `submitted`) and then by website key (a match becomes `duplicate`, off the count) before its create (`create.ts:37-51`).
5. The procedure is now a–h: probes, first five, the other five only when a first-five search had `inside` > 0, `close_square` done/empty, dense split, `inside`-only "showed results", the goal/duplicate loop and code mode a–e (`prompts/harvest.md:20-50`).

## Round 9
Prompt only: a first step calls `harvest_status` then `harvest_city`, works `nextSquare` and reads its `searches` (keywords, depths, `inside`); step b/d use those searches (probes, this or an earlier run); step i closes a city with no `nextSquare` via `close_city` and continues; step f tells the size from the id; step h compares accepted plus submitted after `submit_leads` (`prompts/harvest.md`).
## Round 10
1. `GateOptions.unlimited`: an unlimited job queues and waits only the random 15–20 s gap; it ignores the pause, the hourly budget, `MAX_BUDGET_WAIT_MS` and `MAX_WAIT_MS`; its loads are recorded, a clean run resets a pause, and a block writes the research pause but returns `limited`; `busy`, `#busyAt`, the ceiling and the gate `status`/`GateStatus` are gone (`gate.ts`).
2. `lookup.ts` drops the busy note and its two branches; a `limited` result is handled as `paused` for the impossible research case (`lookup.ts`).
3. `search.ts` passes `{ unlimited: true }`; `SquareSearch` is rows/limited/failed, and a scraper block or the five-empty rule is `limited` with its reason; `HARVEST_LOADS_PER_HOUR` is removed (`search.ts`, `config.ts`).
4. `crawl_square` throws `Google limited this search:` with the square and keyword; `harvest_status` shows only goal, counts, now, next run, `stopBy` and the city (`tools.ts`).
5. The Time section is the retry rule (15 minutes, at most 3, note `retry <n> of 3: <square> <keyword>`, reset on a clean search, `give_up` after); the Finish says `abandoned` is time only and no busy/budget/pause mention remains elsewhere (`prompts/harvest.md`).

## Round 12
1. Only a job with `outcome.loads > 0` and no block resets a pause; a load-free failure no longer does (`gate.ts:109`).
2. Prompt/search: Time step 6 matches step h; the retry rule starts at retry 1 on the first limited answer, sets `remind inSeconds: 900` only when `harvest_status` now + 15 minutes is before `stopBy`, notes `retry <n> of 3: <square> <keyword> depth <d>` and repeats that exact search; `search.ts` maps a paused gate result to `limited` with the correct comment.

## Round 13
Prompt only: step e, step h and Time step 6 keep a partly searched square open when the goal is reached mid-square, so the next run continues it in step b; `close_square` is only for a square whose a–d are complete, or one a skipped (`prompts/harvest.md`).
