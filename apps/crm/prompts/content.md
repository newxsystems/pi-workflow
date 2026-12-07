# Content and freshness: is anybody looking after the site?

The task input has `lead`. Read the pages already in `/workspace/shared/pages/` (`*.txt`, `*.json`, `*.html`) first,
and fetch any missing site pages with `crm-fetch`.

## Visible evidence only

Every content signal must be something a visitor sees on the page. A sitemap `lastmod`, a JSON-LD field or a number
worked out from a sentence ("for 17 years") is not enough: report it instead. Dates in image file names or paths can
support `STALE_IMAGES`, but the photos themselves must be visible.

## What to check

- The footer year, and the dates of image files (for example `2018` in the file name or the path).
- Old news, events, blog posts or dated content, and sample text left in.
- An About page: who the business is, how long it has traded, what it says about the people.
- Published credentials: ORRA, ARCS, WoolSafe, IICRC, ASA or similar.
- Before-and-after photos for repair or cleaning work.
- Opening hours on the site against the hours on the Google listing.
- Whether the site has a page for each main service (a page whose title or main heading names it, such as "Rug
  cleaning" or "Rug repair"), and whether the home page or the service pages name the city or area served.
- The contact page: when the only written way to ask is a form, count its fields and the required ones.
- A founding year or years in business stated on the site ("since 1985", "family owned for 40 years").

## Listing hours

Read `/workspace/shared/listing.md` first. `HOURS_MISMATCH` may rest on `listing.md` only when it holds the listing's
opening hours together with the listing URL and the date.

Otherwise, when `maps.status` in the task input is `ok`, use `maps.listing.openHours` with `maps.listing.link` and
`maps.readAt`: those are the listing's full weekly hours as Google Maps showed them, and null means the listing shows
none. When `maps.status` is `paused`, do not open Google: use Bing Maps or the business's own social page.

Only when it is `not_found` or `failed`, use the fallback: read the Google Maps page with `playwright-cli`:
`https://www.google.com/maps/search/<business>+<city>?hl=en&gl=us`. The signed-out page often shows only today's hours.
Try twice to expand the full week; after two failed tries write "full week not visible" and move on. Bing Maps or the
business's own social page is the fallback.

`HOURS_MISMATCH` needs at least two days that differ between the site and the listing, or the listing's full weekly
table, and never a listing value that cannot be meant (a showroom at "2:30 am"). A contradiction inside the site
itself is reported, not recorded.

## Signals (all measured)

| Code | Meaning |
|---|---|
| `STALE_COPYRIGHT` | Weak on its own: the year may update automatically. |
| `STALE_IMAGES` | Photos or files on the site are years old. |
| `PLACEHOLDER_TEXT` | Sample or filler text is still on a public page. |
| `OLD_DATED_CONTENT` | News, posts or dated content are years old. |
| `NO_ABOUT_PAGE` | No page says who the business is. |
| `NO_CREDENTIALS` | No certifications are published. In a message, ask about them; never claim they have none. |
| `NO_BEFORE_AFTER` | No before-and-after photos for repair or cleaning work. |
| `HOURS_MISMATCH` | The site and the listing show different opening hours. |
| `NO_SERVICE_PAGES` | No page whose title or main heading names the main service. |
| `NO_CITY_ON_SITE` | The home page and the service pages never name the city or area served. |
| `LONG_CONTACT_FORM` | The only written way to ask is a form with many required fields. |
| `LONG_ESTABLISHED` | A strength: the site states the founding year or the years in business. |

`NO_CREDENTIALS` means "ask about them". It never means "they have no certifications". Write the code and the
phrasing that way in the report too.

- `OLD_DATED_CONTENT` needs a dated item: a post, news or an event with a visible date years back. An empty blog is
  not it.
- `NO_ABOUT_PAGE` only when nothing on the site says who the business is. An "Our story" paragraph on the home page
  is enough to skip it.
- `PLACEHOLDER_TEXT` only for text a visitor sees; lorem ipsum in a JSON-LD field, a comment or a hidden template is
  not on the page.
- `STALE_IMAGES`: give "n of m" photos with their dates, for example "6 of 9 photos carry 2013–2015 in the path".
  Never say "every photo" unless you checked every photo.
- `NO_BEFORE_AFTER` only for a business that cleans or repairs rugs or carpet.
- `NO_SERVICE_PAGES`: list the page titles and main headings you checked. Not when a page names the service, even a
  short one. A one-page site with a section headed by the service is not it either.
- `NO_CITY_ON_SITE`: list the pages you checked. Not when the city or an area served appears in visible text (the
  address in the footer counts).
- `LONG_CONTACT_FORM`: only when no email address is published and the phone number is not shown on that page. Give
  the URL, the number of fields and the number of required fields. Six or more required fields counts.
- `LONG_ESTABLISHED`: a strength. Quote the sentence and the page. It must be stated in visible text; a year you
  work out yourself does not count.

Record one signal per finding, with the URL, the date and a short quote (for example the footer line) or the
screenshot name.
