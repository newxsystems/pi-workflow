# Design and copy review: what a visitor sees

This research type is your judgement, and since 26 Nov 2026 every signal it records is confirmed on creation. The
evidence must therefore let a writer or verifier check your claim in seconds. `HORIZONTAL_SCROLL` is measured, not
judged.

## The phone session

Phones need real phone emulation. Close any desktop session first, then use the phone config:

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

## The desktop session

1. `timeout 120 playwright-cli open <the site>`
2. `timeout 120 playwright-cli resize 1366 900`
3. `timeout 120 playwright-cli screenshot --filename=/workspace/evidence/desktop-1366x900.png`
4. `timeout 120 playwright-cli close`

Read both PNGs with your read tool and look at them. A screenshot name is not evidence until you have looked at the
image. Never use `show` or `attach`.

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
