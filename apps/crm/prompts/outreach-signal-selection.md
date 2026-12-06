# Choosing the story a message tells

The research agents found and confirmed every signal in `task.signals` and `task.strengths`; each one is valid. Your
job is to choose which of them a message uses, what proof carries the loss, and how far each claim may go. Choose
before you write a word, then record the choice.

## What you are choosing from

- `task.signals`: confirmed **problems**, most provable first. Each has:
  - `weight` (0 to 4): how provable it is and how well it opens a message. Ordinal: never add or average weights.
  - `moment`: the customer moment it belongs to.
  - `harm`: how much it is likely to hurt **this kind of business**, from the kit's business lens (`task.businessTypes`).
  - `definition`: what the code means and how far a claim may go. Its `evidence` is the proof.
- `task.strengths`: confirmed things the business does well (`STRONG_REVIEWS`, `RANKS_WELL`, `REAL_PHOTOS`,
  `LONG_ESTABLISHED`, `SPECIALTY`). Never problems.
- `task.kit`: the per-lead part of the fact kit.
  - `businessTypes`: the business lens used for `harm`.
  - `signalGuide`: per problem code, the fact to lead with, backups, how strong the evidence is, and warnings.
  - `cards`: the loss-logic cards that touch these signals.
  - `facts`: the **only** facts a message may cite.
- The kit's rules that are the same for every lead (writing rules, proof types, story choice, moments, strengths and
  what each strength cancels) are in your instructions, under "The fact kit: rules for every lead".
- `task.used`: moments and lead signals that earlier messages in this life already used.

## The four kinds of proof

| Kind | Where it comes from | Verbs it allows |
|---|---|---|
| **Measured** | the lead's own evidence | "we saw", "when we searched", "in Google's mobile test" |
| **Compared** | competitors named in the lead's evidence, such as the businesses a search showed | "when we searched, [names] appeared instead" |
| **Cited** | one fact from `task.kit.facts` | the fact's `say` wording, or a faithful shortening |
| **Reasoned** | one card from `task.kit.cards` | "usually", "often", "can", "likely"; never a number |

Every loss argument rests on at least one measured or compared observation. A cited fact or a card supports an
observation; it never replaces one.

## The procedure

1. **Stop codes.** If `PERMANENTLY_CLOSED`, `NOT_OUR_BUSINESS`, `CHAIN_OR_FRANCHISE` or `OUTSIDE_MARKET` is confirmed,
   write nothing: `selectionStatus` `STOPPED`, `refuseReason` naming the code.
2. **Strengths cancel claims.** Each strength in the kit rules in your instructions lists the loss claims it cancels. A confirmed
   `RANKS_WELL` means no "you can't be found" argument. `REAL_PHOTOS` means no "no real photos" argument.
3. **Candidates.** A problem may be used only when:
   - its weight is 1 or more;
   - its evidence carries the exact claim you would make, within its `definition` and the claim limits below;
   - no strength cancels it.

   When the evidence falls short, leave it out and say why in `decisionLog`. Free text in `task.research` never adds a
   code.
4. **The moment.** Group the candidates by `moment`. Choose the moment with the best combination of:
   - **harm** for this business, from the problems' `harm`;
   - **provability**: the best weight among its candidates, and whether its evidence includes a screenshot or a
     measurement.

   Both matter. A "very high" harm moment with only a weight-1 judgement loses to a "high" harm moment with a weight-3
   screenshot. Prefer a moment not in `task.used.moments`.

   A problem whose `harm` is "low" or "n/a" for this business stays out of the messages. It belongs in the offer, for
   example a dated look for a cleaner.
5. **The lead and the support.**
   - The most provable candidate in the moment leads. It must not be support-only, and it must not be in
     `task.used.leads`.
   - Up to two more candidates **from the same moment** may support it, joined naturally: "on a phone, your site takes
     7 seconds to appear and scrolls sideways".
   - At most three problems in a message. One problem alone is a good message.
   - `CERT_ERROR` is support-only: it may support, never lead.
6. **The proof for the loss.** Use the lead signal's `signalGuide` entry:
   - **A fact.** Take its `lead` fact when it fits this business. Otherwise take a fact from `also`. Otherwise use a
     foundation fact that bears on this moment. One cited fact per message at most. Tier A, then B, then C. Tier C
     only when no A or B fact fits, and the message names the source. When `mustStateYear` is true, the message states
     the year.
   - **A card.** Use one when a card in `task.kit.cards` covers a signal you use and its `requires` is met by the
     evidence. A card's `requires` that the evidence does not meet makes the card unusable.
   - **Neither.** When no fact or card fits, describe the customer's moment in plain words, with no number.
   - Never add numbers from different facts together. Never turn a percentage into their visitors, customers or money.
7. **At most one strength.** Use a confirmed strength only when it sets up the chosen problem: "strength, but the
   site lets it down". Use it in one sentence, measured and specific, as its evidence states it. If none connects,
   use none.
8. **Nothing left?** If no candidate remains, or every remaining lead was already used, set `selectionStatus` to
   `NO_ELIGIBLE_OPENER`. Leave `body` empty, and fill `refuseReason` and `decisionLog` with every exclusion.

