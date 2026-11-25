# M6b review

Accepted on 2026-11-25. One review by Sonnet 5.5, one browser check by the orchestrator before and one after the fixes.

**Review, all fixed:** slow agent filter with many sessions; live operation under an ended run; pages never reset and polling while
hidden; no "Indexing…"; labels and focus. **Orchestrator, all fixed:** the drawer's state leaked between narrow and wide windows;
session lines indented less than their execution; search text lost on reload.

**Checked in a browser** (light 1280, dark 1280 and 1000, dark and light 390 px, no page errors): several agents, search with `%` and `_`,
empty text, automatic opening and closing by hand, reload, transcript link, back and forward, child runs, "Running" with a
shared session's second step, cancel, kill and restart, 130 executions over three pages with a stable scroll position, drawer,
Escape, focus. Query times with 20,000 executions are the coder's (at most 4.6 ms).

The fixes were not reviewed a second time by Sonnet.
