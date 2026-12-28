# CRM lead research: which model for which agent

Measured 2026-12-27 (night of 26 to 27 December). Scope: only the lead research of `apps/crm` (`crm-lead` and
`crm-research`): a lead gets all its research and its signals. No harvest or outreach.

## Short version

- **Quality mix, $6.18 per 1,000 leads, 93% of the reference:** DeepSeek high for TECHNICAL and DESIGN_REVIEW, DeepSeek
  low for CONTENT, Muse xhigh for PROFILE and BUSINESS_FIT, Muse high for CHANNEL_HUNT.
- **Budget mix, $4.99 per 1,000 leads, 90%:** the same, with Muse high for DESIGN_REVIEW.
- All DeepSeek high costs $8.05 for 91%.
- Local Qwen4 35B-A3B at xhigh reached 77% of the reference, 13 points behind DeepSeek high; it was not close enough to test high or low.
- The mixes are calculated from separate runs. No mix has been run yet.

## How it was measured

- The same 10 leads every time, copied from the server with their original input only. Before each run the local Twenty
  is reset to those 10 bare leads and checked.
- One run per model and effort, each on its own database, 5 leads at a time (Qwen one lead at a time, because its server
  answers one request at a time). Google Maps and PageSpeed answers were saved once and shared by every run. All runs
  ended without a failed step.
- **Reference:** DeepSeek V4.1 Flash at max effort, 112 confirmed signals. It is a yardstick, not the truth: see "Limits".
- **Quality** is the share of the reference's signals a run also found, weighted by `outreachWeight` in
  `apps/crm/rules.ts`. BUSINESS_FIT signals have almost no weight, so that agent is shown as a plain count.
- Every signal code belongs to one research type, so signals, tokens and cost split cleanly per agent.

## Whole runs

Usage is at OpenCode Go's token prices, before the plan discount. Qwen ran locally and cost no API usage.

| Run | Usage, 10 leads | Time | Signals | Of the reference's 112 | Weighted quality | Not in the reference |
|---|---|---|---|---|---|---|
| DeepSeek max | $1.410 | 64.0 min | 112 | 112 | 100% | 0 |
| DeepSeek high | $0.805 | 46.5 min | 104 | 98 | 91% | 6 |
| DeepSeek low | $0.539 | 33.5 min | 105 | 92 | 87% | 13 |
| Muse Ember 1.1 xhigh | $0.227 | 18.8 min | 96 | 86 | 80% | 10 |
| Muse Ember 1.1 high | $0.200 | 14.8 min | 92 | 85 | 79% | 7 |
| Muse Ember 1.1 medium | $0.175 | 13.3 min | 91 | 82 | 73% | 9 |
| Muse Ember 1.1 low | $0.141 | 13.3 min | 85 | 75 | 69% | 10 |
| Muse Ember 1.1 minimal | $0.086 | 8.3 min | 89 | 76 | 66% | 13 |
| Qwen4 35B-A3B local xhigh | $0 (local) | 234.3 min | 92 | 83 | 77% | 9 |

Every run put all 10 leads at the same final stage. Tiers differed slightly: the Muse runs and Qwen scored Yildiz Rugs
B, the DeepSeek runs A; Carpet Corner was B in the Muse runs and A in the DeepSeek and Qwen runs; Muse medium and Qwen
scored Cerritos Steam A, every other run B.

## Quality per agent

| Agent | DS low | DS high | Muse minimal | Muse low | Muse medium | Muse high | Muse xhigh | Qwen xhigh |
|---|---|---|---|---|---|---|---|---|
| PROFILE | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| BUSINESS_FIT (of 13) | 9 | 9 | 8 | 9 | 10 | 9 | 11 | 10 |
| TECHNICAL | 75% | 89% | 57% | 62% | 60% | 68% | 62% | 74% |
| CONTENT | 98% | 94% | 61% | 63% | 80% | 86% | 92% | 92% |
| DESIGN_REVIEW | 79% | 87% | 63% | 61% | 61% | 74% | 71% | 50% |

