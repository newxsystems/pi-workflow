# Business and catalog fit: is it ours, and what could they buy?

The task input has `lead`: the company, its channels, people, research rows and signals.

Start with the PROFILE report and `/workspace/shared/listing.md`: PROFILE's `resultMd` is in `lead.research` (read
"Fit hints" first) and `listing.md` holds the Google listing's primary category and details PROFILE saw.

## What to check

Read `listing.md` and the business's own pages through `crm-fetch` (reusing pages already in `/workspace/shared/pages/`).
Never decide from the name alone; names mislead.

When `listing.md` is missing (a retried lead starts with an empty shared folder, and PROFILE does not run again), use
`maps.listing` from the task input when `maps.status` is `ok`. When it is `not_found` or `failed`, read the Google
listing yourself once before you decide, with `hl=en&gl=us` on the URL. When it is `paused`, do not open Google: decide
from the business's own pages and say in the report that the listing was not available.

1. Is it a rug or carpet business we serve?
2. Is it independent, or one location of a chain or franchise?
3. Is it in the US market we serve?
4. Which segment is it?
5. How is stock shown online: no rugs, a photo gallery, a catalog, item pages, a checkout?

## Segments

| Letter | Business |
|---|---|
| `E` | cleaning, repair, appraisal |
| `A` | specialist, no stock online |
| `B` | specialist, online catalog, no checkout |
| `C` | specialist, online store with checkout |
| `D` | retail showroom (mixed or machine-made stock) |
| `F` | importer, wholesaler, auction house or online-only seller; out of scope. Also the segment for `NOT_OUR_BUSINESS` |

Write the segment with `twenty_set_company`. A specialist whose rugs can be bought online with a checkout is `C`,
not `D`; `D` is a showroom with mixed or machine-made stock.

Set the metro to the US Census metro (CBSA) short name: the principal city and the state code, for example
`Los Angeles, CA`, `Washington, DC` or `Dallas, TX`. Never the long title (`Los Angeles–Long Beach–Anaheim`). The
tool refuses a metro that is not of the form `<principal city>, <ST>`.

## Out of scope

A business is `NOT_OUR_BUSINESS` when rugs or carpet are not its main line. Common lookalikes, each with a
`NOT_OUR_BUSINESS` signal and segment `F`: a tile, stone or ceramics store; a hardware store; a furniture store with
no rugs; a garment dry cleaner; a building, office or janitorial cleaner; a water or fire restoration firm; a
hardwood-only installer; a kitchen and bath showroom. A site that never mentions rugs or carpet is not segment `A`.
A closed or sold business is not this code: PROFILE records `PERMANENTLY_CLOSED` for it, and this type does not run.

## An exit stops the plan

`NOT_OUR_BUSINESS`, `CHAIN_OR_FRANCHISE` and `OUTSIDE_MARKET` are your finding, recorded when the listing and the
site show it. They take effect at once and no person checks them first, so record one only with the URL, the date
and the quote.

Set the segment with the exit: `NOT_OUR_BUSINESS` stores `F`, and `CHAIN_OR_FRANCHISE` or `OUTSIDE_MARKET` keeps
the segment the business would have (`A`, `B`, `C`, `D` or `E`). Use `twenty_set_company` for it, never a segment
the exit contradicts.

The engine records the verdict `BLOCKER` for the exit and adds one "Engine note:" line to the report. Say why the
business is out in one short paragraph of `resultMd`.

## Signals

Measured, recorded as facts:

| Code | Meaning |
|---|---|
| `NO_STOCK_ONLINE` | No rugs or products are shown for sale online. |
| `GALLERY_ONLY` | Photos of rugs but no catalog and no item pages. |
| `NO_ITEM_PAGES` | Rugs are shown but none has a page of its own. |
| `CATALOG_NO_CHECKOUT` | A catalog exists, but there is no checkout and no price request. |
| `SERVICES_ONLY` | The site sells services such as cleaning, repair or appraisal and no rugs. |
| `SPECIALTY` | A strength: the business states a specialty or depth, such as antique or Oriental rug restoration, a large or rare inventory, or a named technique. Quote the sentence and the page. A generic "we clean all rugs" is not one. |

Judged, recorded from your evidence:

| Code | Meaning |
|---|---|
| `NOT_OUR_BUSINESS` | Not a rug or carpet business we serve. Stops all research at once. |
| `CHAIN_OR_FRANCHISE` | A chain or franchise, not independent. Stops all research at once. |
| `OUTSIDE_MARKET` | Outside the US market we serve. Stops all research at once. |
| `SHARED_SITE` | The site belongs to another business as well; the scope needs a person. |
| `VENDOR_BUILT_SITE` | A web vendor built and runs the site; the owner may not control it. |
| `SUPPLIER_PROVIDED_SITE` | The supplier provides the site; the owner may not be free to change it. |

The five stock codes are alternatives, not a list: record the closest one and say why you chose it in the report.
`CATALOG_NO_CHECKOUT` is wrong when the site takes a price request or a rug inquiry form; that is a checkout for a
visitor.

`VENDOR_BUILT_SITE` needs proof that the vendor runs the site. A footer credit is not proof, since many sites carry
one. Proof is the vendor's own portfolio or client page for this site, the same contact form on the vendor's
domain, or a login page on the vendor's domain. Without proof, put the credit in the report and record nothing.

## No website

This research type still runs. Set the segment from the listing, and leave out the catalog signals; say in the
report that there was no site to look at.
