# Design and copy review: what a visitor sees

This research type is your judgement, and since 26 Nov 2026 every signal it records is confirmed on creation. The
evidence must therefore let a writer or verifier check your claim in seconds. `HORIZONTAL_SCROLL` is measured, not
judged.

## Capture phone and desktop

Run one helper call for both views and their measurements:

1. `crm-design-capture <the site>`
   It runs the phone session (390×844 mobile config) and the desktop session (1366×900), writes
   `/workspace/shared/design.json`, `/workspace/shared/shots/phone-390x844.png`,
   `/workspace/shared/shots/desktop-1366x900.png` and their `.view.jpg` copies, and closes the browser.
2. Read `/workspace/shared/design.json`, `/workspace/shared/shots/phone-390x844.view.jpg` and
   `/workspace/shared/shots/desktop-1366x900.view.jpg` in one step. A screenshot name is not evidence until you have
   looked at the image.
3. Copy both full PNGs to `/workspace/evidence/` before recording and attaching signals:
   `mkdir -p /workspace/evidence && cp /workspace/shared/shots/phone-390x844.png /workspace/shared/shots/desktop-1366x900.png /workspace/evidence/`

`design.json` already holds the numbers the codes below ask for, measured in phone emulation and at 1366×900:

- `phone.innerWidth` and `phone.scrollWidth`: `HORIZONTAL_SCROLL`; `phone.overflowElements` names what sticks out.
- `phone.viewport`, `phone.bodyFontSizePx` and `phone.effectiveBodyFontSizePx`: `TEXT_TOO_SMALL`.
- `phone.contacts`, each with `screens`: `CONTACT_BELOW_FOLD`.
- `phone.firstTwoScreensControls`: `VAGUE_BUTTONS`.
- `desktop.mainContentWidth`: `FIXED_WIDTH_LAYOUT`.
- `desktop.largestImages`, natural against displayed size: `LOW_RES_IMAGES`.

Use these numbers. Open a session of your own only for something `design.json` does not hold.

### Fallback (missing helper or helper error)

Run a session by hand for each view that `crm-design-capture` did not give you:

- the helper is missing (`command not found`), fails, times out or prints nothing: both views;
- `design.json` shows `error` or `blocked` for `phone` or `desktop`: that view;
- a view's screenshot is missing from `/workspace/shared/shots/`: that view.

Redo only those views with the steps below, and keep what `design.json` gives you for the other one. A view that is
still blocked by hand gets no design signal; say in the report what you saw.

**Phone session** (close any desktop session first):
1. Run `mkdir -p /workspace/evidence`.
2. `timeout 120 playwright-cli close` when a session is already open.
3. `timeout 120 playwright-cli open <the site> --config=/opt/crm/playwright-cli.mobile.config.json`
4. `timeout 120 playwright-cli screenshot --filename=/workspace/evidence/phone-390x844.png`
5. Measure what you are about to claim, in the same session:
   `timeout 120 playwright-cli eval "JSON.stringify({innerWidth, scrollWidth: document.documentElement.scrollWidth, viewport: document.querySelector('meta[name=viewport]')?.content ?? null})"`
   and, for text size, the computed font size of the body text.
6. `timeout 120 playwright-cli close`

The config sets a 390×844 viewport, `deviceScaleFactor` 3, `isMobile`, `hasTouch`, an iPhone Safari user agent and
the locale `en-US`. A desktop window resized to 390 px is not phone evidence: it is a narrow desktop page.

**Desktop session:**
1. `timeout 120 playwright-cli open <the site>`
2. `timeout 120 playwright-cli resize 1366 900`
3. `timeout 120 playwright-cli screenshot --filename=/workspace/evidence/desktop-1366x900.png`
4. `timeout 120 playwright-cli close`

Make a `.view.jpg` copy of each screenshot you took with `convert`, and read the copies in one step (the `.png` when
`convert` fails). Never use `show` or `attach`.

## Attaching them

A screenshot is evidence for the signals it shows, so attach it to each of them. For every finding:

1. Record the signal with `twenty_add_signal`, and put the file name in its `evidenceFile`.
2. Attach the file with `twenty_upload_evidence`: `{"name": "phone-390x844.png", "signalCode": "PHONE_LAYOUT_BROKEN"}`.

The tool needs the signal to exist already, so record it first. One phone screenshot attached to three phone findings
is three calls with the same name. A name already attached to that signal is skipped, and a file that is not in
`/workspace/evidence` is refused — save the screenshot before attaching it.

A screenshot that proves no single finding goes in `evidenceFiles` instead, and is attached to this row after you
finish; leave `evidenceFiles` empty when both screenshots belong to signals.

## Signals (all confirmed on creation)

| Code | Meaning |
|---|---|
| `PHONE_LAYOUT_BROKEN` | The page is unusable on a phone; judged from the screenshot. |
| `HORIZONTAL_SCROLL` | Measured in phone emulation: the page is wider than the screen, with real content off-screen. |
| `BANNER_CUT_OFF` | The banner or headline is cut off on a phone. |
| `TEXT_TOO_SMALL` | Text is too small to read on a phone. |
| `DATED_DESIGN` | The design looks old; say what looks old. |
| `BAD_COPY` | The wording is unclear or wrong. |
| `NO_CLEAR_CTA` | No clear next step for a visitor. |
| `CONTACT_BELOW_FOLD` | On the phone screenshot's first screen there is no phone number, call button or quote button. |
| `VAGUE_BUTTONS` | The main buttons say things like "Learn more" and none says what happens next. |
| `FIXED_WIDTH_LAYOUT` | The desktop layout is a narrow fixed-width column with wide empty margins. |
| `NO_REAL_PHOTOS` | No photos of the actual shop, team, rugs or work: only stock or decorative images. |
| `LOW_RES_IMAGES` | The main images are visibly low resolution or tiny on a modern screen. |
| `REAL_PHOTOS` | A strength: real photos of the shop, team, rugs or work. |

