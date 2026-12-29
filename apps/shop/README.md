# waku-cf-poc-shop

A demo storefront for a print shop, on Waku with Obelism Stet (`@obelism/stet`)
and Shopify. Its shopping flow follows a Next.js 16 app. Live at
https://waku-photo-studio.obelism.studio.

**A real shop needs a per client rate limit on uncached requests**: filtered and
paged views, made up params, search and `/_image` all render or resize on demand.
The demo only limits the last.

## Setup

`apps/shop/.env.local` (gitignored) is the original app's env file. The Worker
gets only what `scripts/secrets.ts` lists: the Storefront domain and public
token, the Content delivery token, space and environment, and a webhook secret
that the script generates into `e2e/.env`. Admin and management tokens stay
local.

```sh
npm install
npm run build -w waku-cf-poc-shop
cd apps/shop
node scripts/secrets.ts /tmp/shop-secrets
npx wrangler deploy --secrets-file /tmp/shop-secrets
rm /tmp/shop-secrets
npm run e2e # changes one price in the test store, and puts it back
```

The e2e tests need `SHOP_URL`, the address the Worker is deployed at: put it in
`e2e/.env`, as in `e2e/.env.example`.

Run e2e after a stack of PRs, not for each (see "Tests" in the root README). It
covers what only the shop has: cache modes and headers, `404`, `robots.txt`,
Content from the custom domain, the pages in a browser, the cart, and one price
change in Shopify, up and back. It needs `agent-browser` and the Admin API
credentials in `.env.local`, and logs each store change in
`e2e/store-changes.log`. A run that is killed during the price test leaves
`forest-road` one off.

## Routes and caching

