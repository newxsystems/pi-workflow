# M7h: first messages for every reachable lead, and a review loop that can finish

Owner decision, 2026-12-07: a lead with a written channel gets a first message even without a website; drafts must not
end blocked for text the writer cannot change.

## Why

- A lead with no website got no first message. The first-message openers only knew problems on the business's own
  site, so code stopped before the writer ran, though the kit already had facts for `NO_WEBSITE`.
- 3 of 5 blocked drafts were blocked by the closing, which code adds and the writer cannot change:
  - it said a screenshot was taken "on your site" when the image showed the Google results;
  - it promised a screenshot whenever the evidence held the word "screenshot", even "No screenshot: ...".
- In half of all write runs (104 of 208), round 1 failed a code check because the writer filled `lossCard` and
  `strengthFact`, which a first message does not use. The reviewer then saw only two drafts.

## What changes

- `outreach/recipes.ts`:
  - a `no-site` recipe for `NO_WEBSITE` (stage `find`, cost 90), backed by the 2025 DreamHost fact; Verisign 2015 and
    2020 are not offered in a first message;
  - `storyScreenshot` replaces `storyHasScreenshot`: a screenshot counts only when a finding names an image the research
    saved, and it is `search` when only a search finding shows one;
  - `closingFor` takes `screenshot` and `noSite`. The existing sentences are unchanged; there are new ones for a
    Google-results screenshot and for a business with no site.
- `outreach/write.ts`: the closing uses the above, and code clears `lossCard` and `strengthFact` on a first message
  instead of failing the round.
- `prompts/outreach-first-writer.md` and `outreach-first-reviewer.md`: the `no-site` story and its limits.

## Not changed

`NOT_IN_MAP_PACK` stays out of the openers: map results depend on where the search runs, and this server is outside
the lead's city. Since M7g, `NOT_ON_PAGE_ONE` is not recorded (Google Search refuses this server), so the search story
has no source until a page-one check works again.