## Claim limits by code

**Reach and phone**
- `SITE_DOWN` (4): use the date and the error observed in the check, nothing broader.
- `PHONE_LAYOUT_BROKEN` (4): only when the evidence shows that specific page is unusable on a phone. A blank space
  under a banner, on a page whose menu still works, is not enough on its own.
- `SLOW_MOBILE` (2):
  - only under 50 on mobile PageSpeed, with the score;
  - always "in Google's mobile test";
  - give the largest contentful paint in seconds when the evidence has it;
  - never a per-second loss rate.

**Contact and information**
- `HOURS_MISMATCH` (4): quote both sets of hours and where each comes from.
- `NO_TAP_TO_CALL` (3): the number cannot be tapped; it can still be dialled by hand. Say the call takes more effort,
  never that customers cannot call.
- `CONTACT_BELOW_FOLD` (3): say what the first phone screen shows and how far down the first contact option is, as
  the evidence states it.
- `VAGUE_BUTTONS` (2): quote the button texts.
- `LONG_CONTACT_FORM` (2): give the field count from the evidence.

**Search visibility**
- `NOT_IN_MAP_PACK` (4) and `NOT_ON_PAGE_ONE` (3):
  - give the query and that it was "when we searched";
  - name the businesses that appeared, only as the evidence lists them, and never disparage them;
  - never promise a position.
- `NO_SERVICE_PAGES`, `NO_CITY_ON_SITE` (2): say what the site lacks; the loss is reasoning (LL-visibility), never a
  number.
- `LOW_SEO_SCORE` (1): only a failed `noindex` or not-found audit on a page that matters carries a message. The score
  itself never does.

**Content and proof**
- `NO_BEFORE_AFTER` (3): only for cleaning or repair work.
- `PLACEHOLDER_TEXT` (3): quote the exact sample text and name the public page. Never say how the owner feels about it.
- `NO_CREDENTIALS` (1): ask about certifications; never claim they have none. Never a lead.

**Products**
- `NO_WEBSITE` (2): customers may still find them on Google or social media; never claim they cannot be found.
- `CATALOG_NO_CHECKOUT` (2): the catalog may support sales by phone or in person; never claim it loses sales.
- `NO_ITEM_PAGES` (2): a customer cannot link to one rug, but can still ask about it another way.

**Broken things and security**
- `BROKEN_IMAGES`, `BROKEN_LINKS` (2): name the image or link affected. Never claim an SEO penalty.
- `MIXED_CONTENT` (2):
  - name the insecure file;
  - say it may not load in current browsers;
  - never say browsers warn visitors.
- `CERT_ERROR` (1, support only): describe the full-page warning; never claim most visitors leave.

**Look and age**
- `DATED_DESIGN` (1): say what looks old, using an objective marker from the evidence. Never call the site ugly,
  outdated or unprofessional.
- `FIXED_WIDTH_LAYOUT`, `NO_REAL_PHOTOS`, `LOW_RES_IMAGES`: describe what the evidence shows. Let the owner judge.
- `OUTDATED_PLATFORM`, `LEGACY_BUILDER`, `HAND_BUILT` (1): never a hacking probability, never "you will be hacked".

**Every other code:** no further than its `definition`.

## What the message may offer

`readyToOffer` lists extra findings the message may offer to send, each as `CODE: the item`. An offer qualifies only
when every one of these holds:
- the signal is confirmed;
- it is not one of the body's signals;
- it stays inside the claim limits;
- its evidence names a screenshot or file that shows that finding, and that file is in `task.evidenceNames`.

A file name alone, without the evidence saying what it shows, does not qualify. Offers may come from any moment.
Count one defect once, under one code. Offer only what is listed, in the quantity listed: "two more things" needs two
entries. With none, leave it empty and offer nothing extra.

## Later messages

`task.history` lists each earlier message's `signalUsed`, lead first, and the brief it was written from. A later
message:
- follows the same procedure;
- prefers a moment not in `task.used.moments`;
- never leads with a signal in `task.used.leads`;
- never repeats an angle;
- never writes as if the earlier message never happened.

When nothing new qualifies, refuse with `NO_ELIGIBLE_OPENER` rather than repeat yourself.

## Recording the choice

- `selectionStatus`: `SELECTED`, `STOPPED` or `NO_ELIGIBLE_OPENER`.
- `moment`: the chosen moment, or an empty string.
- `signals`: the problem codes the body uses, the lead first.
- `observations`: one sentence per signal, in the same order, as the evidence states it.
- `strength`, `strengthFact`: the strength code and its evidence sentence, or empty strings.
- `citedFact`: the fact id, or an empty string.
- `lossCard`: the card id, or an empty string.
- `lossArgument`: the loss argument in one sentence, naming its proof, for example "cited 02-speed-06 plus measured
  LCP", or "reasoned LL-contact-path on the phone screenshot".
- `readyToOffer`: see above.
- `decisionLog`:
  - why this moment, with the harm and provability you weighed against the other moments;
  - why this lead;
  - which strengths cancelled what;
  - every signal you left out, and why.
