# M7f Part 4: failures investigation (read-only)

## Where model request errors are retried today

- **Transport / `pi-ai` (`node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js:196-199`, `utils/provider-retry.js:76-96`)**: OpenAI SDK runs with `maxRetries: 0`. `retryProviderRequest` wraps it using `options?.maxRetries ?? 0`, which `pi-durable` does not set (**0 inner retries**). Node `undici` enforces a 10 s TCP connect timeout (`UND_ERR_CONNECT_TIMEOUT`) and 5 min `headersTimeout`.
- **Durable generation (`node_modules/@earendil-works/pi-durable/dist/harness/generation.js:670-692`, configured in `src/host/host.ts:215`)**:
  - Policy: `retry: { enabled: true, maxRetries: 25, baseDelayMs: 2_000, maxAgentDelayMs: 60_000 }` (overriding `pi-durable`'s default `maxRetries: 3`).
  - `isRetryableAssistantError` (`pi-ai/dist/utils/retry.js:84-85, 219-226`) matches `timeout` / `timed? out`, so `Connect Timeout Error` is retried.
  - **Connect timeout budget**: **26 attempts** (1 initial + 25 retries). Backoff (`retryDelayMs`, `retry.js:125-129`, **no jitter**): `2, 4, 8, 16, 32` s then `20 × 60` s = `1,262` s (21.0 m) sleep + `26 × 10` s connect timeouts = **~25.3 min** per turn.
- **Why all 24 Connect Timeout sessions failed**: Every one occurred in a single 2-hour `opencode.ai:443` outage on `2026-12-07` (`05:34:24Z`–`07:33:39Z`, 715 errors). All 24 exhausted all 26 attempts (~25.3–27.0 m), and `crm-lead` immediately started attempt 1 with zero delay, burning both `MAX_ATTEMPTS = 2` attempts inside the same outage.
- **429 rate limits**: 198 error entries in DB, **0 session failures** (all recovered via retry).

## The six 2-hour (`7200000 ms`) timeout sessions

All 6 occurred on `2026-12-05` across two host-stopped periods (**0 entries written anywhere in `crm.sqlite`** during `15:04:30Z–15:46:45Z` [42 m] and `16:19:45Z–18:00:50Z` [101 m]). Because `src/engine/agent-step.ts:417` sets a fixed wall-clock `deadline = now + timeoutMs`, downtime counted against the 2-hour budget:

- **`12800` (`BUSINESS_FIT`, conv 12811, 14:59–18:00Z, 41 turns)**: hit 42 m stop, then 4× 5-min `UND_ERR_HEADERS_TIMEOUT` + `EPIPE`, then sat through the 101 m stop; killed immediately on restart at `18:00:52.281Z`.
- **`13417` (`CONTENT`, conv 13426, 15:03–18:00Z, 34 turns)**: hit 42 m stop, recovered, was recording `twenty_add_signal` at `16:19:41Z`, sat through 101 m stop; killed on restart at `18:00:52.284Z`.
- **`13525` (`CONTENT`, conv 13538, 15:47–18:00Z, 36 turns)**: normal `bash` research + 6 transient network errors until `16:17:49Z`, sat through 101 m stop; killed on restart at `18:00:52.283Z`.
- **`13312` (`TECHNICAL`, conv 13874, 15:55–18:00Z, 24 turns)**: normal `bash` checks + 2 errors until `16:18:36Z`, sat through 101 m stop; killed on restart at `18:00:52.283Z`.
- **`13985` (`CONTENT`, conv 13996, 15:58–18:00Z, 24 turns)**: normal `bash` checks + 3 `EPIPE` until `16:18:22Z`, sat through 101 m stop; killed on restart at `18:00:52.282Z`.
- **`14290` (`CHANNEL_HUNT`, conv 14299, 16:13–18:13Z, 83 turns, 0 errors)**: ran 6 m before the 101 m stop, resumed at `18:00:52Z` with 13 m left on its wall-clock deadline, looped `bash` until hitting `18:13:58.329Z` (~19 m active work).

## Proposed changes (for owner decision)

1. **Outage survival**: Add a durable `ctx.sleep` (e.g. 20–30 min, holding no agent slot) in `apps/crm/lead.ts` before starting attempt 1 after a failed child, and/or raise `maxAgentDelayMs` in `src/host/host.ts:215` to `120_000`–`180_000` ms (spreading 25 retries across ~50–75 min). Together they survive a ~2-hour provider outage without losing `MAX_ATTEMPTS = 2`.
2. **2-hour limit**: Keep `timeoutMs: 2h` — none of the 6 sessions actually ran 2 hours of work (all were host-downtime victims, and Parts 1–2 shrink active runs further).
3. **`MAX_AGENTS`**: Keep at `12` — 0 sessions failed on `429`; lower only if `429` failures appear after Parts 1–2.
