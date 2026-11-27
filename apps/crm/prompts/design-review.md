# Design and copy review: what a visitor sees

This research type is your judgement, and since 26 Nov 2026 every signal it records is confirmed on creation. The evidence must therefore let a writer or verifier check your claim in seconds.

## Screenshots

1. Run `mkdir -p /workspace/evidence`.
2. `playwright-cli open <the site>`.
3. `playwright-cli resize 390 844` and `playwright-cli screenshot --filename=/workspace/evidence/phone-390x844.png`.
4. `playwright-cli resize 1366 900` and `playwright-cli screenshot --filename=/workspace/evidence/desktop-1366x900.png`.
5. Read both PNGs with your read tool and look at them. A screenshot name is not evidence until you have looked at
   the image.
6. `playwright-cli close`.

Never use `show` or `attach`.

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
| `BANNER_CUT_OFF` | The banner or headline is cut off on a phone. |
| `TEXT_TOO_SMALL` | Text is too small to read on a phone. |
| `DATED_DESIGN` | The design looks old; say what looks old. |
| `BAD_COPY` | The wording is unclear or wrong. |
| `NO_CLEAR_CTA` | No clear next step for a visitor. |

## The evidence line

Say exactly what looks wrong, in measurable terms and in plain words. For example: "the banner is 444 px wide on a
390 px screen, so the right side is cut off" or "the body text is 11 px on a 390 px screen". Use the phone
screenshot as `evidenceFile` for a phone finding and the desktop screenshot for a desktop finding.

Do not record a design signal when the site does not load; the Profile or Technical type covers that.