CHANNEL_HUNT ran on only 1 or 2 leads per run, which is too little to judge.

Contacts, which the signal score does not show:

| | DS low | DS high | DS max | Muse minimal | Muse low | Muse medium | Muse high | Muse xhigh | Qwen xhigh |
|---|---|---|---|---|---|---|---|---|---|
| Usable email addresses | 8 | 8 | 8 | 6 | 6 | 7 | 6 | 8 | 8 |
| Leads with a named person | 2 | 3 | 4 | 1 | 1 | 1 | 1 | 1 | 3 |

## Cost per agent

What the plan charges per 1,000 leads, off-peak. DeepSeek costs double at peak.

| Agent | DS low | DS high | DS max | Muse minimal | Muse low | Muse medium | Muse high | Muse xhigh |
|---|---|---|---|---|---|---|---|---|
| PROFILE | $0.94 | $1.48 | $2.25 | $0.35 | $0.47 | $0.57 | $0.62 | $0.71 |
| BUSINESS_FIT | $0.87 | $1.26 | $2.66 | $0.28 | $0.47 | $0.58 | $0.67 | $0.76 |
| TECHNICAL | $0.77 | $1.51 | $2.40 | $0.17 | $0.30 | $0.41 | $0.49 | $0.54 |
| CONTENT | $1.30 | $1.57 | $2.72 | $0.34 | $0.57 | $0.74 | $0.83 | $0.94 |
| DESIGN_REVIEW | $1.05 | $1.78 | $3.44 | $0.26 | $0.38 | $0.53 | $0.59 | $0.67 |
| CHANNEL_HUNT | $0.47 | $0.46 | $0.64 | $0.03 | $0.16 | $0.09 | $0.12 | $0.16 |

Qwen ran on the owner's local server, so its cost per agent was $0.

### Local Qwen 4 35B-A3B

The owner's Strata server ran Qwen4 35B-A3B at xhigh, its highest level, one lead at a time on the same 10 leads and
shared inputs. It found 92 signals, 83 of the reference's 112, for a weighted quality of 77% — 13 points behind DeepSeek
high (91%). It had no failed step, took 234.3 minutes (3.9 hours) and cost no API usage. It found 8 usable emails and 3
leads with a named person, the same as DeepSeek high. The server runs without its vision file, so DESIGN_REVIEW had no
screenshots and scored 50% (14 of 29 reference signals). Because xhigh was far behind DeepSeek high, high and low were
not run, by the agreed rule.

### How the plan charges

Checked 2026-12-27 on the OpenCode Go page, its models endpoint and DeepSeek's price list.

- OpenCode Go costs $10 a month and has one shared allowance. A month of only DeepSeek V4.1 Flash covers $100 of usage; a
  month of only Muse Ember 1.1 covers $60. So $10 of DeepSeek usage takes 10% of the month, and so does $6 of Muse usage.
- At most 20% of the allowance can be used in 5 hours, and 50% in a week.
- Prices per million tokens (input / output / cached): DeepSeek $0.15 / $0.60 / $0.003, which **is already the off-peak
  price**; Muse Ember 1.1 $0.07 / $0.35 / $0.002.
- DeepSeek costs double Monday to Friday, 01:00 to 04:00 and 06:00 to 10:00 UTC. Muse has no peak price. The benchmark's
  DeepSeek runs were all off-peak. `SKIP_PEAK_HOURS=true` keeps the CRM's scheduled runs out of these hours.

## Mixes

| Setup | Quality | Per 1,000 leads, off-peak | At peak | Leads per month, off-peak |
|---|---|---|---|---|
| All DeepSeek max | 100% | $14.10 | $28.21 | 709 |
| **Quality mix** | **93%** | **$6.18** | $10.76 | 1,619 |
| All DeepSeek high | 91% | $8.05 | $16.10 | 1,243 |
| **Budget mix** | **90%** | **$4.99** | $7.80 | 2,003 |
| Budget mix with Muse xhigh for CONTENT | 88% | $4.63 | $6.14 | 2,160 |
| The same, with Muse high for TECHNICAL | 82% | $3.61 | $3.61 | 2,772 |

