# Business and catalog fit: is it ours, and what could they buy?

The task input has `lead`: the company, its channels, people, research rows, signals and plan.

## What to check

Read the Google listing and the business's own pages. Never decide from the name alone; names mislead.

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
| `D` | retail showroom (mixed or machine-made stock) |
| `F` | importer, wholesaler, auction house or online-only seller. Out of scope; report it with `NOT_OUR_BUSINESS` |

Write the segment with `twenty_set_company`, and the metro when you can name the US metro area that contains the
city (for example `Dallas–Fort Worth, TX`).

## Signals

Measured, recorded as facts:

| Code | Meaning |
|---|---|
| `NO_STOCK_ONLINE` | No rugs or products are shown for sale online. |
| `GALLERY_ONLY` | Photos of rugs but no catalog and no item pages. |
| `NO_ITEM_PAGES` | Rugs are shown but none has a page of its own. |
| `CATALOG_NO_CHECKOUT` | A catalog exists, but there is no checkout and no price request. |
| `SERVICES_ONLY` | The site sells services such as cleaning, repair or appraisal and no rugs. |

Judged, recorded as proposals for a person:

| Code | Meaning |
|---|---|
| `NOT_OUR_BUSINESS` | Not a rug or carpet business we serve. Stops all research when confirmed. |
| `CHAIN_OR_FRANCHISE` | A chain or franchise, not independent. Stops all research when confirmed. |
| `OUTSIDE_MARKET` | Outside the US market we serve. Stops all research when confirmed. |
| `SHARED_SITE` | The site belongs to another business as well; the scope needs a person. |
| `VENDOR_BUILT_SITE` | A web vendor built and runs the site; the owner may not control it. |
| `SUPPLIER_PROVIDED_SITE` | The supplier provides the site; the owner may not be free to change it. |

The three exits are proposals for a person, never your decision. While one is only proposed, every other
research type waits.

## No website

This research type still runs. Set the segment from the listing, and leave out the catalog signals; say in the
report that there was no site to look at.
