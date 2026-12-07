# CRM research token consumption & efficiency analysis (2026-12-07)

Analysis of `crm-lead` and `crm-research` sessions recorded in `data/crm.sqlite` and `data/crm.sqlite.index.sqlite`, covering **142 lead executions, 591 research sessions, and 24,225 assistant turns** (all running `opencode-go/deepseek-v4.1-flash` with `thinking: "high"`). Outreach workflows are excluded except as a baseline reference.

---

## 1. Executive summary

- **Total research volume:** **744.16M tokens** and **$12.33** across 142 leads (**5.45M tokens / $0.09 / ~185–230 LLM turns** per completed lead; ~35–45 minutes of cumulative agent wall time per full lead).
- **Reference point in the same database:** `outreach-write` averages **47.5K tokens ($0.01)** per completed execution (**115× fewer tokens**) because its input data is gathered deterministically in code and the agent runs with `tools: []`.
- **Two different drivers dominate raw tokens vs. dollar cost:**
  - **Raw tokens (95.0%):** Cache reads (**706.94M tokens**, $2.12 / 17.2% of cost @ $0.003/M), driven by quadratic replay of 35K–60K contexts over **40–60+ turns**. **69.7% of all tokens (518M)** happen **after turn 20**.
  - **Dollar cost (50.0%):** Output tokens (**10.26M tokens**, $6.16 @ $0.60/M), of which **53.3% (5.47M tokens, ~$3.28)** is `thinking: "high"` reasoning tokens burned on routine shell turns.
  - **Uncached input (32.9% of cost):** **27.05M tokens** ($4.06 @ $0.15/M) from tool outputs, duplicate lead fetches, 3,715 image reads, and cold-start prompts.
- **Core root cause:** Roughly **70% of all turns and ~68% of cost** are spent on repetitive, mechanical data gathering (`curl` + hand-written Python HTML parsers, single-metric `playwright-cli eval` calls, redundant Playwright browser launches, Google Maps/Search scraping, and dozens of unnecessary screenshots) repeated across 5–6 isolated sessions for the same company.
- **Proof inside the current app:** `TECHNICAL` is already the cheapest and fastest agent (**673K tokens, 24.5 turns**) specifically because it is the only type with a deterministic code pre-measurement step (`apps/crm/twenty/measure.ts`).

---

## 2. Empirical breakdown

### 2.1 Executions overview

| Workflow | Status | Executions | Sessions | Total tokens | Total cost | Avg tokens / exec | Avg cost / exec |
|---|---|---:|---:|---:|---:|---:|---:|
| `crm-lead` | `completed` | 131 | 544 | 713.32M | $11.80 | 5,445K | $0.0901 |
| `crm-lead` | `failed` | 10 | 42 | 23.55M | $0.41 | 2,355K | $0.0415 |
| `crm-lead` | `waiting` | 1 | 5 | 7.29M | $0.11 | 7,290K | $0.1134 |
| *Baseline:* `outreach-write` | `completed` | 138 | 273 | 6.55M | $1.38 | 47.5K | $0.0100 |

Session-count distribution across `crm-lead`: 4 completed in 1 session, 30 in 2 sessions (early exits / `SITE_DOWN` / `NO_WEBSITE`), 6 in 3 sessions, 1 in 4 sessions, 83 in 5 sessions, and 8 in 6 sessions. Early-exit / skip signals recorded across the dataset: `CHAIN_OR_FRANCHISE` (15), `SITE_DOWN` (12), `NOT_OUR_BUSINESS` (7), `NO_WEBSITE` (2), `PERMANENTLY_CLOSED` (1), `OUTSIDE_MARKET` (0).

### 2.2 Per-agent breakdown

