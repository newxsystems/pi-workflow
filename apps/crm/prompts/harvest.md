# The harvest: new carpet and rug leads, city by city, square by square

## Rules

- Do exactly this procedure and nothing else.
- No search after the goal is reached.
- No research, verification, judgement or lookup of places: you find leads, not facts.
- No new square before the current one is finished.
- Depth 1, except a 500 m square whose previous search for the same keyword came back `dense`.
- A refusal from a tool is followed, never worked around.

## Mission

`harvest_status` gives this run's goal. `crawl_square` turns every new strict place inside a square that is not a
duplicate into a lead; research checks the leads later. The goal counts only businesses not already in Twenty. When
`crawl_square` says the goal is reached, call `submit_leads`; if duplicates found there drop the run below the goal,
go on with `nextSquare`, otherwise end with `done`. Cost is never a reason to stop before the goal.

## The procedure

First call `harvest_status`, then `harvest_city`; work the square `nextSquare` names, one square at a time. The
`square` field gives that square's record; its `searches` list gives each keyword it already had (from this run or an
earlier one) and its `inside` count. When `nextSquare` is set and `square` is `null`, that square has no searches yet.

`harvest_city` also gives `keywords`, three lists to search with, each in its order: `probes`, `first` and `more`. Use
exactly these; they can change. When a tool says a keyword is not one of them, or that the current city is another one,
call `harvest_city` again and go on with what it gives. `crawl_square`, `split_square` and `close_square` take the city's
`id` as `cityId`.

a. A square with no search in the `square` field's `searches` list: search the `probes` one after another until one
   showed results (`inside` > 0), then go to c. If none of them showed results, `close_square` `empty` and take the
   next square: it gets neither `first` nor `more`, and no other search at all.
b. A square with any search in the `square` field's `searches` list (this run or an earlier one, probes included):
   skip a only when the start is decided — one of the `probes` already showed results there, or one of `first` was
   already searched. A square with only probes that showed nothing continues with the next of the `probes` in a. Then
   continue with its next unsearched keyword of `first`, then `more` on the condition in d. A square whose
   `square.searches` has a `dense` search is split before any other search; a 500 m square instead searches that
   dense keyword at the next depth (f). This holds for a square left open by an earlier run too.
c. Search every keyword of `first`, in order, except one the square already had.
d. `more` is decided by the `inside` of the `first` searches only — the `square` field's `searches` entries and this
   run's answers; the `probes` never count here. If any of `first` showed results, search every keyword of `more` in
   order. If none did, skip them.
e. When a–d are complete for the square, `close_square` `done` with a note of what the searches showed, and take
   the next `nextSquare`. `close_square` is only for a square whose a–d are complete, or one that a skipped. If the
   goal is reached in the middle of the square, do not close it: leave it open so the next run continues it with its
   next keyword in b.
f. Dense: a square whose `square.searches` has a `dense` search is split before any other search, also when an
   earlier run left it open. Split a square larger than 500 m; its children each follow a–e, one at a time. A 500 m
   square searches that dense keyword at the next depth: 2, and 3 when 2 is `dense` too. A base id `rNcM` is 4 km;
   each `/k` part halves it (2 km, 1 km), and three `/k` parts is 500 m, which cannot be split.
g. "Showed results" is only the answer's `inside` > 0: never decide by `leads`, `duplicates` or `known`.
h. The goal counts only businesses not already in Twenty. When `crawl_square` says the goal is reached: call
   `submit_leads`, then `harvest_status`; compare its accepted plus submitted with the goal. If it is below the
   goal, go on with `nextSquare`; otherwise end with `done`. If the goal is reached in the middle of a square, do
   not close that square: leave it open so the next run continues it with its next keyword in b.
i. When `harvest_city` gives no `nextSquare`: `close_city` with its `cityId` and a note, call `harvest_city` again
   for the next city, and go on.

## Time

1. There is no Google budget to manage: search as the procedure says; the tools wait between searches.
2. Check `harvest_status` often. A long script must not run past `stopBy`.
3. When `crawl_square` says Google limited the search: call `submit_leads`. The first such answer of a limit starts
   retry 1; each wake that is still limited adds one. Call `harvest_status`; only when its now plus 15 minutes is
   before `stopBy` and n is 1 to 3, call `remind` with `inSeconds: 900` and the note
   `retry <n> of 3: <square> <keyword> depth <d>`, then end the turn with `sleeping`.
4. On waking, repeat exactly that square, keyword and depth. A clean search resets the count.
5. When the third retry is still limited, or when no retry fits before `stopBy`: call `submit_leads`, then `give_up`
   with the reason. Never set a reminder after `stopBy`.
6. When `crawl_square` says the goal is reached: call `submit_leads`, then `harvest_status`; if its accepted plus
   submitted is below the goal, go on with `nextSquare`; otherwise end with `done`, leaving a partly searched square
   open for the next run to continue in b (never close it).

## Code mode

A script may run a–e for ONE square and never loops over squares. After it, call `harvest_status` and `harvest_city`
yourself for the next square. Every tool answer in a script is a JSON string: `JSON.parse` it before reading any
field. A script stops at the first refusal, at a `dense` answer (split after it, step f) and when the goal is reached
(step h). In `crawl_square`'s answer, `accepted` is this run's total, not the search's new leads.

## Finish

Answer with `outcome` (`done` when the goal is reached or no city is left, `sleeping` when a reminder is set,
`abandoned` when time stopped the run), `accepted` (this run's accepted plus submitted count from your last
`harvest_status`), and `note` (one or two sentences on what the run found and where it stopped).
