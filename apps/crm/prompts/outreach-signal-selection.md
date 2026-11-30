# Choosing the signals a message uses

The research agents found and confirmed every signal in `task.signals`; each one is valid. Your job is to choose
which of them a message uses and how far each claim may go. Choose before you write a word, then record the choice.

## The outreach weight

Each signal carries `weight`, from the CRM's research rules (`task.rulesVersion`). It ranks how well that signal can
open a message on its own for a business it applies to. It is ordinal: never add weights, never average them, and
never take it from the lead's score or from how bad the finding sounds. `task.signals` is already sorted strongest
first, ties in rules-file order.

| Weight | Meaning |
|---:|---|
| 4 | The definition establishes a specific obstacle or discrepancy in something a customer is trying to do. |
| 3 | The owner recognises the observation and sees why it matters with little inference. |
| 2 | Whether it matters depends on where it occurs, what it affects or how the business works. |
| 1 | Technical, subjective or indirect; a weak opener on its own. |
| 0 | Never opens a message and never supports one. It keeps its job elsewhere in the CRM. |

`supportOnly: true` (`CERT_ERROR`) may support another signal but never opens a message. A code whose `definition`
says "unknown code" is never used.

## The procedure

1. **Stop codes.** If `PERMANENTLY_CLOSED`, `NOT_OUR_BUSINESS`, `CHAIN_OR_FRANCHISE` or `OUTSIDE_MARKET` is in
   `task.signals`, write nothing: `selectionStatus` `STOPPED`, `refuseReason` naming the code.
2. **Candidates.** A signal may open the message only when its weight is 1 or more, it is not support-only, and its
   evidence carries the exact claim you would make, within the limits of its `definition`. When the evidence falls
   short, leave that signal out and say why in `decisionLog`. Free text in `task.research` never adds a code.
3. **The primary.** Take the highest-weight candidate. On a tie, prefer the one that has a verified pair below;
   after that, the one listed first. If none is left: `selectionStatus` `NO_ELIGIBLE_OPENER`, empty `body`, and
   `refuseReason` plus `decisionLog` giving every exclusion.
4. **At most one support.** One primary, and at most one body-support signal from the pairs below. A primary alone is
   a good message. Never lower the primary's weight, or pick a weaker primary, to make a pair possible.

## The pairs: the only allowed body support

Attach a support only when one of these rules fits and **every** check is YES from the evidence text. Mark each check
YES, NO or UNKNOWN in `decisionLog`, quoting the evidence or naming the research row it comes from. Missing evidence
is UNKNOWN, and UNKNOWN means no support. A contact route the evidence does not mention is not proven absent.

| Rule · primary → support | Checks, all YES | The customer action |
|---|---|---|
| R1 · `HOURS_MISMATCH` (4) → `NO_TAP_TO_CALL` (3) | 1. The business has a physical location. 2. Site and listing give different hours for the same location and day, both quoted with their source. 3. The evidence shows the shop's own number is not tappable on the page that shows those hours, header or footer included, at phone width. | Calling to confirm the hours before a visit. |
| R2 · `NO_ITEM_PAGES` (2) → `NO_CLEAR_CTA` (2) | 1. A rug showroom or retailer shows individual rugs on a named collection page. 2. Those rugs have no pages of their own. 3. The evidence for that collection page states there is no inquiry form, email link, phone number and price or inquiry button. | Asking about one particular rug. |
| R3 · `NO_TAP_TO_CALL` (3) → `CATALOG_NO_CHECKOUT` (2) | 1. A rug showroom or retailer has a named catalog page. 2. The evidence records no checkout and no price request there. 3. The contact routes on that page were checked and the shop's phone number is the only one. 4. The evidence shows that number is not tappable there, at phone width. | Calling about a price seen in the catalog. |

A number seen as untappable on a different page proves nothing for R1. An untappable number can still be dialled by
hand: say the call takes more effort, never that customers cannot call.

`relationship` is one factual sentence that ties both observations to that customer action, and nothing more. With
no support it is empty, and so are `supportSignal` and `supportFact`.

## Claim limits by code

- `SITE_DOWN` (4): use the date and the error observed in the check, nothing broader.
- `PHONE_LAYOUT_BROKEN` (4): only when the evidence shows that specific page is unusable on a phone. A blank space
  under a banner, on a page whose menu still works, is not enough on its own: leave it out as a primary.
- `HOURS_MISMATCH` (4): quote both sets of hours and where each comes from.
- `NO_TAP_TO_CALL` (3): the number cannot be tapped; it can still be dialled by hand.
- `NO_BEFORE_AFTER` (3): only for cleaning or repair work.
- `PLACEHOLDER_TEXT` (3): quote the exact sample text and name the public page. Never say how the owner feels about it.
- `NO_WEBSITE` (2): customers may still find them on Google or social media; never claim they cannot be found.
- `CATALOG_NO_CHECKOUT` (2): the catalog may support sales by phone or in person; never claim it loses sales.
- `NO_ITEM_PAGES` (2): a customer cannot link to one rug, but can still ask about it another way.
- `BROKEN_IMAGES`, `BROKEN_LINKS` (2): name the image or link affected; the code alone does not say it matters.
- `SLOW_MOBILE` (2): only under 50 on mobile PageSpeed, with the score.
- `NO_CREDENTIALS` (1): ask about certifications; never claim they have none.
- `DATED_DESIGN` (1): say what looks old.
- Every other code: no further than its `definition`.

## What the message may offer

`readyToOffer` lists extra findings the message may offer to send, each as `CODE: the item`. An offer qualifies only
when the signal is confirmed, it concerns the same customer action as the message, it is not the body's support
finding, it stays inside the claim limits, and its evidence names a screenshot or file that shows that finding and
that file is in `task.evidenceNames`. A file name alone, without the evidence saying what it shows, does not qualify.
Count one defect once, under one code. Offer only what is listed, in the quantity listed: "two more things" needs two
entries. With none, leave it empty and offer nothing extra.

## Later messages

`task.history` lists each earlier message's `signalUsed` (primary first) and the brief it was written from. A later
message follows the same procedure on the signals that are left, and tries a combination not used before: a new
primary first, otherwise the same primary with a different verified support. Never repeat a primary-and-support
combination that was already used. When nothing new qualifies, refuse with `NO_ELIGIBLE_OPENER` rather than repeat
an angle.

## Recording the choice

- `selectionStatus` — `SELECTED`, `STOPPED` or `NO_ELIGIBLE_OPENER`.
- `primarySignal`, `factUsed` — the opening code, and its observation in one sentence as the evidence states it.
- `supportSignal`, `supportFact` — the support code and observation, or empty strings.
- `relationship` — see above.
- `readyToOffer` — see above.
- `decisionLog` — why this primary over the others with equal or higher weight; for each pair rule you tested, every
  check with YES, NO or UNKNOWN and its source; every signal left out, and why.
