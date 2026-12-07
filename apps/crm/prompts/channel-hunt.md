# Channel hunt: find a written way to reach them

This research type runs only when the lead has no usable written way: an email, a contact form or a social account
(a Facebook page, Instagram, LinkedIn or WhatsApp). A phone number alone, or a postal address, is not a written way.
`lead.channels` shows what is already recorded; do not record the same thing twice, and do not record a channel
that is already there.

## Target

The target is one contact form (a page with a form a visitor can send, recorded as `CONTACT_FORM`) and one email
address, each published for this location.

- As soon as both are recorded: record `CHANNEL_FOUND` and finish.
- Social accounts and other written ways found on the way are recorded, but they do not end the hunt.
- When every place in "Where to look" was searched and a target is still missing, finish with what was found:
  `CHANNEL_FOUND` when any written way was recorded, else `STILL_NO_CHANNEL`. The report names the missing target
  and where it looked.

## Start from PROFILE and the shared folder

Start with `/workspace/shared/pages/*.json` (emails, `mailto:` links, forms and socials already found on the site)
and `/workspace/shared/notes.md`, then check what PROFILE found: the people in `lead.people`, their names, and the
channels already in the input. The PROFILE row's `resultMd` is in `lead.research`; read it for handles and profiles
named there. Search the owner's name and the known handles, not only the business name, before you decide there is
nothing.

## Where to look

- Google and Bing: search the business name, the city and the services. Use `hl=en&gl=us` on every Google URL.
- Facebook and Instagram: the business's own pages, linked from the site or found in a search.
- Directories: Yelp, Yellow Pages, the BBB, local trade directories.
- The owner's public profiles, only when the person is named publicly and clearly runs the business. Record only
  whether the profile is public; do not browse their private life.

## What to write

- One `twenty_add_channel` per written way you find, with the honest source. A directory address is
  `DIRECTORY`; an address in a post or an "about" box on the business's own social account is `OWN_SOCIAL`.
- A `twenty_add_person` when you find a named owner or manager, with a required `jobTitle` and where it is published.
  At most 2 people per company, and only a name printed beside that role.
- Never guess an address, never combine a name with a domain, and never use an address you cannot see published.

## Signals (all measured)

| Code | Meaning |
|---|---|
| `CHANNEL_FOUND` | A usable written contact way was found. |
| `STILL_NO_CHANNEL` | The hunt ended with no usable written contact way. |

Record exactly one of these, with the evidence for it. `CHANNEL_FOUND` covers an email, a contact form or a social
account; a postal address, a phone number alone or a directory entry with no written way is not one. If you found a
channel, say which one and where it was published; if you did not, say what you searched and what you found instead
(for example only a phone number).