| Agent | Quality mix | Budget mix | Why |
|---|---|---|---|
| PROFILE | Muse xhigh | Muse xhigh | Same signals and emails as DeepSeek high for half the cost, but fewer names of people |
| BUSINESS_FIT | Muse xhigh | Muse xhigh | Closest to the reference, and cheaper than any DeepSeek effort |
| TECHNICAL | DeepSeek high | DeepSeek high | Muse misses most broken links and insecure content |
| CONTENT | DeepSeek low | DeepSeek low | $0.36 more than Muse xhigh, and finds more |
| DESIGN_REVIEW | DeepSeek high | Muse high | DeepSeek high adds about 3 points overall for $1.19 |
| CHANNEL_HUNT | Muse high | Muse high | Too little data to judge |

The fee is fixed, so a cheaper mix saves nothing until the allowance runs out. Choose by monthly volume.

## What the models got wrong

- **Pashgian Brothers, no before-and-after photos** (DeepSeek low, Muse minimal, Muse high): DeepSeek high and
  max and Muse low and medium each cite a before-and-after pair on the rug cleaning page.
- **Yildiz Rugs, hours mismatch** (DeepSeek low, Muse low, Muse xhigh) and **Carpet Corner, hours mismatch** (Muse
  xhigh): the sites only say "by appointment". DeepSeek max refused both but accepted similar wording for Perfect Floor
  Design, so the rule itself is unclear.
- **Woven Treasures, sideways scrolling** (DeepSeek low): DeepSeek high and max measured it and ruled it out.
- **Placeholder text on Woven Treasures**: all DeepSeek runs found it, no Muse run did.
- **Yildiz Rugs, banner links to leftover "gummies" and "supplements" pages**: only DeepSeek low found it.

## Possible next steps

1. Give each research agent its own model and effort, then run the quality mix once to check the calculated 93%.
2. Check links, images and insecure content with code and hand the result to the TECHNICAL agent. If that caught
   everything the reference found, low SEO scores included, Muse could do TECHNICAL too: up to 91% at $3.61.
3. Say in the prompts whether "by appointment only" counts as an hours mismatch, and which score is a low SEO score.

## Limits

- One run per setting on 10 leads. Chance was not measured; treat gaps of 2 to 3 points as a tie.
- Mixes join results of separate runs. In a real mix, later agents read another model's PROFILE.
- Findings were judged from the saved evidence. Nobody opened the websites to check them.
- Qwen ran only at xhigh because it was far behind DeepSeek high, and its server had no vision file so DESIGN_REVIEW
  worked without screenshots.

## Where the data is

`data/bench/` (not in git) has one folder per run: the engine database, `leads.json`, `run.json`, the host log and a Twenty
backup. To repeat a run: `node apps/crm/bench/run.ts <name> <provider/model> <effort> [leads at once]`. For the local Qwen
run, set `STRATA_BASE_URL` and `STRATA_API_KEY` from `~/.pi/agent/models.json` and use
`strata/qwen4-35b-a3b-gsq-rco-iq3_xxs`. The supervision log and summary are `data/bench/qwen-supervisor.log` and
`data/bench/qwen-summary.md`.

## Running 300 leads a day: which provider

Checked 2026-12-27. 300 leads a day is 9,000 leads a month, 30 times the 10-lead benchmark. Usage and costs come from
the measured runs; DeepSeek costs are off-peak list prices. All mixes are calculated from separate runs, not a run of
the mix itself.

Measured monthly usage and load:

| Setup | Quality | DeepSeek list, month | Muse list, month | Malibu units/day | Malibu seats at 8M units/day |
|---|---:|---:|---:|---:|---:|
| Quality mix | 93% | $413 | $86 | 22.9M | 3 ($87) |
| Budget mix | 90% | $253 | $118 | 14.0M | 2 ($58) |
| Quality mix with Muse xhigh for CONTENT | 88% | $136 | $168 | 7.6M | 1 ($29) |
| Same, with Muse high for TECHNICAL | 84% | $69 | $153 | 3.9M | 1 ($29) |
| All Muse xhigh | 80% | $0 | $204 | 0 | 0 |
| All DeepSeek high | 91% | $724 | $0 | 40.2M | 5–6 ($145–174) |
| All DeepSeek low | 87% | $485 | $0 | 27.0M | 4 ($116) |
| All DeepSeek max | 100% | $1,269 | $0 | 70.5M | 9 ($261) |

