# M7i: stop new starts when the model hits its usage limit

Owner decision, 2026-12-07: when the model reaches a usage limit, the app starts no new workflows until the model
answers again; it finds out by itself with a small probe every 15 minutes. Runs already going wait instead of failing
at once.

## Why

- OpenCode publishes no concurrency or daily limit for SubQ Savant 1.4 Free ("free models have a daily request limit",
  "usage limits may change").
- A hard cap (`FreeUsageLimitError`, `GoUsageLimitError`, "Monthly usage limit reached", quota or billing errors) is not
  retried by the engine: pi-ai counts it as non-retryable. Every running agent fails at once, and each failed research
  step spends one of the lead's research attempts.
- The schedules do not know: they keep starting new leads every minute, and each one fails and spends attempts too.

## What changes

- `apps/crm/model-limit.ts`, one guard for the process:
  - it wraps the provider of `RESEARCH_MODEL`, so it sees the end of every model call;
  - a hard cap or a throttle (429, "rate limit", "too many requests") marks the model limited;
  - a hard cap's error text is rewritten so the engine retries it like a throttle (25 retries, about 20 minutes) and
    the run fails only if the limit outlasts that; the provider's own words stay in the text with the cap names
    neutralised, because pi-ai's non-retryable list would otherwise match them;
  - the limit lifts when a call started after the limit was seen ends without an error, so an answer that was already
    on its way cannot lift it;
  - while limited, the schedule gate returns no starts, and once every 15 minutes it sends one short request to the
    model; its answer goes through the same wrapper and lifts the limit;
  - a line on the server's output says when the limit is reached and when it lifts.
- `apps/crm/config.ts`: `MODELS` goes through the guard.
- `apps/crm/app.ts`: every schedule goes through the limit gate as well as the peak-hour gate.

## Not changed

- The state lives in memory: a restart starts open, and the first failing call marks the model limited again.
- Starts by hand from the web page or the command line are not gated.
- The cap list mirrors pi-ai's non-retryable limit list, which pi-ai does not export. A cap text this list lacks still
  stops new starts when it carries a 429, but its runs fail at once as they do today.
- The rewritten text is kept only when pi-ai's own retry check accepts it; otherwise the original error stays.
