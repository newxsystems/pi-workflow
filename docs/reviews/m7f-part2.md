# M7f Part 2 report

## What changed

- `apps/crm/config.ts`: added `SHARED_DIR = "/workspace/shared"`.
- `apps/crm/workflow.ts`: passed `sharedDir: SHARED_DIR` in `promptFor`; `clear-evidence` still clears only `/workspace/evidence`.
- `apps/crm/image/Dockerfile`: added `imagemagick` (`convert`), copied `apps/crm/image/bin/` to `/opt/crm/bin/`, and installed 2-line `/usr/local/bin/` wrappers for `crm-fetch`, `crm-search-check`, and `crm-design-capture`.
- `apps/crm/image/bin/`: added `shared.ts` (URL key, `index.md` append/lookup, 300 s helper deadline, bounded `runProcess`, `timeout 120 playwright-cli`, base64-framed `pwEval`, `convert` view-copy, bot-wall detection, 1,500-char stdout cap) and the 3 helpers.
- Prompts updated: `common.md` ("The shared folder" + view-copy rule), `profile.md` (`crm-search-check`, `listing.md`, `crm-fetch`), `business-fit.md` (`listing.md`, `crm-fetch`), `technical.md` (`pages/*.html`, `pages/*.json`), `content.md` (`pages/`, `listing.md` before Maps fallback), `design-review.md` (`crm-design-capture`, view copies, fallback kept), `channel-hunt.md` (`pages/*.json`, `notes.md`).

## Helper output shapes (stdout capped at 1,500 chars; no Playwright noise)

- **`crm-fetch <url> [...]`** (1–10 URLs; skips URLs already in `index.md` and prints stored summary):
  - Files: `pages/<key>.html`, `pages/<key>.txt`, `pages/<key>.json` (`url`, `finalUrl`, `httpStatus`, `fetchedAt`, `blocked`, `title`, `metaDescription`, `viewport`, `generator`, `h1`, `h2`, `links` [<=200 internal first], `images` [<=100], `forms`, `telLinks`, `mailtoLinks`, `emails`, `socials`, `footerText`) + `index.md` line.
  - Stdout: one compact block per URL with `[status/blocked/cached] finalUrl`, `title`, first `h1`, `links`/`imgs`/`forms` counts, `emails`/`tel`/`socials`, and `files: pages/<key>.{html,txt,json}`.
- **`crm-search-check "<query>"`**:
  - Files: `search.md` (`query`, `date`, `status`, `blocked?`, `finalUrl`, `files`), `search.txt` (`innerText`), `shots/search-phone.png`, `shots/search-phone.view.jpg` + `index.md` line. Waits 10 s and reloads once on `sorry`/`consent`/captcha.
  - Stdout: `status`, `query`, `date`, `finalUrl`, `textChars`, `files`.
- **`crm-design-capture <url>`**:
  - Files: `design.json` (`url`, `capturedAt`, `files`, `phone` [`innerWidth`, `scrollWidth`, `viewport`, `bodyFontSizePx`, `effectiveBodyFontSizePx`, `h1FontSizePx`, `contacts` <=5 with `screens`, `overflowElements` <=5, `firstTwoScreensControls` <=15, `blocked`], `desktop` [`innerWidth`, `mainContentWidth`, `mainContentSelector`, `largestImages` <=10, `blocked`]), `shots/phone-390x844.{png,view.jpg}`, `shots/desktop-1366x900.{png,view.jpg}` + `index.md` line.
  - Stdout: compact JSON of `design.json` (or shortened brief with `full: "/workspace/shared/design.json"` when > 1,500 chars).

## Not checked without Docker (owner checks in 2.8)

1. `docker build -t pi-workflows-research:1 apps/crm/image` (verifies Debian bookworm `imagemagick` install, `/opt/crm/bin/` copy, and `/usr/local/bin/crm-*` permissions/Node 24 TS execution).
2. Live smoke tests inside the built image: `crm-fetch https://example.com`, `crm-design-capture https://example.com`, and `crm-search-check "rug store Denver CO"` against real Chromium + `playwright-cli` + `convert`.
3. Host restart and verification on an active vs. fresh lead container.

## Risks

- **`playwright-cli eval` argument format**: `pwEval` passes an IIFE `(() => { ... })()` returning base64 between dynamically constructed markers. Must be verified once in Docker against `@playwright/cli@0.1.25` to confirm `eval` evaluates IIFEs cleanly and does not truncate large `innerText` payloads.
- **Shared browser profile (`/tmp/pw-profile`)**: helpers close Chromium before and after running; concurrent helper + manual `playwright-cli` calls would still collide if an agent ignores the prompt rule.
- **Stale cache across failed/blocked fetches**: if `crm-fetch` indexes a temporarily blocked page, `index.md` caches that URL for the lead unless the agent uses `playwright-cli` directly as instructed.
- **ImageMagick `convert` policy/memory**: very large PNGs could hit default ImageMagick limits on small containers; viewport-only screenshots mitigate this.