| Route                                 | Render  | Page cache                              |
| ------------------------------------- | ------- | --------------------------------------- |
| `/`                                   | dynamic | 300 s, swr 1 day                        |
| `/collections`                        | dynamic | 300 s, swr 1 day                        |
| `/collections/[handle]`               | dynamic | same, keyed on `sort_by`                |
| filtered or paged views               | dynamic | none, uncached Storefront reads         |
| `/products/[handle]`                  | dynamic | same, keyed on `Size`, `Paper`, `Frame` |
| `/cart`                               | static  | the cart is fetched by the browser      |
| `/404`                                | static  |                                         |
| `/api/cart`, `/api/predictive-search` | gateway | `private, no-store`                     |
| `/_image`                             | gateway | see [Images](#images)                   |
| `/api/webhooks/shopify`               | API     | none                                    |
| `/api/stats`                          | gateway | none, bearer token                      |
| `/api/revalidate-content` (`POST`)    | gateway | none, bearer token                      |

The bearer token of each is the HMAC-SHA256 of `stats` or `revalidate-content`,
keyed with the webhook secret.

- **Data** replaces `"use cache: remote"` with `defineData`, under the same
  tags. Shopify data lives a day, since webhooks invalidate it.
- **Page and Content lifetimes are 300 s** because no webhook tells us that
  Content changed.
- **Search params**: only the option names of the catalog and `sort_by` are part
  of a cache key. Price ranges, filter combinations and cursors are unbounded,
  so a request with one is rendered without the page cache (`uncachedParams` in
  `src/page-cache.ts`), as is a made up `sort_by`.
- **Option values** are listed in `src/page-cache.ts`. Any other value, `?Size=x1`
  say, is rendered without the page cache, so it makes no entry. Uncached rather
  than dropped, so that a value the store adds works before the list has it; it
  is only not cached until then. Uncached requests need a per client rate limit.
  A repeated param (`?Size=a&Size=a`) is not cached either.
- **A new product** is in no cached list, so product webhooks also invalidate
  `products-index`, which every list and collection result carries.
- **The cart** is read from its cookie in the browser only. No cached HTML or
  payload holds cart data.
- **The layout is static**, so the navigation is hardcoded.

## Images

Every image goes through `/_image` (`src/lib/images.ts`): this store's
files on `cdn.shopify.com`, and Content's assets. Shopify picks AVIF, WebP or
JPEG and needs no `quality`; Content gets 75. An image from another host or
path is a `400`: add a source for it. A Content asset's path has no space in it
(`/assets/{id}/{file}`), so any asset on that host passes.

Images that are not cached are limited to 1000 a minute per client and location
(`ratelimits` in `wrangler.jsonc`).

`sizes` follow the CSS, so change them together. One image per page has
`priority`:

| Page                    | Priority image                                         |
| ----------------------- | ------------------------------------------------------ |
| `/`                     | An image at the top of the header, else the first card |
| `/collections`          | The first card                                         |
| `/collections/[handle]` | The image of the series story, else the first card     |
| `/products/[handle]`    | The first media                                        |

On a product page the carousel's and the grid's first image are one file, one of
them hidden by CSS. The carousel's is eager and preloads it for both.

The route's rules are unit tests. `e2e/image.test.ts`, part of `npm run e2e`,
checks what needs Cloudflare: the format per `Accept`, also when asked at once,
and the cache hit. It only reads, needs no secrets, and can run alone:

```sh
SHOP_URL=https://… node --test e2e/image.test.ts
```

## Webhooks

`src/lib/webhook.ts` maps `products/*` and `collections/*` to tags.
`SHOPIFY_WEBHOOK_SECRET` is what they are verified with.

`scripts/secrets.ts` generates a random one, which only the tests can sign with.
**For webhooks Shopify sends, set it to the signing secret of whoever registered
them**: the app's client secret for an app's subscriptions, or the key shown
under Settings, Notifications, Webhooks for ones made there.

A product page links to the product's series, its first collection. Adding a
product to a collection that sorts before that one changes the link, but the page
has no tag of a collection the product was not in, so only `products/update`
refreshes it, not `collections/update` alone.

## Content in the same zone

The shop's domain is in the same zone as Content's delivery API, which is behind
a Worker route there. Hence `global_fetch_strictly_public` (see "A source in the
same zone" in the root README), and `deliveryOnly`, which fails a 404 that is not
the API's rather than letting it read as "no such page". `e2e/http.test.ts`
reads Content again from the custom domain only (`SHOP_DOMAIN` overrides it).

## Settling

After a change, Shopify's Storefront API answers a repeated query old and new in
turn for a while (see `docs/platform-findings.md`). For two minutes after a
webhook (`settle: 120`) data is cached for 15 seconds and pages for one, and
what was accepted is held, so **a page that showed the new value does not show
the old one again** (see "Settling" in the root README, also for what can still
do so).

- Product data reports each product's `updatedAt` as its version, so an older
  answer is refused and a newer one, such as an undone price, is taken at once.
- Collections, the series link and CMS content have no version: an answer that
  was already replaced is refused. **A membership change that is undone within
  two minutes shows when those two minutes are over.**
- Shopify has once answered a new `updatedAt` with an old `priceRange`, before
  the complete answer. Were that to come after it, it would be taken.
- A page's HTML and its navigation payload are cached apart, so one can be
  about a second behind the other.
- The home grid uses `products`, not `search`: `search` leaves products out for
  minutes after a bulk change. **Unlike `search`, and so unlike the original,
  `products` also lists products with the `seo.hidden` metafield.** This store
  has none. Filtering them needs a metafield definition that the Storefront API
  may read.
- `settle: 120` makes every settling page render about once a second under
  traffic, the home grid with all 81 products included.

The e2e price test follows the change as a page and as a client navigation, and
fails on an old answer in the 20 seconds after the new one appeared. What
Shopify itself does after a change is in `docs/platform-findings.md`.

## Search engines and framing

`shopConfig.site.url` (`src/lib/config/index.ts`) is the base of canonical, Open
Graph and JSON-LD URLs. `isIndexable` there is off, so `robots.txt` disallows
everything: this is a demo. On, it gives the
original's rules, without a sitemap, which is not ported.

Every response may only be framed by the shop itself: `src/gateway.ts` for what
the Worker answers, `public/_headers` for assets.

A stylesheet of a client component that first renders after the HTML shell is
only preloaded, and applies on hydration. So the series story sits outside the
`Suspense` boundary of the collection results.

## Left out

Customer account, search page and markdown routes, blog, policies, sitemap,
llms and manifest, CMS editing and drafts, analytics, Vercel packages, Improve
tests (the control renders). Quick shop is built but off, as in the original:
nothing passes its label.

Also gone with them: the `Index` navigation item and `SearchAction` in the site
schema. Search suggests products only, without a results page. The content in
Obelism Content still links to `/works` and `/about`, pages outside this port,
which are 404 here; the content is left alone. Of Hydrogen's routes
only cart and predictive search are served.

## Code

Components, CSS modules and Shopify operations keep the original's paths and
formatting (each copied directory has its `.oxfmtrc.json`). `next/*` is replaced
by Stet's `Image` (re-exported in `components/ui/image.tsx`),
`components/ui/link.tsx` and
`lib/router/client.ts`.

## License

The shop is derived from Vercel's Shopify template, which is MIT licensed:
[`LICENSE`](LICENSE) holds its notice. The interface icons in `public/icons` are
from Lucide, under [their license](public/icons/LICENSE). The Shop Pay logo on
the buy button and the social network marks of the footer belong to their owners
and are not covered by either license.
