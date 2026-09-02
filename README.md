# Winning Product System

A product research and launch system for a Shopify dropshipping store fulfilled
through CJdropshipping.

It discovers candidate products from CJ's catalog, scores them against demand,
economics, fulfilment and competition, explains the score, and turns a chosen
product into a professionally written Shopify listing with its CJ fulfilment
mapping intact.

```
Find winning products → Analyze → Add to Shopify → Connect CJ
```

---

## The one rule that shapes everything

**The system never invents a number.**

When a data source cannot supply a metric, that metric is recorded as
*unavailable*, its scoring component is dropped, and the remaining weights are
redistributed. It is never scored as zero, and never filled with a plausible
default. "Unknown" and "bad" are different claims, and conflating them buries
well-sourced products beneath ones with no data at all.

The consequences run through the whole codebase:

- A missing shipping quote is shown as *"Unavailable — no CJ freight quote"* in
  the profit breakdown, not as `$0.00`.
- A failed CJ stock lookup never unpublishes a product. Only an affirmative zero
  from CJ does.
- Score cards display a dashed rail for unmeasured components, not an empty bar.
- The AI is asked to *assess supplied facts*, never to supply facts. Its prompts
  forbid invented specifications, testimonials, review counts and certifications.

---

## Architecture

```
src/
  lib/
    env.ts               Credential loading; every integration reports its own status
    errors.ts            Error taxonomy (not-configured vs. genuine failure)
    http.ts              Retry, token-bucket rate limiting, DB-backed response cache
    logger.ts            Structured logging with credential redaction
    db.ts                Prisma client (driver adapter)
    database-url.ts      Makes CLI and runtime resolve the same SQLite file
    enums.ts             Product lifecycle states and legal transitions
    settings.ts          Persisted economics assumptions
    queries.ts           Read models for the dashboard

    cj/                  CJdropshipping API v2 client
      endpoints.ts       Endpoint paths, rate limits, cache TTLs
      types.ts           Zod schemas normalising CJ's loose JSON
      client.ts          Auth lifecycle, search, detail, inventory, freight, connect

    shopify/             Shopify Admin GraphQL (no REST)
      client.ts          Cost-aware throttling from throttleStatus
      products.ts        productSet-based creation, prices, shop context
      inventory.ts       Stock activation and absolute quantity sync
      collections.ts     Idempotent collection lookup/creation

    scoring/engine.ts    Transparent weighted scorer with availability reweighting
    economics/calculator.ts  Profit, break-even, max CPA — all assumptions visible
    signals/             Pluggable market-signal providers
    ai/analyst.ts        Product analysis and listing generation

    pipeline/
      discovery.ts       Search → hydrate → signals → economics → score → persist
      import.ts          Listing → Shopify draft → mapping → CJ connect → stock
      sync.ts            Inventory protection, price drift, momentum loss
      lifecycle.ts       Status transitions and the audit trail

  app/                   Next.js App Router (dashboard, catalog, detail, settings)
  components/            Score indicators, product cards, charts, forms
scripts/                 doctor, run-discovery, run-sync
```

**Stack:** Next.js 16 (App Router) · TypeScript · Prisma 7 · SQLite (Postgres-ready) · Recharts · Zod

---

## Getting started

```bash
npm install
cp .env.example .env      # then fill in credentials
npm run db:push           # create the database + generate the Prisma client
npm run db:seed           # optional: demo products, so the UI is not empty
npm run doctor            # verify every integration with a real call
npm run dev               # http://localhost:3000
```

**This is a private tool that runs on your own machine.** It is not a Shopify
theme or app and does not appear inside your Shopify admin. It *talks to*
Shopify: products it creates show up under Products in your store, as drafts.

`npm run db:seed` inserts six demo products so the dashboard has something to
show before CJ credentials work. They are titled `[DEMO]`, a banner marks them,
and `npm run db:seed -- --clear` removes them. Their supplier facts are invented,
but their scores are computed by the real engine — including a product capped at
20 for zero stock and one whose demand was never measured.

