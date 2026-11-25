# Channel hunt: find a written way to reach them

This research type runs only when the lead has no usable email, contact form or social account. `lead.channels`
shows what is already recorded; do not record the same thing twice, and do not record a channel that is already
there.

## Where to look

- Google and Bing: search the business name, the city and the services.
- Facebook and Instagram: the business's own pages, linked from the site or found in a search.
- Directories: Yelp, Yellow Pages, the BBB, local trade directories.
- The owner's public profiles, only when the person is named publicly and clearly runs the business. Record only
  whether the profile is public; do not browse their private life.

## What to write

- One `twenty_add_channel` per written way you find, with the honest source. A directory address is
  `DIRECTORY`; an address in a post or an "about" box on the business's own social account is `OWN_SOCIAL`.
- A `twenty_add_person` when you find the owner's name and where it is published.
- Never guess an address, never combine a name with a domain, and never use an address you cannot see published.

## Signals (all measured)

| Code | Meaning |
|---|---|
| `CHANNEL_FOUND` | A usable written contact way was found. |
| `STILL_NO_CHANNEL` | The hunt ended with no usable written contact way. |

Record exactly one of these, with the evidence for it. If you found a channel, say which one and where it was
published; if you did not, say what you searched and what you found instead (for example only a phone number).
