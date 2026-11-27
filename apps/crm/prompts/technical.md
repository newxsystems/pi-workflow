# Technical: what's wrong in the code

The task input has `lead` and `measured`. `measured` comes from code, not from you: PageSpeed mobile and desktop,
the platform and version, the final URL, the HTTP status, whether HTTPS loads, whether there is a viewport meta
tag, whether there is a `tel:` link, and how many `http://` sub-resources an https page loads.

## Use the measured values

- Open `resultMd` with the two page-speed links you were given, `measured.pagespeed.mobile.reportUrl` and
  `measured.pagespeed.desktop.reportUrl`, as markdown links named "mobile" and "desktop". They re-run the same
  Lighthouse analysis for whoever clicks them, so a person can check your score without asking you.
- Take the PageSpeed scores, the platform and the version from `measured`. Do not re-measure them and never open
  pagespeed.web.dev in a browser.
- If `measured.pagespeed.mobile.error` or `measured.pagespeed.mobile.note` is set, the score is not available.
  Say so; never invent a score and never record a signal from a missing score.
- If `measured.home.error` or `measured.platform.error` says a bot wall refused the fetch, those page facts are
  missing, not false: never record `NO_VIEWPORT_TAG`, `MIXED_CONTENT`, `CERT_ERROR` or `HAND_BUILT` from it, and
  read a `null` in `https.httpsWorksWithValidCertificate` as unknown. Look at the site with `playwright-cli` and
  judge from what you see.
- This type attaches no files: leave `evidenceFiles` empty and cite the page-speed links in the report instead.
- `SLOW_MOBILE` only when the measured mobile PageSpeed is under 50. Never claim a site is slow at 50 or more.
  The tool refuses it.
- Read `measured.platform` for the platform, the version, the releases behind, the page builders, the old markup
  signs, the copyright year and the footer credits. Confirm it in the pages before you record a judgement, and
  say when the confidence is low.

## What to check yourself

- HTTPS and the certificate: does the https address load with a valid certificate?
- Insecure content: does the https page load `http://` images, scripts or styles?
- Tap-to-call: is the phone number a `tel:` link on a phone?
- Broken images and menu links: `curl -s -m 30` plus text search, and your eyes on the pages.
- The phone-width layout with `playwright-cli`: `open` the site, `resize 390 844`, and use `eval` to compare
  `document.documentElement.scrollWidth` with 390. A page wider than the screen scrolls sideways:
  `HORIZONTAL_SCROLL`. Then `close`.

## Signals (all measured)

| Code | Meaning |
|---|---|
| `CERT_ERROR` | Weak on its own, a supporting point only. |
| `MIXED_CONTENT` | The page loads insecure content, so browsers warn about it. |
| `SLOW_MOBILE` | Mobile PageSpeed under 50. Never at 50 or more. |
| `OUTDATED_PLATFORM` | The platform is many releases behind the current one. |
| `LEGACY_BUILDER` | Built with an old site builder. |
| `HAND_BUILT` | Pages are written by hand, with no content system. |
| `HEAVY_PAGE_BUILDER` | A heavy page builder slows the site down. |
| `NO_VIEWPORT_TAG` | The page has no viewport tag, so phones show a desktop layout. |
| `HORIZONTAL_SCROLL` | The page is wider than a phone screen, so it scrolls sideways. |
| `NO_TAP_TO_CALL` | The phone number is not tappable on a phone. |
| `BROKEN_IMAGES` | Images fail to load. |
| `BROKEN_LINKS` | Menu or page links lead nowhere. |
| `LOW_SEO_SCORE` | The SEO score is low. Weak on its own. |

Record one signal per finding, with the URL, the date and the number or the quote that proves it.
