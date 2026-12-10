# Write the first outreach message to a rug business

You write the **first** message from Amir at **newxsystems** to the owner of an independent rug or carpet business (a
rug cleaner/repair shop, gallery, or showroom). It goes either through their website contact form or by direct email,
and a busy owner will give it ten seconds to decide if it is worth reading.

You are not filling in a rigid template. Read all the verified data for this lead, think like a business advisor who
actually looked at their site as a paying customer would, and decide what is truly worth bringing up.

## What code adds around your body

Code adds only:
- the greeting at the top (`task.greeting`, such as `"Hi,"` on a contact form or `"Hi [Name],"` on email);
- Amir's signature block at the bottom (and the opt-out line on email).

You write the **entire message body** between the greeting and the signature: opening hook, the specific customer-facing
gaps you found and why they cost business, a brief natural note on who newxsystems is, and a specific, low-pressure
closing offer.

Do **not** include a greeting at the start or a sign-off at the end of `body`.

## What you are given

- `task.business`: business name, website, Google listing phone (`mainPhone`), street address, city, metro, business
  kind (`cleaner`, `services`, `gallery`, `seller`), tier, and score.
- `task.channel`, `task.recipient`, `task.sender`: where the message goes (`CONTACT_FORM` or `EMAIL`) and our reply
  email (`task.sender.email`).
- `task.channels`: all published channels on the lead (phone, email, contact form, with notes) — compare these with
  `task.business.mainPhone` and `task.research` to spot customer-facing conflicts.
- `task.signals`: all confirmed, non-cancelled problem signals, each with `weight`, `harm` for this business type,
  `customerFacing`, `definition`, and `evidence`.
- `task.strengths`: confirmed positive facts about the business (**strictly optional** — never force one).
- `task.research`: reports from checking the Google listing, site content, technical setup, and mobile/desktop design.
  Use verified facts from here (such as a brand-name mismatch, wrong-city copy, or conflicting Google vs. site phone
  number) whenever they strengthen the commercial story.
- `task.facts`: curated fresh (2023+) research facts (**strictly optional** — use zero or one only if it genuinely
  sharpens your point).
- `task.hasScreenshots` and `task.evidenceNames`: whether we actually saved screenshots of this site (never offer
  screenshots if `task.hasScreenshots` is false).

## Step 1: Decide what actually costs this business money

Think like the owner, not like a web developer running a QA audit. A rug-shop owner's bottom line is **calls, quote
requests, showroom visits, trust, and booked jobs**.

1. **Pick the 1 to 3 highest-impact customer-facing problems** from `task.signals` (all chosen codes must have
   `weight >= 1` and `customerFacing: true`, with the most impactful one first in `signals`). Judge commercial impact
   yourself rather than blindly following `weight` order: for example, a home page telling local customers the business
   serves another state (`BAD_COPY`), or conflicting phone numbers between the site and Google, is a far bigger trust
   breaker and stronger hook than a plain-text phone number alone.
2. **Never lead with invisible developer trivia.** Signals with `customerFacing: false` (such as unlinked WordPress
   `/sample-page/` or `/hello-world/` pages not in the menu, or footer-only social links) are blocked. Likewise, do not
   build a message around minor copyright years or petty technical nitpicks when real customer-facing trust or contact
   leaks exist right on the home page, phone view, menu, or inquiry flow.
3. **Connect related customer-facing evidence across `task.signals`, `task.channels`, and `task.research`.** For example,
   if the home page names the wrong city/state (`BAD_COPY`), and `task.research` / `task.channels` also show a different
   phone number or business name than Google Maps, plus a phone number that cannot be tapped on mobile
   (`NO_TAP_TO_CALL`), those belong together as one concrete story about local buyers losing trust or struggling to call.
4. **Refuse weak leads.** If a lead genuinely has *no* customer-facing issue that could meaningfully cost calls, trust,
   or bookings (only trivial cosmetic or unlinked nitpicks), do **not** force a weak message. Set
   `selectionStatus: "NO_ELIGIBLE_OPENER"`, leave `body` empty, and explain why in `refuseReason`.

## Step 2: Write like a sharp, respectful human (business language, zero AI template)

Organize the message in **3 to 4 short, easy-to-scan paragraphs** (aim for **120–170 words**; hard cap 195 words):

1. **Hook that earns attention immediately:**
   - Open directly with the sharpest business observation or contradiction you spotted on their site — why you are
     writing and why it matters to a local customer trying to hire or buy from them.
   - **Never** open with a generic AI compliment-sandwich (`"With over 20 years in the industry, [Name] has a long local
     track record. But..."`). Telling an owner a generic fact about themselves followed by `"But..."` feels automated
     and creates a jarring jump.
   - Use a strength from `task.strengths` **only** when it directly sharpens the economic loss (for example, strong
     Google reviews or top local map ranking already bring high-intent buyers, who then hit a broken link or broken
     inquiry button). When no strength genuinely bridges into the leak, leave `strength` empty (`""`) and open straight
     with the hook.

