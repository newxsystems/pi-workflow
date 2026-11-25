# Profile: who they are and how to reach them

The task input has `lead`: the company, its channels, people, research rows, signals and plan. Read it first and
do not repeat what the CRM already has.

## What to check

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
- **Person:** a `twenty_add_person` for a named owner or manager, with where the name came from (`OWN_SITE`,
  `GOOGLE_LISTING`, `REVIEW`, `DIRECTORY`).

## Signals (all measured)

| Code | Meaning |
|---|---|
| `NO_WEBSITE` | No website on the listing, in a search, or from the business. The CRM marks the lead high value at once. |
| `SITE_DOWN` | The site does not load at all. Record the date and the error. |
| `EMAIL_ONLY_IN_CODE` | An address exists only in the page code, not on the page. Weak on its own. |

`NO_WEBSITE` and `SITE_DOWN` are different: a site that will not load is `SITE_DOWN`, never `NO_WEBSITE`. A
business with only a Facebook page and no site at all is `NO_WEBSITE`.

## Report

In `resultMd` list every channel with its source, the person and where the name is published, and the website
decision. Say "not visible" for anything you could not see.