| Agent | Sessions (done / fail) | Total tokens (% share) | Total cost (% share) | Done avg tokens | Done avg sec | Turns avg (p50 / p90 / max) | Parallel tool turns | Final ctx avg (max) | Images read (avg / max) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `researcher-design-review` | 104 (95 / 8 / 1 run) | 216.35M (29.1%) | $3.08 (25.0%) | 2,228K | 659s | 60.8 (63 / 83 / 106) | 9.1% | 53.6K (88.6K) | 1,525 (14.7 / 30) |
| `researcher-content` | 103 (96 / 7) | 194.28M (26.1%) | $2.74 (22.2%) | 1,996K | 446s | 48.3 (46 / 69 / 88) | 15.2% | 55.0K (107.3K) | 792 (7.7 / 20) |
| `researcher-profile` | 142 (132 / 10) | 143.99M (19.3%) | $2.45 (19.9%) | 1,089K | 439s | 43.8 (43 / 62 / 109) | 15.3% | 35.5K (67.9K) | 680 (4.8 / 16) |
| `researcher-business-fit` | 132 (131 / 1) | 97.60M (13.1%) | $2.06 (16.7%) | 734K | 302s | 27.3 (24 / 45 / 65) | 17.9% | 34.9K (109.4K) | 606 (4.6 / 13) |
| `researcher-technical` | 99 (96 / 3) | 64.99M (8.7%) | $1.66 (13.4%) | 673K | 344s | 24.5 (23 / 40 / 55) | 31.4% | 36.3K (92.3K) | 53 (0.5 / 5) |
| `researcher-channel-hunt` | 11 (10 / 1) | 26.95M (3.6%) | $0.35 (2.8%) | 2,355K | 583s | 61.7 (51 / 85 / 100) | 7.0% | 60.9K (89.0K) | 59 (5.4 / 8) |

### 2.3 Token, cost, and cache structure

- **Prompt baseline vs. growth (23,265 billed turns):**
  - Replaying Turn-1 prompt (`system` + initial `user` + tool schemas) across all turns: **220.1M tokens (30.0% of prompt tokens)**.
  - Replaying accumulated conversation growth (tool outputs, images, assistant history): **513.9M tokens (70.0% of prompt tokens)**.
- **Caching behavior:**
  - Within a session, prompt caching works well (**94.1–97.3% cache hit rate**; only 32 mid-session cache-eviction spikes totaling 0.59M input tokens / $0.09).
  - Across separate sessions, Turn-1 cache hit is only **25.2%** (149/591 sessions; Turn-1 averages 7,957 uncached input tokens vs. 862 cache-read tokens).
- **Cost and tokens by turn depth:**

| Turn range within session | Turns (% share) | Tokens (% share) | Cost (% share) |
|---|---:|---:|---:|
| Turns 1–10 | 5,908 (24.4%) | 91.0M (12.2%) | $3.32 (26.9%) |
| Turns 11–20 | 5,582 (23.0%) | 135.0M (18.1%) | $2.26 (18.3%) |
| Turns 21–40 | 7,697 (31.8%) | 260.8M (35.0%) | $3.59 (29.1%) |
| Turns 41–60 | 3,655 (15.1%) | 174.0M (23.4%) | $2.19 (17.8%) |
| Turns 61+ | 1,383 (5.7%) | 83.4M (11.2%) | $0.97 (7.9%) |

### 2.4 Activity breakdown across all 24,225 turns

