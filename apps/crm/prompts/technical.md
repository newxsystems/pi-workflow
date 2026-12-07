# Technical: what's wrong in the code

The task input has `lead` and `measured`. `measured` comes from code, not from you: PageSpeed mobile and desktop,
the platform and version, the final URL, the HTTP status, whether HTTPS loads, whether there is a viewport meta
tag, whether there is a `tel:` link, and how many `http://` sub-resources an https page loads.

## Use the measured values

- Open `resultMd` with the two page-speed links you were given, `measured.pagespeed.mobile.reportUrl` and
  `measured.pagespeed.desktop.reportUrl`, as markdown links named "mobile" and "desktop". They re-run the same
  Lighthouse analysis for whoever clicks them, so a person can check your score without asking you.
- Take the PageSpeed scores from `measured`. Do not re-measure them and never open pagespeed.web.dev in a browser.
- If `measured.pagespeed.mobile.error` or `measured.pagespeed.mobile.note` is set, the score is not available.
  Say so; never invent a score and never record a signal from a missing score.
- If `measured.home.error` or `measured.platform.error` says a bot wall refused the fetch, those page facts are
  missing, not false: never record `NO_VIEWPORT_TAG`, `MIXED_CONTENT`, `CERT_ERROR` or `HAND_BUILT` from it, and
  read a `null` in `https.httpsWorksWithValidCertificate` as unknown. Look at the site with `playwright-cli` and
  judge from what you see.
- This type attaches no files: leave `evidenceFiles` empty and cite the page-speed links in the report instead.
- `SLOW_MOBILE` when the measured mobile Largest Contentful Paint is over 4 seconds, Google's own "poor" line,
  whatever the score. Never at 4 seconds or less. The tool refuses it.
- `FAST_MOBILE`, a strength, when the measured mobile PageSpeed is 90 or more and the mobile Largest Contentful Paint
  is 4 seconds or less. The tool refuses it otherwise.
- Read `measured.platform` for the platform, the version, the releases behind, the page builders, the old markup
  signs, the copyright year and the footer credits. It is a lead, never proof: check the platform and the version
  in the pages yourself before you record a judgement. jQuery's `?ver=3.7.1` is not WordPress 3.7.1; the core
  version shows in `wp-includes/css/dist/*` or `wp-block-library` URLs, or in the generator meta tag. Say in the
  report when the confidence is low.

## What to check yourself

Read the page checks (viewport, generator, `tel:` links, images, links) from `/workspace/shared/pages/*.html` and
`/workspace/shared/pages/*.json` (fetch missing menu pages with `crm-fetch`). Use `curl` only for what those files
lack, such as the TLS certificate, HTTP-to-HTTPS redirect, or checking whether linked URLs return 404.

- HTTPS and the certificate: does the https address load with a valid certificate?
- Insecure content: does the https page load `http://` images, scripts or styles?
- Tap-to-call: is the phone number a `tel:` link on a phone?
- Broken images and menu links: check `pages/*.json` first, then `curl -sI -m 30` for suspect URLs.
- The viewport tag: check `viewport` in `pages/*.json` and `<meta name="viewport">` in `pages/*.html`. Without it,
  phones show a desktop layout, which is `NO_VIEWPORT_TAG`. The design review measures how that looks on a phone; do
  not test a phone width here.

`BROKEN_IMAGES`, `BROKEN_LINKS` and `MIXED_CONTENT` are page-level defects: record them only from pages a visitor
reaches from the menu or the home page, never from a 404 or an error template alone. `MIXED_CONTENT` counts only a
resource the page loads (an image, script, stylesheet, frame, video or audio source), never an `<a href>`.

## Signals (all measured)

| Code | Meaning |
|---|---|
| `CERT_ERROR` | Weak on its own, a supporting point only. |
| `MIXED_CONTENT` | The page loads a file over HTTP. Current browsers upgrade or block it, so it may not load. Name the file and whether a visitor would see it. |
| `SLOW_MOBILE` | Mobile Largest Contentful Paint over 4 seconds. Give the seconds, the score, the desktop Largest Contentful Paint for comparison, the page and the date. |
| `FAST_MOBILE` | Strength: mobile PageSpeed 90 or more, and mobile Largest Contentful Paint 4 seconds or less. Give the score, the seconds, the page and the date. |
| `OUTDATED_PLATFORM` | The platform is many releases behind the current one. |
| `LEGACY_BUILDER` | Built with an old site builder. |
| `HAND_BUILT` | Pages are written by hand, with no content system. |
| `HEAVY_PAGE_BUILDER` | A heavy page builder slows the site down. |
| `NO_VIEWPORT_TAG` | The page has no viewport tag, so phones show a desktop layout. |
| `NO_TAP_TO_CALL` | The phone number is not tappable on a phone. |
| `BROKEN_IMAGES` | Images fail to load. |
| `BROKEN_LINKS` | Menu or page links lead nowhere. |
| `LOW_SEO_SCORE` | The SEO score is low. Weak on its own. |

Record one signal per finding, with the URL, the date and the number or the quote that proves it.
