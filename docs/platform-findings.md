# Platform findings

Measured on 2026-12-27 with `probe/`, a Worker without Waku: an uncached
gateway calling a cached `Data` entrypoint through `ctx.exports`, with
`cache.cross_version_cache` on. Rerun with `node probe/run.mjs` and
`node probe/versions.mjs <run>`, once before and once after a deploy. Both need
`PROBE_URL`, where you deployed it, and `PROBE_TOKEN`, the value of that secret.

| Question                                                    | Result                                                                |
| ----------------------------------------------------------- | --------------------------------------------------------------------- |
| Does an entry survive a deploy?                             | Yes: `HIT`, no source call, body written by the previous version      |
| Can one entry opt out?                                      | Yes: with the version id in `ctx.props` it is a `MISS` after a deploy |
| `invalidate()` with `stale-while-revalidate`                | First request still gets the **old** value (`UPDATING`)               |
| `invalidate()` without it                                   | First request gets the new value (`EXPIRED`)                          |
| ... when nothing changed                                    | Conditional request, `304`, `REVALIDATED`                             |
| ... when the source is down, with `stale-if-error`          | Old value (`STALE`), new value on the first request after recovery    |
| `purge()` when the source is down                           | Error: nothing is left to fall back on                                |
| Can the entrypoint tell a refresh from a miss?              | Yes: a refresh carries `If-None-Match`                                |
| Can another entrypoint invalidate `Data`?                   | Yes, through an RPC method on `Data`                                  |

## Consequences

- Data uses `max-age` and `stale-if-error`, never `stale-while-revalidate`.
- `purge()` empties only the cache it is called on, not what the app keeps
  elsewhere: a removal has to be recorded, or the KV copy brings it back.
- Pages do use `stale-while-revalidate`; a webhook purges them after it has
  invalidated the data.
- A page rendered from `STALE` data must get a short TTL, or it keeps the old
  value for its own full TTL.

## A refresh that fails

Measured 2026-12-29 on `workers.dev`: a cached entrypoint answering `max-age=5`,
which after 8 seconds throws or answers `500` or `503`, asked for up to 8
minutes.

| `stale-if-error` | What is served                                          |
| ---------------- | ------------------------------------------------------- |
| left out         | The old response (`STALE`), for as long as it was asked |
| `0`              | The error, from the first request after `max-age`       |
| `30`             | The old response for 30s after `max-age`, then error    |

The same for all three failures, with the directive in
`Cloudflare-CDN-Cache-Control` or `Cache-Control`. With
`stale-while-revalidate` the old response is served within its window
(`UPDATING`) and the table applies after it. So a lifetime that must end on
errors says `stale-if-error=0`.

## Eventually consistent sources: Shopify's Storefront API

Measured with a store on 2026-12-27. After publishing or unpublishing a product,
**one repeated query answers old and new in turn for up to about 30 seconds**,
seen with no Worker in between. Time since the change, for one unpublish:

```
product(handle)  new 0.1s, old 1.5s, new 2.2s, old 4.7s, new 5.3s, old 6.0s, new 6.6s,
                 old 14.3s, new 14.9s, old 20.7s, new 21.3s
```

- A list query (`products(first: 100)`) flipped the same way, up to 31s. In some
  runs a query answered old for up to 19s and then stayed new.
- A query that had not been asked before usually saw the change within a second,
  so it says nothing about what a repeated one gets.
- Price, stock and collection membership behaved alike: the Worker read old
  values 2 and 12 seconds after a webhook.
- A second purge 10 seconds after the first did not help: either read can get the
  old answer, which was then cached for its full life. Hence the settling window.
- The window alone lets a page go back to the old state for one 15s life within
  it. Seen once in three runs of the shop's tests: a product added to a
  collection showed after 3s, was gone from 19s to 33s, and was back from then
  on. Hence the hold on what was accepted.

### Which answers are old: `updatedAt`

Measured 2026-12-28 with five query shapes (`product(handle)`, two
`collection(handle)`, `products(first: 100)`, `search`), each repeated for 45s
after a change and after its undo: price and stock 4 and 2 to 3 times each way,
publication and collection membership 4 times each way.