| Primary turn activity | Turns | Tokens (% share) | Cost (% share) |
|---|---:|---:|---:|
| `curl` / Python HTML parsing | 4,817 | 122.6M (16.5%) | $3.28 (26.6%) |
| `playwright-cli eval` (DOM queries) | 4,798 | 154.4M (20.7%) | $2.18 (17.6%) |
| `playwright-cli screenshot` | 3,395 | 116.4M (15.6%) | $1.46 (11.8%) |
| Other `bash` (files, probes, pipes) | 1,832 | 54.4M (7.3%) | $1.12 (9.1%) |
| `finish` (report writing) | 599 | 28.5M (3.8%) | $1.05 (8.6%) |
| `twenty_*` write tools | 1,417 | 65.2M (8.8%) | $0.94 (7.6%) |
| `read` (mostly single-image reads) | 3,663 | 128.0M (17.2%) | $0.88 (7.1%) |
| Google Maps / Search / directory scraping | 1,494 | 39.9M (5.4%) | $0.77 (6.3%) |
| `playwright-cli` open / close / resize | 991 | 27.9M (3.7%) | $0.52 (4.2%) |
| `playwright-cli --help` / config debugging | 219 | 5.8M (0.8%) | $0.10 (0.8%) |
| `twenty_get_lead` (standalone turns; 397 calls total) | 46 | 1.3M (0.2%) | $0.04 (0.3%) |
| Error / aborted turns (0 output) | 954 | 0.0M (0.0%) | $0.00 (0.0%) |

### 2.5 Output & reasoning tokens by action

| Turn action | Turns | Output tokens (avg) | Reasoning tokens (avg) |
|---|---:|---:|---:|
| Single `bash` call | 14,798 | 5.90M (399) | 3.75M (253) |
| Multi-tool turn | 3,602 | 2.28M (633) | 1.27M (351) |
| `finish` | 599 | 1.46M (2,446) | 0.18M (302) |
| `read` | 3,580 | 0.30M (83) | 0.12M (35) |
| `twenty_add_signal` | 383 | 0.23M (600) | 0.10M (259) |

---

## 3. Concrete waste patterns proven by transcripts

### 3.1 Redundant scraping across sessions of the same lead

Inspecting the median 5-session lead (`execution_id=49011`, *"Best Day Carpet Care"*, 4-page site `carpetmaster.site`, **6.52M tokens, $0.1091, 41 min total**): all five agents (`PROFILE`, `BUSINESS_FIT`, `TECHNICAL`, `CONTENT`, `DESIGN_REVIEW`) independently downloaded the exact same 4 HTML pages, wrote fresh ad-hoc Python HTML strippers, and launched Chromium via `playwright-cli` on the exact same URLs.

Across all 142 leads:
- **133 leads** had ≥2 agents `curl` the company website.
- **133 leads** had ≥2 agents launch Playwright (**103 leads** had ≥3 agents launch Playwright; **3,215** `playwright-cli open` calls total: 1,964 site pages, 596 Google Search, 579 Google Maps, 43 Bing, 33 proxy/archive).
- **123 leads** had ≥2 agents open Google Maps — even though **85.9% of leads (122/142)** already carry `company.placeId` in Twenty.
- Agents wrote **412 ad-hoc Python HTML-stripping scripts** inside `bash` calls across the 591 sessions.

### 3.2 Duplicate `twenty_get_lead` calls on Turn 1 (~38M wasted tokens)

`apps/crm/workflow.ts` (`promptFor`) already embeds the full `lead` JSON in the initial user message. Nevertheless, agents called `twenty_get_lead` **397 times**, with **367 calls (92.4%) on Turn 1 or Turn 2** — immediately adding a duplicate 12K–22K char JSON block into context that gets replayed across every subsequent turn (~**38.0M wasted tokens / ~$0.26**).

### 3.3 Bloated initial user prompts (`promptFor`)

| Agent | Avg user prompt chars | Pretty-print whitespace | `PROFILE.resultMd` | `signals` | `measured` |
|---|---:|---:|---:|---:|---:|
| `researcher-profile` | 1,811 | 533 (29%) | 7 | 2 | 4 |
| `researcher-business-fit` | 11,322 | 1,097 (10%) | 5,752 | 994 | 4 |
| `researcher-technical` | 16,713 | 2,117 (13%) | **5,752** | 2,782 | 1,983 |
| `researcher-content` | 16,389 | 1,432 (9%) | **5,753** | 4,665 | 4 |
| `researcher-design-review` | 20,503 | 1,643 (8%) | **5,732** | **8,094** | 4 |
| `researcher-channel-hunt` | 15,088 | 1,256 (8%) | 5,794 | 4,193 | 4 |

