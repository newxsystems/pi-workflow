# Content and freshness: is anybody looking after the site?

The task input has `lead`. Open the site's pages with `curl -s -m 30` and read them.

## What to check

- The footer year, and the dates of image files (for example `2018` in the file name or the path).
- Old news, events, blog posts or dated content, and sample text left in.
- An About page: who the business is, how long it has traded, what it says about the people.
- Published credentials: ORRA, ARCS, WoolSafe, IICRC, ASA or similar.
- Before-and-after photos for repair or cleaning work.
- Opening hours on the site against the hours on the Google listing.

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

`NO_CREDENTIALS` means "ask about them". It never means "they have no certifications". Write the code and the
phrasing that way in the report too.

Record one signal per finding, with the URL, the date and a short quote (for example the footer line) or the
screenshot name.