Monthly cost per setup, off-peak:

| Setup | Multiple Go $10 plans* | Malibu seats + Go for Muse | Tarka PAYG + Go for Muse | One Vercel Token Pass Plus + fallback + Go | OpenCode Go Plus + balance |
|---|---:|---:|---:|---:|---:|
| Quality mix | **$60** (6 plans) | **$123** | $178 | $369 | $268 |
| Budget mix | **$50** (5 plans) | **$98** | $127 | $213 | $161 |
| 88% mix | **$50** (5 plans) | $69 | $86 | $96 | $101 |
| 84% mix | $40 (4 plans) | $69 | $62 | $60 | **$40** (fits one Go Plus) |
| All Muse xhigh | $40 (4 plans) | $40 (Go only) | $40 | $40 | **$40** |
| All DeepSeek high | **$80** (8 plans) | $145–174 | $258 | $644 | $459 |
| All DeepSeek low | **$50** (5 plans) | $116 | $159 | $405 | $268 |
| All DeepSeek max | **$130** (13 plans) | $261 | $446 | $1,189 | $896 |

\* Multiple Go plans need separate workspaces or accounts, one Go subscription per workspace; OpenCode's terms on
stacking were not verified. Go's 12-month term is $108/year ($9/month), which lowers these totals another 10%.

### OpenCode Go

- **Go $10/month:** one shared monthly allowance: $100 of DeepSeek V4.1 Flash or $60 of Muse Ember 1.1. **Go Plus
  $40/month:** $200 DeepSeek / $240 Muse. **Go Teams $20/member/month:** only $105 DeepSeek / $65 Muse, poor value for
  one person.
- At most 20% of the allowance in 5 hours and 50% in a week. `Use balance` pays overage at OpenCode Zen rates (DeepSeek
  currently 20% below off-peak list; Muse at list).
- DeepSeek costs double Monday–Friday 01:00–04:00 and 06:00–10:00 UTC; Muse has no peak price. The costs above assume
  off-peak DeepSeek.
- A workspace's API keys share one allowance, so extra keys do not add capacity. Go Teams is the official multi-member
  path; separate Go plans ($10) are much better value for DeepSeek than Go Plus ($40 for $200 DeepSeek versus four Go
  plans giving $400).

### Malibu Unlimited

- **$29 per seat per month** ($290/year), DeepSeek V4.1 Flash 1214 only, 5 concurrent streams per seat, no monthly token
  cap and no 5-hour or weekly lockout.
- Full-speed allowance: **8M weighted units per rolling 24 hours per seat** (1× output and reasoning, 0.25× uncached
  input, 0.005× cached input). Past that, requests move to a slow lane of 400k–200k units/hour per seat, with retryable
  HTTP 429s, but no overage bill.
- Multiple seats can be stacked on one account and the same API key; that adds both allowance and concurrency. At 300
  leads/day, the seats in the table above keep the measured usage inside full speed; under-seating sends a 22.9M-unit/day
  quality mix into a slow lane of only 4.8–9.6M units/day per seat.
- Plan rules: one person per seat, no sharing keys among a team or organization, no resale, and no using a seat as the
  backend of a product or service other people use. If this CRM is considered a production app backend, confirm with
  Malibu before relying on seats; misuse can mean slow lane, revoked keys or ended subscription.

### Tarka Unlimited and pay-as-you-go

- **Tarka Unlimited $10/seat/month** (US; NPR 1,499 in Nepal, ₹949 in India, €9.50 in Germany), DeepSeek V4.1 Flash
  only, 5 concurrent requests per seat (up to 20 when capacity allows), no monthly token cap.