- `apps/crm/twenty/load.ts` includes `PROFILE`'s ~5,750-char `resultMd` for every research type, even though only `BUSINESS_FIT` (Fit hints) and `CHANNEL_HUNT` (handles/names) read it.
- `DESIGN_REVIEW` starts every session with **20.5K chars** of JSON (including 8.1K chars of prior signal essays + 5.7K of `PROFILE.resultMd` + 1.6K of `JSON.stringify(..., null, 2)` indentation) and replays it across ~61 turns.

### 3.4 Excessive screenshots & `--full-page` `read` failures

- Isolated single-image reads add **~656 tokens avg (p50 = 790)** to the prompt; replayed over remaining turns, the **3,715 images** cost ~**2.44M uncached input tokens ($0.37)** and ~**58.2M cache-read tokens ($0.17)**, plus **3,663 separate read turns (128M tokens of full-context replay)**.
- **~90% of all image reads are not required by the prompts:**
  - `CONTENT`: **814 image reads** (0 required; 100% extra)
  - `BUSINESS_FIT`: **611 image reads** (0 required; 100% extra)
  - `DESIGN_REVIEW`: **1,575 image reads** (only 2 required — `phone-390x844.png` and `desktop-1366x900.png`; **86% extra**, up to 30 images in one session)
  - `PROFILE`: **684 image reads** (**77% extra** beyond `search-phone.png` / `search-phone-2.png`)
- **42 `read` errors** occurred when agents captured `--full-page` PNGs exceeding `read`'s image size limit, triggering fallback loops of 5–15 viewport scroll strips (`phone-scroll-470.png`, `900`, `1800`, `2750`, `desktop-y900`, `y1800`, `y2700`, etc.), read one per turn.

### 3.5 `playwright-cli` flag friction and sequential DOM probing

- **219** calls to `playwright-cli --help`, **57** `cat /opt/crm/playwright-cli*.config.json`, **72** `which convert/magick/lynx`, and **134** `playwright-cli` CLI syntax errors (**67 in `PROFILE`**).
  - `apps/crm/prompts/profile.md` mentions `--config=/opt/crm/playwright-cli.mobile.config.json` without the exact command invocation; agents frequently put `--config=` in the wrong position or spend 4–5 turns checking help and `/opt/crm/`.
- `DESIGN_REVIEW` executes **1,845 `playwright-cli eval` turns** (~18/session) one small query at a time (viewport, visualViewport, overflow elements, font sizes, CTAs, scroll checks, image sizes, button labels) with only **9.1% parallel tool turns**.

### 3.6 Verbose `finish.resultMd` and `summary > 500` validation retries

- Across 599 `finish` calls, average `resultMd` is **6,821 chars** (**2,446 output tokens/call**, **$1.05** = 8.6% of total cost). Yet `apps/crm/outreach/write-data.ts` truncates every report to `RESEARCH_EXCERPT = 1_500` chars and grounds claims on signal evidence.
- **32 of 35 `finish` tool validation errors** were `value.summary: expected at most 500 characters`, forcing the model to re-output the entire ~7KB `resultMd` (**2.21M tokens / $0.09** wasted).

### 3.7 Transient network / rate-limit failures and long timeouts

- **950 error turns** (`723` `opencode.ai:443` 10s connect timeouts + `198` `429 rate_limit_error`) caused **24 of the 30 failed research sessions**, plus **6 sessions** hit the 2-hour step timeout (`7200000 ms`).
- Total direct waste from **30 failed sessions (10.69M tokens, $0.19)** + **18 attempt-1 retry sessions (8.07M tokens, $0.14)** = **18.76M tokens ($0.33)**.
- `apps/crm/config.ts` currently allows `MAX_AGENTS = 12` (6 leads + 5 outreach writers + 1 form filler) hitting `opencode.ai` concurrently.