`npm run doctor` is the fastest way to find a configuration problem: it makes a
live call per integration rather than only checking that a variable is set.

### If something goes wrong on first run

**`Cannot find module '.prisma/client/default'`** — the Prisma client has not
been generated. `npm install` normally does this via the `postinstall` hook; if
it was skipped (`--ignore-scripts`, or an interrupted install), run:

```bash
npm run db:generate
```

**`better-sqlite3` fails to build on Windows** — npm could not find a prebuilt
binary for your Node version and tried to compile from source. Either install
[Node.js LTS](https://nodejs.org) (which has prebuilds) or install the
[Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
with the "Desktop development with C++" workload.

**The database looks empty after `db:seed`** — check that `DATABASE_URL` in
`.env` matches `.env.example`. The app and the Prisma CLI resolve relative
SQLite paths against the project root so they always open the same file, but a
hand-edited absolute path can point elsewhere.

### Required credentials

| Variable | Where to get it | Without it |
|---|---|---|
| `CJ_EMAIL`, `CJ_API_KEY` | [developers.cjdropshipping.com](https://developers.cjdropshipping.com) → API key (**not** your password) | No discovery, cost, stock or fulfilment |
| `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_TOKEN` | Shopify admin → Settings → Apps → Develop apps → Admin API token (`shpat_…`) | Cannot create or sync products |
| `ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) | **Optional.** No written analysis; listings fall back to supplier data. Scoring, discovery, import and sync all still work |
| `TRENDS_PROVIDER` + key | SerpApi or DataForSEO | Demand and trend components excluded and shown as unavailable |
| `JOB_SECRET` | Any random string | `/api/jobs/*` refuses all requests |

Required Shopify scopes: `write_products`, `read_products`, `write_inventory`,
`read_inventory`, `read_locations`.

### Getting the right Shopify token

`SHOPIFY_ADMIN_TOKEN` must be an **Admin API access token**, which starts with
`shpat_`. It is easy to grab the wrong credential, because the same app settings
page also shows two others:

| Credential | Prefix | What it is | Use it here? |
|---|---|---|---|
| Admin API access token | `shpat_` | Direct API access for this one store | **Yes** |
| API secret key | `shpss_` | App secret for the OAuth handshake | No |
| API key / Client ID | (plain hex) | Public app identifier for OAuth | No |

The Client ID and secret are only needed if you are building a *public* app that
performs the OAuth authorization-code exchange against many stores. For a custom
app on a single store, Shopify hands you the access token directly and no OAuth
flow is involved.

To get it: Shopify admin → **Settings** → **Apps and sales channels** →
**Develop apps** → your app → **API credentials**. If the app has not been
installed yet, click **Install app** first — the Admin API access token only
appears after installation, and it is revealed **once**. Configure the scopes
listed above under **Configuration** before installing.

The system runs with any subset of these. Unconfigured integrations are reported
on the dashboard and in Settings, with the exact variables that would enable them.

### Deploying on PostgreSQL

1. `provider = "postgresql"` in `prisma/schema.prisma`
2. Swap `@prisma/adapter-better-sqlite3` for `@prisma/adapter-pg` in `src/lib/db.ts`
3. Point `DATABASE_URL` at the server, then `npm run db:push`

No model definitions change — the schema stays on the intersection of both engines.

---

## How the Winning Score works

A transparent weighted model over nine components. Every component returns the
inputs it used and a sentence explaining its value, both stored with the score.

| Component | Weight | A high score means |
|---|---|---|
| Margin | 20% | More profit survives landed cost, fees and advertising |
| Demand | 15% | More measured search or category interest |
| Availability | 12% | Deeper, more reliable supplier stock |
| Shipping | 12% | Cheaper and faster delivery |
| Competition | 11% | Fewer established sellers |
| Trend | 10% | Interest growing rather than fading |
| Product appeal | 9% | Stronger impulse-buy and problem-solving characteristics |
| Saturation | 6% | Less worked-over by other dropshippers |
| Risk | 5% | Fewer fragility, delivery and acquisition concerns |

**Hard caps** encode the principle that fulfilment reality beats popularity:

| Condition | Score capped at |
|---|---|
| Negative net margin | 25 |
| Net margin below your floor | 55 |
| Zero supplier stock | 20 |
| Fewer than 20 units | 60 |
| Delivery beyond 30 days | 60 |

A viral product that cannot be shipped profitably does not rank. That behaviour
is pinned by tests in `src/lib/scoring/engine.test.ts`.

Each score also stores **data coverage** — the share of total weight backed by
real observations — surfaced as LOW/MEDIUM/HIGH confidence. A 90 built on two
signals is visibly weaker than a 75 built on nine.

Confidence weighs *which* components are missing, not just how much weight.
Losing both demand signals costs only 25% of the weight, which by coverage alone
would still read as high confidence — while in substance nothing is known about
whether anyone wants the product. Worse, weight redistribution means such a
product can outrank one with *measured but mediocre* demand, because it has
nothing dragging it down. The score is right to work that way; the confidence
label carries the caveat. A missing core component (demand, margin, or
availability) therefore caps confidence regardless of coverage.

### Why a scoring model and not ML

There is no sales history to train on. A model fitted to nothing would be
guessing with extra steps, and its guesses would be unexplainable. The schema is
built so this changes later: `ProductScore`, `MarketSignal`, `TrendPoint`,
`PriceHistory` and `InventoryHistory` are append-only time series, and
`OutcomeMetric` records realised units, revenue and profit against the score that
was predicted at the time. Once enough rows accumulate, prediction and outcome
can be compared directly and the heuristic replaced — `scorerVersion` on every
row keeps old scores interpretable after the formula changes.

---

## Running without an AI key

`ANTHROPIC_API_KEY` is optional. Everything that decides *which* products are
worth testing works without it, because the scoring engine never calls a model:

| Works without a key | Needs a key |
|---|---|
| Product discovery from CJ | The written "why this product" analysis |
| The full Winning Score and every subscore | Model-estimated impulse-buy, differentiation, market size |
| Profit, break-even, max ad spend | Generated brand copy, benefits and FAQ |
| Shopify import, variant mapping, CJ connection | |
| Inventory sync and out-of-stock protection | |

Without a key, listings are built from supplier data alone: the keyword-stuffed
title is cleaned up ("2024 New Hot Sale Portable Mini USB Blender Cup Wholesale"
becomes "Portable Mini USB Blender Cup"), the material, weight and variant
options CJ reported become real specifications, and tags come from actual
attributes.

Benefits and FAQ entries stay **empty**, because writing those means making
claims about the product rather than restating its data. An empty section is
the honest output; an invented one would be worse than nothing on a live
storefront. You can write them yourself in Shopify afterwards.

Two of the nine score components — `appeal` and `risk` — lean partly on model
judgements. Without a key they fall back to the measured inputs they also use
(price band, supplier reviews, weight, delivery window), so they still score.

---

## AI analysis

The model is asked to **assess supplied facts, never to supply facts**. Measured
data — cost, stock, freight, trend — always comes from an API. The model
contributes only qualitative 0-100 judgements (impulse-buy, differentiation,
acquisition difficulty), which feed the `appeal` and `risk` components and are
labelled as model estimates everywhere they appear.

Its prompts forbid inventing specifications, testimonials, review counts,
certifications, delivery times, and health claims. A fact sheet accompanies every
request listing what is **NOT MEASURED**, so the model can distinguish "unknown"
from "unmentioned" rather than filling the gap with something plausible.

**Structured outputs** constrain every response to a schema, so a malformed reply
is impossible rather than merely unlikely — replacing a regex JSON parse that
could quietly let a missing field through as `undefined`.

Cost control, in order of impact:

- **Threshold gating** — discovery only analyses candidates that clear a
  provisional score (default 60). A product whose margin already fails is never
  sent to the model.
- **Prompt caching** — the system prompt is long, identical across every product,
  and marked cacheable, so a research run pays for it once rather than per
  product. Cache hits are reported in Settings.
- **Prompt-hash reuse** — an identical set of facts reuses the stored analysis
  instead of re-asking the same question. Regenerating is explicit and opt-in.
- **Effort** — set `ANTHROPIC_EFFORT` (`low` … `max`) to trade thoroughness
  against spend. Left unset, the model's default applies.

Settings shows analyses run, tokens in and out, tokens served from cache, and an
estimated cost. The estimate uses published per-token rates and is labelled as an
estimate; for a model with no known rate it reports **Unpriced** rather than
`$0.00`, and `ANTHROPIC_RATE_OVERRIDE` supplies a rate without a code change.

**Generating analysis on demand.** Every product page has a *Generate AI analysis*
button, which matters most when you add the key after discovery has already run —
otherwise the existing catalog would stay permanently unanalysed. Generating an
analysis re-scores the product using the inputs stored with its previous score, so
the new score is directly comparable: the only thing that changed is the AI's
contribution.

---

## The import pipeline

Ordering is load-bearing:

1. Generate listing content (or fall back to cleaned supplier text)
2. Create the Shopify product **as a draft**
3. Write the variant mapping **locally**
4. Ask CJ to bind its variants to the Shopify variants
5. Sync stock from CJ
6. Publish — only if steps 4 and 5 both succeeded

Step 3 precedes step 4 deliberately. The local `VariantMapping` is what makes an
order fulfillable; if CJ's binding call fails we still know which supplier
variant backs which Shopify variant, and the connection can be retried without
recreating anything. The reverse order risks a live listing with no recoverable
link to its supplier.

Nothing reaches `ACTIVE` without a CJ connection and a successful stock sync.

---

## Inventory protection

`npm run job:sync` mirrors CJ stock into Shopify. The critical distinction:

- CJ **reports zero** → product is unpublished, flagged, and moved to `OUT_OF_STOCK`
- CJ **does not answer** → Shopify quantities are left untouched and the product
  is flagged for review

Treating an outage as zero stock would pull healthy products off sale every time
CJ hiccups.

---

## Scheduled research

```bash
curl -X POST https://your-app/api/jobs/daily \
  -H "Authorization: Bearer $JOB_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"keywords": ["posture corrector", "led strip light"]}'
```

Syncs live products first, then runs discovery, then purges expired cache. With
no keywords supplied it reuses the terms from recent successful runs.

Cost control is built in: responses are cached with per-endpoint TTLs (15 minutes
for stock, 12 hours for product detail, 7 days for categories), products analysed
in the last 20 hours are skipped, and AI analysis only runs for candidates that
clear the score threshold. Every run records its API-call and cache-hit counts,
visible on the Research runs page.

---

## Commands

```bash
npm run dev              # development server
npm run build            # production build
npm run doctor           # verify configuration with live calls
npm test                 # unit tests
npm run db:push          # apply schema
npm run db:studio        # browse data
npm run job:discover -- "keyword one" "keyword two"
npm run job:sync -- --prices
```

---

## What is verified, and what is not

**Verified against the live Shopify store:** the `productSet` mutation this
system sends creates a product with variants, SKUs, per-variant unit costs, SEO
fields, tags, metafields and `DENY` inventory policy; `inventoryActivate` and
`inventorySetQuantities` set stock levels. Every GraphQL document was validated
against the Admin schema, and the test product was deleted afterwards.

**Not yet exercised against a live CJ account:** the CJ client is written to the
documented API v2 contract, but no request has been made with real credentials.
Run `npm run doctor` once `CJ_EMAIL` and `CJ_API_KEY` are set — it reports which
endpoints answer. CJ revises its API surface without versioning the base path, so
every endpoint is overridable via `CJ_EP_*` environment variables
(see `src/lib/cj/endpoints.ts`) if one has moved.

**Estimates are estimates.** Profit figures depend on assumptions you set in
Settings — in particular the advertising allowance, which is a planning figure
and not a measured cost per acquisition. Scores rank opportunities to *test*;
they do not predict sales.
