# Profile: who they are and how to reach them

The task input has `lead`: the company, its channels, people, research rows and signals. Read it first and
do not repeat what the CRM already has.

## What to check

Read the Google listing first. It comes in the task input as `maps`, read by our Google Maps scraper before you
started:

- `maps.status` is `ok`: `maps.listing` is the listing as Google Maps showed it on `maps.readAt`, and `link` is its
  URL. Use it and do not open Google Maps. `statusText` is the listing's status line: "Permanently closed" or
  "Temporarily closed" there means what it says, and any other text there is not about opening.
- `paused`: Google refused our lookups lately, or the hour's budget is used. Do not open Google at all. Write
  "listing not available: <maps.note>" and work from the business's own pages.
- `not_found` or `failed`: read the listing yourself once, with `hl=en&gl=us`:
  `https://www.google.com/maps/place/?q=place_id:<lead.company.placeId>&hl=en&gl=us`, or, without a place ID,
  `https://www.google.com/maps/search/<business>+<city>?hl=en&gl=us`.

When the listing says "Permanently closed", go straight to "A closed business" below.

Then write `/workspace/shared/listing.md`: the listing URL and the date it was read, then exactly as shown: primary
category, rating and review count, newest review date, opening hours (the full week when visible), any closed or sold
text, phone and website. Write "not visible" for anything missing; the scraper gives no review dates. Later research
types read this file.

1. **The website.** When `lead.company.website` is set, fetch it with `crm-fetch` and note whether it loads. When it
   is not set, use the listing's website; when that is empty too, search Bing for the business name and city.
2. **Every way to reach the business that the business itself publishes:** email addresses, phone numbers, a
   contact form, Facebook, Instagram, LinkedIn, WhatsApp.
3. **Who runs it.** The owner's or manager's name and where it is published, years in business, services, address
   and opening hours.
4. **The listing's reputation.** The Google rating and the review count, as the listing shows them, and the date of
   the newest review when it is visible.
5. **The search check.** Whether customers searching for this kind of business in this city see it. See "The search
   check" below.

## The search check

Never search Google yourself: Google Search refuses this server, and every refused search makes the next lookup
more likely to be refused. The search comes in the task input as `maps.search`, read by the same scraper:

- `query`: what a customer would search, the listing's primary category in plain words plus the city and state, for
  example `carpet cleaning service San Jose CA`. Not the business name.
- `results`: the businesses Google Maps listed for it, in order, at most 20.
- `position`: this business's place in `results`, or null when it is not among them.

When `maps.search` is missing or its `status` is not `ok`, write "search check not possible: <its note>" in the
report and record no search signal. A missing search proves nothing either way.

The scraper is not in the city, so the query carries the city. Write the exact query and the date into the
evidence, so a message can say "when we searched '<query>'". Never claim the search shows what a customer in the shop's
own street sees.

## What to write

- **Website:** only when the company has none, with `twenty_set_company`. Store the domain without the scheme
  (`example.com`). The tool refuses to change an existing website.
- **Channels:** one `twenty_add_channel` per contact way, with the honest source. Sources are `OWN_WEBSITE`,
  `GOOGLE_LISTING`, `OWN_SOCIAL`, `CONFIRMED_BY_PHONE`, `FORM_CODE`, `DIRECTORY`, `REVIEW_SITE` and
  `OTHER_PLATFORM`. Never guess an address and never reuse an address from another business.
- **Person:** a `twenty_add_person` for the owner or one manager, with a required `jobTitle` and where the name came
  from (`OWN_SITE`, `GOOGLE_LISTING`, `REVIEW`, `DIRECTORY`). Record a name only when the page publishes it next to
  that role. At most 2 people per company: the owner and one manager. Never complete or rebuild a name: a heading
  "Mahmoud" and a sentence "Mahmoud is Jahann's son" is not "Mahmoud Mahmoud". The name must be printed in full
  beside that role somewhere. No people for a lead that is closed.

## Channels at this location

- Record only this location's contact ways. A branch, showroom or franchise page's own phone, email and form belong
  to this lead.
- Record a brand or head-office contact only when the local page publishes it for this location, and write
  "brand-level" in its note. Otherwise put it in the report, never in the CRM.
- Another branch's phone or inbox is never this lead's channel. A group form shared by several stores with no store
  selector goes in the report.
- HR, careers, press and job inboxes are not channels.
- A personal-looking address (gmail, yahoo) is fine when the business publishes it.
- An address that is only a `mailto:` link target (the page says "Email us" but does not print the address) is a
  channel and also `EMAIL_ONLY_IN_CODE`.
- If a call-tracking number changes between visits, record the number on the Google listing and say in the report
  that it rotates.

## A closed business

When the Google listing says "Permanently closed", or the business's own site or social page says it closed or
sold, record `PERMANENTLY_CLOSED` with the quote and the date. Then record no channels and no people. That signal
stops every other research type, so this is the whole answer for the lead: say it in the first paragraph of
`resultMd`, with the page and the date.

## Signals (all measured)

| Code | Meaning |
|---|---|
| `NO_WEBSITE` | No website on the listing, in a search, or from the business. The CRM marks the lead high value at once. |
| `SITE_DOWN` | The site does not load at all. Record the date and the error. |
| `PERMANENTLY_CLOSED` | The listing or the business itself says it is permanently closed or sold. Stops all research at once. |
| `EMAIL_ONLY_IN_CODE` | An address exists only in the page code or behind a `mailto:` link, not written on the page. Weak on its own. |
| `NOT_IN_MAP_PACK` | The business is not among the top 3 Google Maps results for the search check. |
| `NOT_ON_PAGE_ONE` | Not recorded now: it needs the regular Google results, and the search check reads Google Maps only. |
| `STRONG_REVIEWS` | A strength: the Google rating is 4.5 or more with 50 or more reviews. |
| `RANKS_WELL` | A strength: the business is among the top 3 Google Maps results for the search check. |

**Search signals.**
- The evidence gives the query, the date, "Google Maps results", this business's position (or "not in the first
  20") and the businesses listed above it, in order, by name as `results` gives them.
- `NOT_IN_MAP_PACK` and `RANKS_WELL` exclude each other.
- A business found under another name, or only through its listing, is still found. When in doubt, record nothing
  and explain.

**Strengths.**
- These record what the business does well, so a message can set up a problem honestly.
- `STRONG_REVIEWS` evidence gives the rating and the count exactly as shown, for example "4.8 stars, 142 Google
  reviews (2026-12-05)".
- Record no strength you would have to round up.

`NO_WEBSITE` and `SITE_DOWN` are different: a site that will not load is `SITE_DOWN`, never `NO_WEBSITE`. A
business with only a Facebook page and no site at all is `NO_WEBSITE`.

## Report

In `resultMd`, write:
- every channel with its source;
- the person, with the role and where the name is published;
- the website decision;
- a "Listing" line: the rating, the review count, the newest review's date, and the years in business when the
  listing gives them;
- a "Search check" section: the query, the date, the Google Maps results in order, this business's position, or why
  the check was not possible.

Say "not visible" for anything you could not see.

Write a short "Fit hints" section with the Google listing's primary category and any sign that the business is not
a rug or carpet business we serve (a tile store, a hardware store, a furniture shop without rugs, a dry cleaner, a
building cleaner, a restoration firm). PROFILE records no fit signals; BUSINESS_FIT reads this section next.