- The fair use policy explicitly forbids "automated bulk workloads such as scraping, mass translation, continuous
  dataset or synthetic data generation, unattended batch pipelines or sustained benchmarking" and says to use a standard
  pay-as-you-go key for batch and high-volume workloads. A 300-leads/day unattended CRM pipeline violates the Unlimited
  seat rules.
- **Tarka PAYG** is allowed for batch: DeepSeek V4.1 Flash **$0.03 input / $0.004 cached / $0.12 output per 1M tokens**.
  Its PAYG cost for the DeepSeek agents is in the table above (quality $142, budget $87, all DS high $258, all DS low
  $159, all DS max $446); for Mixes that include Muse, the Muse part stays on OpenCode Go.

### Vercel Token Pass

- **Token Pass $5 per team per month** gives one shared monthly allowance covering **$50 of DeepSeek V4.1 Flash at
  off-peak list price** (the allowance is $100 across featured models, but DeepSeek uses a 2× tier multiplier).
  **Token Pass Plus $20/team/month** covers $100 of DeepSeek list usage and removes the 5-hour window.
- Base $5 has a fixed 5-hour window capped at 20% of the allowance ($10 of DeepSeek list usage per 5h). DeepSeek is
  billed at flat off-peak prices 24/7 with no peak surcharge; featured models have zero data retention. No Muse Ember.
- Billed per team: all members, API keys and OIDC tokens share the allowance and 5-hour window. Adding members or Pro
  seats ($20/seat) does not add separate passes or allowance. One Token Pass per team; Hobby can buy it standalone
  ($5/month), one Hobby team per account.
- When the allowance runs out, standard credentials fall back to AI Gateway credits at list price; a Token Pass-scoped
  key fails with 429/403 instead. The Vercel column above assumes Token Pass Plus ($20) plus AI Gateway fallback at list
  for the remaining DeepSeek and Go for Muse; a base $5 pass plus fallback costs more once usage passes $50 (about $35
  more for the quality mix).
- Token Pass terms (§8) say Vercel may cancel Token Pass and remove unused credits without notice or refund if it
  reasonably believes it is misused, including **creating multiple accounts or teams to bypass usage or 5-hour limits**.
  Stacking Vercel passes is therefore not a valid replacement for multiple subscriptions. One pass is also small at
  300 leads/day: $50 covers only about 1,090 quality-mix leads/month (~36/day).

### Recommendation

- **Tarka Unlimited: not for this workload.** The fair use policy bans automated batch pipelines outright.
- **Malibu Unlimited is the better of the two Unlimited subscriptions.** 2–3 seats for DeepSeek plus OpenCode Go for
  Muse costs $123 (quality) or $98 (budget) per month, versus $268 or $161 on OpenCode Go Plus + balance. Confirm
  Malibu's "one person per seat / no production app backend" terms first.
- **Tarka PAYG + Go for Muse** is the cleanest single-provider compliant alternative: $178 quality / $127 budget.
- **If multiple OpenCode Go subscriptions are permitted**, 5–8 Go $10 plans ($50–80/month) beat every other option,
  including Malibu; this depends on OpenCode allowing those separate workspaces or accounts. Without stacking, Go Plus
  + balance is the simplest; for the 84% or all-Muse setups Go Plus alone fits at $40/month.
- **Vercel Token Pass is not competitive at 300 leads/day** because one team's shared allowance is only $50–100 of
  DeepSeek and stacking teams is prohibited; it is useful for small volume or a team sharing a first $50/month.

Sources checked 2026-12-27: [Vercel Token Pass](https://vercel.com/docs/ai-gateway/token-pass),
[Vercel Token Pass billing](https://vercel.com/docs/ai-gateway/token-pass/billing),
[Vercel Pro plan](https://vercel.com/docs/plans/pro-plan), [Tarka Unlimited fair use](https://tarkahq.com/legal/unlimited-fair-use/),
[Tarka pricing](https://tarkahq.com/pricing/), [Malibu Unlimited](https://malibu.tech/unlimited/),
[Malibu terms](https://malibu.tech/terms/), [OpenCode Go docs](https://opencode.ai/docs/console/go/).
