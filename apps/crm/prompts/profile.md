# Profile: who they are and how to reach them

The task input has `lead`: the company, its channels, people, research rows and signals. Read it first and
do not repeat what the CRM already has.

## What to check

Read the Google listing first. When it says "Permanently closed", go straight to "A closed business" below.

After reading the Google listing, write `/workspace/shared/listing.md`. Include the listing URL and `today`, then
exactly as shown: primary category, rating and review count, newest review date, opening hours (the full week when
visible), any closed or sold text, phone and website. Write "not visible" for anything missing. Later research types
read this file.

1. **The website.** When `lead.company.website` is set, fetch it with `crm-fetch` and note whether it loads. When it
   is not set, search Google and Bing for the business name and city, and read the listing.
2. **Every way to reach the business that the business itself publishes:** email addresses, phone numbers, a
   contact form, Facebook, Instagram, LinkedIn, WhatsApp.
3. **Who runs it.** The owner's or manager's name and where it is published, years in business, services, address
   and opening hours.
4. **The listing's reputation.** The Google rating and the review count, as the listing shows them, and the date of
   the newest review when it is visible.
5. **The search check.** Whether customers searching for this kind of business in this city see it. See "The search
   check" below.

## The search check

Search what a customer would search: the Google listing's primary category, in plain words, plus the city and state.
For example `rug store Denver CO`, or `carpet cleaning service Plano TX`. Not the business name.

1. Run `crm-search-check "<query>"`. It opens Google Search on the phone config, waits 10 s and reloads once on a
   block, and saves `/workspace/shared/search.md`, `/workspace/shared/search.txt`,
   `/workspace/shared/shots/search-phone.png` and `/workspace/shared/shots/search-phone.view.jpg`.
2. Read `/workspace/shared/search.txt` and `/workspace/shared/shots/search-phone.view.jpg` in the same step. In
   `search.txt`, the map results and the regular results appear in page order.
3. When the search was not blocked, copy the full PNG for upload:
   `mkdir -p /workspace/evidence && cp /workspace/shared/shots/search-phone.png /workspace/evidence/search-phone.png`.
4. Note:
   - the businesses in the map results, in order;
   - this business's position in the regular results, or "not in the first 20" when it is not there.

   Check the second page for the regular results if needed.

Fallback if `crm-search-check` is missing (`command not found`) or errors:
1. Run `mkdir -p /workspace/evidence`.
2. Run `timeout 120 playwright-cli open "https://www.google.com/search?q=<query>&hl=en&gl=us" --config=/opt/crm/playwright-cli.mobile.config.json`.
3. Save `/workspace/evidence/search-phone.png`, make its `.view.jpg` copy, read the `.view.jpg`, and close the browser.

If Google shows a consent page, a captcha or an "unusual traffic" page that you cannot pass in two tries, stop.
Record no search signal, and write "search check not possible: <what blocked it>" in the report. A blocked search
proves nothing either way.

The searcher is not in the city, so the query carries the city. Write the exact query and the date into the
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
| `NOT_IN_MAP_PACK` | The business is not among the top 3 map results for the search check. |
| `NOT_ON_PAGE_ONE` | The business's website is not among the first 10 regular results for the search check. |
| `STRONG_REVIEWS` | A strength: the Google rating is 4.5 or more with 50 or more reviews. |
| `RANKS_WELL` | A strength: the business is among the top 3 map results for the search check. |

**Search signals.**
- The evidence gives the query, the date and the businesses shown above this one, in order, by name as Google shows
  them.
- Put `search-phone.png` in `evidenceFile`, and attach it with `twenty_upload_evidence`, after recording the signal.
- `NOT_IN_MAP_PACK` and `RANKS_WELL` exclude each other.
- `NOT_ON_PAGE_ONE` needs a website: never record it with `NO_WEBSITE`.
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
- a "Search check" section: the query, the date, the map results in order, this business's position, or what blocked
  the search.

Say "not visible" for anything you could not see.

Write a short "Fit hints" section with the Google listing's primary category and any sign that the business is not
a rug or carpet business we serve (a tile store, a hardware store, a furniture shop without rugs, a dry cleaner, a
building cleaner, a restoration firm). PROFILE records no fit signals; BUSINESS_FIT reads this section next.