---

## 4. Recommendations (ranked by impact)

### Tier 1 — Architectural changes (highest leverage: ~65–80% total reduction)

1. **Add one shared deterministic site-capture step per lead (`crm-lead` / `/workspace/site-cache/`)**
   - Children of `crm-lead` already share one container and `/workspace`. Once `PROFILE` confirms a live website (or before post-fit audits), run a single deterministic collector that writes `/workspace/site-cache/` (kept separate from `/workspace/evidence/`):
     - **HTTP crawl (home + up to ~10 key nav pages, Playwright fallback on bot wall):** cleaned visible text, `<title>` and `<h1>`s, internal link status codes, `<img>` URLs/alt text/date hints, `tel:`/`mailto:`/social links, `<form>` field and required counts, footer copyright text, credential keywords.
     - **Single Playwright capture pass (1 mobile 390×844 + 1 desktop 1366×900):** writes `phone-390x844.png` and `desktop-1366x900.png` and runs **one** bundled `eval` script that outputs a compact JSON file containing all DOM metrics (`innerWidth`, `scrollWidth`, overflowing elements, viewport meta, body/heading computed and effective font sizes, above-the-fold CTA positions in screens, main button texts, desktop container width, natural vs. rendered `<img>` dimensions).
   - **Expected impact:** Cuts `DESIGN_REVIEW` from ~61 turns / 2.23M tokens to ~3–6 turns / ~80–120K tokens; cuts `CONTENT` and `TECHNICAL` to ~2–5 turns with almost no shell exploration.