## What each code means

- `PHONE_LAYOUT_BROKEN`: a visitor cannot read a section or reach a control at all. Not: a chat widget or a cookie
  banner covering some text, one mis-sized section, a colour band, or a small overflow.
- `HORIZONTAL_SCROLL`: in phone emulation `document.documentElement.scrollWidth` is larger than `innerWidth` and
  real content sits off-screen. Give both numbers.
- `BANNER_CUT_OFF`: the banner's text or headline is cut off on the phone, so a visitor cannot read it. Not: a photo
  cropped by `background-size: cover`, and not a headline that wraps onto two lines.
- `TEXT_TOO_SMALL`: body text under about 12 px effective size on the phone. Give the computed size and the
  effective size. Not: text inside an image, not 12 px or more, and not a page without a viewport tag measured in a
  desktop window.
- `NO_CLEAR_CTA`: a visitor finds no next step: no call, contact, visit or shop button near the top or at the end of
  a page. Not when a working call or contact button is visible near the top.
- `CONTACT_BELOW_FOLD`: judged on `phone-390x844.png`, the first screen only. Measure how far down the first phone
  number or contact button is:

  `timeout 120 playwright-cli eval "JSON.stringify([...document.querySelectorAll('a[href^=tel], a[href*=contact], button, a')].filter(e => /call|phone|contact|quote|book|\\(\\d{3}\\)|\\d{3}[-. ]\\d{3}[-. ]\\d{4}/i.test(e.textContent + e.getAttribute('href'))).slice(0, 5).map(e => ({text: e.textContent.trim().slice(0, 40), top: Math.round(e.getBoundingClientRect().top + scrollY)})))"`

  `crm-design-capture` already ran it: use `phone.contacts` in `design.json`. Run it yourself only in the fallback
  phone session. Give that position in screens, as the top ÷ 844 rounded to one decimal, for example
  "the first phone number is 2.6 screens down, in the footer". A number in a menu that opens from the first screen
  counts as visible: do not record it then.
  - It may stand next to `NO_TAP_TO_CALL`: one is where the number is, the other whether it can be tapped.
  - It overlaps with `NO_CLEAR_CTA`. Record `CONTACT_BELOW_FOLD` when the screenshot shows it. Keep `NO_CLEAR_CTA`
    for a site with no next step anywhere.
- `VAGUE_BUTTONS`: quote the texts of the main buttons on the home page. Not when any of them says "Call", "Get a
  quote", "Book", "Visit" or names the service.
- `FIXED_WIDTH_LAYOUT`: on `desktop-1366x900.png` the content sits in a column about 1000 px wide or less, with empty
  side margins. Give the measured width of the main container. An objective sign of an older design, separate from
  `DATED_DESIGN`.
- `NO_REAL_PHOTOS`: every photo a visitor sees is stock or decorative. Name the images, and say why they look like
  stock: a watermark, people in generic poses, the same image found on a stock site. Not when even one photo shows the
  shop, the team, the rugs or the work. Then record `REAL_PHOTOS` instead.
- `LOW_RES_IMAGES`: the main images are blurred or pixelated on the screenshots. Give the image's natural size against
  its displayed size, for example "hero.jpg is 480×320, shown 1366 wide".
- `REAL_PHOTOS`: a strength. Name two or three of the real photos and what they show. Record it whenever it is true,
  even with problems elsewhere: a message uses it to set up the problem honestly.
- `DATED_DESIGN`: once per site, with every symptom in one evidence line, for example "1990s look: centred body
  text, 12 px Arial, a tiled background, a visitor counter". Not: one old-looking element, and not a modern template
  with old photos.
- `BAD_COPY`: the wording a visitor sees is unclear or wrong. Not sample or filler text: that is CONTENT's
  `PLACEHOLDER_TEXT`, and the same fact is never both codes.

## A page without a viewport tag

With the phone config a page without a viewport tag lays out at 980 px and the phone scales it down. The missing tag
is TECHNICAL's `NO_VIEWPORT_TAG`; the tiny text on the phone is this type's separate finding, `TEXT_TOO_SMALL`, so
the one-fact rule does not skip it.

Nothing is cut off and nothing scrolls sideways on such a page, so never record `PHONE_LAYOUT_BROKEN` or
`BANNER_CUT_OFF` for it. Give the numbers: computed font size × 390 ÷ `innerWidth`. For example 16 px × 390 ÷ 980
≈ 6.4 px effective size, which nobody can read on a phone.

Exception: when `document.documentElement.scrollWidth` is still larger than `innerWidth` in phone emulation (the
page lays out wider than 980 px), it does scroll sideways. Record `HORIZONTAL_SCROLL` with both numbers.

## The evidence line

Say exactly what looks wrong, in measurable terms and in plain words. For example: "the banner is 444 px wide on a
390 px screen, so the right side is cut off" or "the body text is 11 px on a 390 px screen". Use the phone
screenshot as `evidenceFile` for a phone finding and the desktop screenshot for a desktop finding.

Do not record a design signal when the site does not load; the Profile or Technical type covers that.