`Product.updatedAt`:

- **No old answer carried a newer one** than a new answer, in any run.
- Moves on a price change, on a stock change (tracked and sold out, and back) and
  on publishing again: the republished product was newer than before it was
  unpublished (four of four).
- Does not move on collection membership (eight of eight).
- Was equal with different content once: for 5s after a price change one
  `product(handle)` answered the new `updatedAt` and variant price with the old
  `priceRange.minVariantPrice`. This came before the first complete answer and
  never after it.

`Collection.updatedAt`:

- Does not move when a member's price, stock or publication changes.
- Moves on membership, but once a query answered the new one with the old
  members.

So a product's `updatedAt` can tell an older answer from a newer one, and equal
ones say nothing. The shop uses the former and no collection version.

### A list under a bulk change

Measured 2026-12-28, about 950 answers after each of four price changes to all
81 products, first with `search(query: "*", sortKey: RELEVANCE)` and then with
`products(first: 100)`:

|                                  | `search`        | `products`      |
| -------------------------------- | --------------- | --------------- |
| Answers with products left out   | 622 of 3,799    | 0 of 3,867      |
| Last old price after the changes | 9 to 12 s       | 15 to 18 s      |
| Answers mixing old and new       | 0               | 4, in one round |

- `search` left out 8 of 81 on and off from 11 to 40s in one round, and 2 from
  70s until past 150s in another.
- Without a `query`, `products` listed the same 81 products in the same order as
  that `search`.
- No old price came with a newer `updatedAt`, so versions per product are enough
  to refuse a mixed list.

## Same-zone `fetch()` skips Worker routes

The shop on a custom domain got a `404` from the Content API, whose path is a
Worker route in the same zone: the request went to the Worker that has the
hostname as custom domain instead. The same code was served by the route when the
visit came through `workers.dev`. `global_fetch_strictly_public` fixes it.

## Placement: a cache hit still travels to the placed region

Measured 2026-12-29 with `probe/placement`: a visitor in Amsterdam, a Worker
placed at `aws:us-west-2` (it ran in Seattle), and one without placement. Three
rounds of 60 requests each, over a warm connection; the medians of the rounds.
Every `/page` was a `HIT`.

| Setup                                                          | Cached page   | Uncached page |
| -------------------------------------------------------------- | ------------- | ------------- |
| No placement                                                   | 19 to 28 ms   | 14 to 25 ms   |
| Placed                                                         | 313 to 352 ms | 315 to 321 ms |
| Front without placement, service binding to the placed Worker  | 20 to 28 ms   | 302 to 310 ms |

- The gateway is the default entrypoint and is not cached, so placement moves it,
  and every hit goes there and back.
- The cache of an entrypoint is asked before placement. So a front that calls the
  cached entrypoint over a service binding gets the hit near the visitor, and an
  uncached page takes no longer than without it.
- Stet does not support such a front. The props of a service binding are fixed
  in its config, while `App` gets the version and host of each request in them.
  `onRequest`, `bypass`, the routes and the static files would have to move to
  the front, as a second Worker to deploy in step with the app.

To run it, deploy `placed.jsonc` first, then `near.jsonc` and `front.jsonc`, each
with a secrets file that has `PROBE_TOKEN`. Delete them in reverse.

## Empty 500s from loopback calls on a first deploy

For the first seconds of a new Worker, a `ctx.exports` loopback call can be
answered with a `500` with an empty body while the entrypoint never runs: no
invocation is logged for it.

- To `App`: the visitor gets the empty `500` (`cf-cache-status: BYPASS`). Only
  seen on `/collections`, on three of five first deploys, 1 to 8 requests each
  time.
- To `Data`: the render fails with `DataUnavailableError` and no reason.

Not seen on a later deploy of the same Worker (1600 requests). The cause inside
the platform is unknown. Stet goes around it: see "When an entrypoint does
not run" in the README.

## Caching resized images

Measured on 2026-12-28 on `workers.dev`, with a Worker that fetched Shopify's
CDN, which resizes and picks AVIF, WebP or JPEG by `Accept`.