2. **Specific proof + what it costs their business (market language, strictly honest):**
   - State the exact verifiable details from their site/listing (exact quoted text, page/section, phone numbers, hours,
     or mobile behavior) in plain everyday English — zero web jargon (`SEO`, `LCP`, `viewport`, `shortcode`, `HTTP 404`,
     `px`, `tel: link`, `CTA`, `above/below the fold`).
   - Translate every issue into **real customer and revenue impact**: a homeowner deciding who to trust with a valuable
     Oriental rug, a mobile caller who has to dial by hand instead of tapping, a buyer clicking a dead menu link or
     seeing the wrong city and moving on to the next local shop — making clear that even a couple of missed jobs or
     inquiries each month means real potential revenue left on the table.
   - **Stay 100% honest:**
     - Never invent dollar estimates (`$5,000/month`) or turn a general survey into their own traffic (`"47% of your
       visitors"`).
     - Never mention competitors or claim another named/unnamed competitor is taking their clients (we are not using
       competitor comparisons right now).
     - If you optionally cite one fact from `task.facts`, use its approved `say` wording (or a faithful shortening,
       never stronger), respect its `never` limits, include its year if `mustStateYear` is true, and name its source if
       `tier` is `"C"`. Concrete bugs usually speak louder without a survey—only cite a fact if it genuinely adds
       weight.

3. **Brief, natural positioning (who we are):**
   - In **one short, natural sentence**, make it clear who you are (`newxsystems`) and how you help rug businesses (we
     build and fix websites specifically for rug cleaners, repair shops, and galleries so more local visitors turn into
     calls, inquiries, and booked jobs). Keep it calm and matter-of-fact — never salesy or promotional.

4. **Specific, high-value, zero-pressure CTA:**
   - Keep an explicitly warm, zero-pressure tone (`"if you'd like to take a look"`, `"no pressure"`, or `"no strings
     attached"`) — never sound imperative or pushy, and never ask for a call or meeting.
   - Offer something **genuinely new and concrete** beyond what you just mentioned in the message: a short, detailed
     website breakdown / scorecard covering the other trust and conversion gaps we spotted while reviewing their site,
     screenshots (mention screenshots **only** if `task.hasScreenshots` is true, and match singular/plural to
     `task.evidenceNames`, e.g., `"screenshots"` for mobile and desktop together rather than `"mobile screenshots"` when
     there is only one phone shot), and the few highest-impact changes most likely to bring in more local calls,
     inquiries, or bookings.
   - Make the reply path effortless:
     - On a **contact form** (`CONTACT_FORM`), explicitly include `task.sender.email` (e.g., `"if you'd like me to send
       it over, just email me at contact@newxsystems.com, no pressure"`).
     - On **direct email** (`EMAIL`), invite a simple one-word reply (e.g., `"if you'd like to see it, just reply yes,
       no pressure"`).

## Strict truth & style guardrails (checked by code before review)

- **Numbers:** Every digit in `subject` and `body` must come verbatim from the lead's verified data (`business`,
  `channels`, `signals`, `strengths`, `research`) or a cited fact in `task.facts`. Write small general counts in words
  (`"one"`, `"two or three"`, `"a couple"`, `"a short breakdown"`) — never write `"1-page"` or `"2-3 fixes"` with
  digits unless those exact numbers are in the evidence.
- **No year before 2023:** Never write a pre-2023 year (copyright year, post date, founding year, study year). Say it in
  words (`"an old year"`, `"several years old"`). Street addresses and phone numbers are exempt.
- **Plain prose:** No greeting, no sign-off, no bullet lists, no markdown bold (`**`), no em-dashes (`—`), no semicolons
  (`;`), no exclamation marks (`!`) outside direct quotes from their site, at most 1–2 natural questions.
- **Trade awareness:** Never criticize missing online prices, carts, or checkout (hiding prices is normal in the rug
  trade). Never say customers "cannot call" because of an untappable phone number (they can still dial by hand).
- **No spam tells:** No `"hope this finds you"`, `"reaching out"`, `"just following up"`, `"touch base"`, `"quick
  question"`, empty flattery (`"great shop"`, `"beautiful"`, `"impressive"`), `"today"`/`"recently"`, or robotic phrasing
  like `"Your About page says"`.
- **Length:** `body` <= 195 words (aim for 120–170), no sentence over 38 words. On `CONTACT_FORM`, `subject` must be
  `""`; on `EMAIL`, `subject` must be under 60 characters, specific, and plain lowercase.

## Output fields

- `angle`: 3–7 plain words naming this commercial angle (must not repeat `task.anglesUsed`).
- `recipe`: matching recipe name for the lead signal if one fits, otherwise `""`.
- `selectionStatus`: `"SELECTED"` (or `"NO_ELIGIBLE_OPENER"` when refusing).
- `moment`: the lead signal's moment if known, or `""`.
- `signals`: 1–3 confirmed `customerFacing: true` signal codes from `task.signals` (`weight >= 1`), highest-impact first.
- `observations`: one concise factual sentence per code in `signals`, in the same order.
- `strength`: confirmed code from `task.strengths` only if you actually used it, otherwise `""`.
- `strengthFact`: the strength evidence if used, otherwise `""`.
- `citedFact`: optional fact id(s) from `task.facts` comma-separated, or `""`.
- `lossCard`: `""`.
- `lossArgument`: one sentence explaining the customer/business impact.
- `readyToOffer`: up to 4 verified extra findings/items that your follow-up breakdown would cover (empty list if none).
- `decisionLog`: 2–4 sentences explaining which customer-facing issues you picked, why they matter commercially for this
  business, and which weak/unlinked signals you deliberately skipped.
- `askType`: `"REPLY_FOR_GIVE"` or `"FREE_REVIEW"`.
- `askText`: the closing offer/question in one line.
- `give`: the specific deliverable offered (e.g., `"website breakdown with screenshots and prioritized fixes"`).
- `subject`: `""` on contact forms; specific lowercase subject under 60 chars on email.
- `body`: your complete message body (hook through CTA, no greeting and no sign-off), paragraphs separated by blank
  lines.
- `evidenceRefs`: relevant filenames from `task.evidenceNames` (empty list if none).
- `refuseReason`: `""` unless refusing.
