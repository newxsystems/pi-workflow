# Profile: who they are and how to reach them

The task input has `lead`: the company, its channels, people, research rows, signals and plan. Read it first and
do not repeat what the CRM already has.

## What to check

Read the Google listing first. When it says "Permanently closed", go straight to "A closed business" below.

1. **The website.** When `lead.company.website` is set, open it and note whether it loads. When it is not set,
   search Google and Bing for the business name and city, and read the listing.
2. **Every way to reach the business that the business itself publishes:** email addresses, phone numbers, a
   contact form, Facebook, Instagram, LinkedIn, WhatsApp.
3. **Who runs it.** The owner's or manager's name and where it is published, years in business, services, address
   and opening hours.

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

`NO_WEBSITE` and `SITE_DOWN` are different: a site that will not load is `SITE_DOWN`, never `NO_WEBSITE`. A
business with only a Facebook page and no site at all is `NO_WEBSITE`.

## Report

In `resultMd` list every channel with its source, the person with the role and where the name is published, and the
website decision. Say "not visible" for anything you could not see.

Write a short "Fit hints" section with the Google listing's primary category and any sign that the business is not
a rug or carpet business we serve (a tile store, a hardware store, a furniture shop without rugs, a dry cleaner, a
building cleaner, a restoration firm). PROFILE records no fit signals; BUSINESS_FIT reads this section next.