| Mechanism                                  | Result                                                             |
| ------------------------------------------ | ------------------------------------------------------------------ |
| Cached entrypoint, format in `ctx.props`   | `HIT` in 3 to 6 ms, kept over a deploy, tiered, collapses requests |
| Subrequest, default or `cacheEverything`   | `HIT` in about 10 ms, but it is the source's zone that keeps it    |
| ... with `cache: 'no-store'`               | Still `HIT`: the source's cache is not ours to skip                |
| Cache API (`caches.default`), key per format | `HIT` in about 5 ms, but only in one data center                   |

The route uses a cached entrypoint.

**Subrequests of one URL do not keep `Accept` apart.** From an uncached
entrypoint, 54 requests in every order of `Accept` all got the right format.
From a cache-enabled one, a few in 54 got the answer to another `Accept`: AVIF
for `*/*` among them. `cache: 'no-store'` (and `cf.cacheTtl: 0`, `cf.vary`,
`cacheEverything`) fixed that for requests one after the other, but not for
concurrent ones: 4 of 729 were still wrong. With a param per format in the
upstream URL, none of about 1900 cold concurrent requests was.

About once in 200 cold requests, before that param, a cache-enabled entrypoint
was invoked with the URL of the upstream subrequest instead of its own, and
refused it. The gateway treats that `400` like an entrypoint that did not run,
and the entrypoint only takes its own URL.

### Shopify does not always give WebP

With `Accept: image/webp,*/*`, a direct request to Shopify's CDN answers JPEG for
some files and widths: 36 of 81 files at 256 wide, 16 at 750, 27 at 1920. The
same bytes come with and without the `accept` param, on a URL never asked before,
and with `format=webp`. AVIF was given when asked for. It is not always the
smaller one: for one of them (`forest-road`, 256 wide, 36,559 bytes as JPEG) a
WebP made here from the 1920 wide file was 30,918 bytes at a little less
distortion (SSIM). Nothing on our side changes it.

## Found while building on Waku 1.0.0-rc.8

- `notFound` during a client navigation is a `200`; the `404` is only in the
  `INTENT` row of the RSC payload. Every payload has `INTENT` as a reference to a
  row, which holds `"$undefined"` when there is none.
- A page answered `503` on a conditional refresh stays in the cache: `UPDATING`
  within `stale-while-revalidate`, `STALE` after it. A `304` gives `REVALIDATED`.
- A `304` updates the stored `Cache-Control` and nothing else (measured
  2026-12-28). Other headers keep the values of the `200`, new ones are not
  added, and a lifetime set with `Cloudflare-CDN-Cache-Control` stays as it was.
  An entry whose headers have to change needs another `ETag`. Before that was
  done, data and pages stored while settling stayed short-lived for as long as
  their content did not change.
- Cloudflare removes the `ETag` of `text/html` on its way to the browser, strong or
  weak, compressed or not, on `workers.dev` and on a custom domain (measured
  2026-12-31). `Cache-Control: no-transform` keeps it, but turns compression off.
  `Last-Modified` stays, but can't tell apart two renders in one second. Other
  types keep a weak `ETag` when compressed.
- A response without a `Content-Type`, as Waku's RSC payload, is not compressed:
  53.7 KB, where the brotli HTML of the same page was 16.1 KB (measured
  2026-12-31).
- A Worker that no longer has a `queue` handler cannot be deployed while it is
  still a consumer of a queue: remove the consumer first.
- A render error after streaming started is a `200`; the only signal is
  `console.error('Error during rendering:', ...)`.
- A page opened with a param that is not allowed (`?utm_source=x`) hydrates from
  the inlined payload without refetching or logging errors.
- `waku dev` does not join wrangler's dev registry, so a Worker behind a service
  binding has to run as an auxiliary Worker of the Vite plugin.
- React `cache()` works in a linked workspace package: identical calls in one
  render fetch once.
- For about 20s after a deploy, a loopback call can reach `App` on another
  version than the gateway, in both directions. Seen as `BYPASS`, confirmed by
  the logged outcome.