2. **Connect Google Places API (New) for listing metadata**
   - Fetch Place Details once in code per lead using `company.placeId` (85.9% coverage already; Text Search fallback for the rest): `businessStatus`, `primaryTypeDisplayName`, `rating`, `userRatingCount`, `regularOpeningHours.weekdayDescriptions`, `websiteUri`, `nationalPhoneNumber`, `formattedAddress`.
   - **Expected impact:** Eliminates all **579** Google Maps Playwright scrapes (especially `CONTENT`'s 8–12 turn hours-dropdown struggle), allows immediate deterministic `PERMANENTLY_CLOSED` exits and `STRONG_REVIEWS` verification, and supplies `PROFILE` with the exact primary category for the search check.

3. **Consolidate post-fit site audits (`TECHNICAL` + `CONTENT` + `DESIGN_REVIEW`)**
   - All three share identical gating in `apps/crm/rules.ts` (`waitsFor: ["BUSINESS_FIT"]`, `skipIf: ["NO_WEBSITE", "SITE_DOWN"]`).
   - Keep `PROFILE` + `BUSINESS_FIT` early so out-of-scope and dead-site leads (~26%) still exit before any site audit runs.
   - After `BUSINESS_FIT`, either:
     - Run **one** combined "Site Audit" agent over the pre-captured dossier + 2 screenshots whose structured `finish` payload writes all three Twenty `ResearchStep` rows in code; or
     - Keep separate agents for isolation, but remove `bash` / Playwright from `TECHNICAL` and `CONTENT` once `/workspace/site-cache/` is generated (offering `read` only, with a fallback path only when the site was blocked).

### Tier 2 — Tooling, prompt, and reasoning budget (~35–50% reduction on remaining agent turns)

4. **Bake reusable CLI helpers into `apps/crm/image/Dockerfile`**
   - Add `/usr/local/bin/crm-fetch`, `/usr/local/bin/crm-search-check`, and `/usr/local/bin/crm-design-capture` so agents never write ad-hoc Python HTML strippers (412×), never guess `playwright-cli` flags (219 `--help` calls, 134 syntax errors), and complete Google Search map-pack extraction + screenshot in **1 bash call** instead of 10–15 sequential `eval`/scroll turns.

5. **Lower `thinking` level on extraction-heavy agents (`apps/crm/agents.ts`)**
   - Change `thinking` from `"high"` to `"low"` or `"medium"` for `PROFILE`, `TECHNICAL`, `CONTENT`, and `CHANNEL_HUNT`; keep `"medium"` or `"high"` for judgment-heavy `BUSINESS_FIT` and `DESIGN_REVIEW`. Directly addresses the **$3.28 (27% of total bill)** spent on reasoning tokens.

6. **Shorten `finish.resultMd` and harden `summary` length**
   - Guide agents to write concise, structured reports (~1,500–3,000 chars) and lower `resultMd` `maxLength` in `apps/crm/schemas.ts` from `20_000` to `5_000`–`6_000`.
   - Instruct `summary` to be ≤200 characters (1 short sentence) in `apps/crm/prompts/common.md` while keeping the 500-char schema cap, eliminating the 32 full-report retries.

### Tier 3 — Immediate zero-refactor quick wins

7. **Remove `twenty_get_lead` from `RESEARCH_AGENTS` (`apps/crm/agents.ts`)**
   - Eliminates 397 redundant calls (~38M wasted tokens) since `promptFor` already injects `lead`.

8. **Scope and compact `promptFor(lead, measured)` (`apps/crm/workflow.ts`, `apps/crm/twenty/load.ts`)**
   - Use compact `JSON.stringify(...)` (no `null, 2`, saving 8–29% whitespace).
   - Include `PROFILE.resultMd` (or only its Fit hints / handles section) solely for `BUSINESS_FIT` and `CHANNEL_HUNT`.
   - Pass only existing signal codes + 1-line summaries (not 8KB of full evidence essays) and omit outreach/scoring metadata fields (`lives`, `firstSentAt`, `tier`, `scoreTotal`, `outreach`, `signalsToConfirm`, `plan`).

9. **Restrict screenshots and encourage batched tool calls**
   - Forbid screenshots in `BUSINESS_FIT`, `CONTENT`, and `TECHNICAL` (allow at most 1 if a bot wall blocks `curl`).
   - Forbid `--full-page` screenshots and viewport scroll-strip loops in `apps/crm/prompts/design-review.md`; require only the 2 target screenshots (`phone-390x844.png`, `desktop-1366x900.png`).
   - Instruct agents to batch independent `read`, `twenty_add_signal`, and `twenty_upload_evidence` calls in parallel (currently only 7–18% of turns use parallel tool calls).

10. **Cap `CHANNEL_HUNT` and smooth concurrency / network retries**
    - Lower `CHANNEL_HUNT`'s `maxTurns` from `120` to `25–30` and instruct it to stop immediately once **one** usable written channel is verified (currently averages 61.7 turns / 2.35M tokens).
    - Tune `MAX_EXECUTIONS` / `MAX_AGENTS` in `apps/crm/config.ts` and retry handling for `opencode.ai` 10s connect timeouts and `429` responses to stop losing deep sessions near completion.

---

## 5. Expected impact

| Phase | Changes | Estimated token reduction | Estimated cost reduction | Estimated wall-time speedup |
|---|---|---:|---:|---:|
| **Phase 1 (Quick wins)** | #5, #6, #7, #8, #9, #10 | **~35–45%** (~5.5M → ~3.0–3.5M / lead) | **~35–45%** | ~1.5–2× faster |
| **Phase 2 (+ Pre-capture + Places API + CLI helpers)** | + #1, #2, #3, #4 | **~75–85%** (~5.5M → ~0.7–1.2M / lead) | **~65–75%** | **~5× faster** (~35–40m → ~5–8m / lead) |

Moving DOM, viewport, link, image-size, and Google listing measurements into deterministic code should also **improve research consistency and accuracy** by removing ad-hoc scraping errors, missed hours dropdowns, and CLI flag mistakes.
