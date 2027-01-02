# Obelism Stet

**Waku on Cloudflare, with fast pages and data that survives a deploy.**

[Website](https://www.obelism.studio/open-source/stet) ·
[Docs](https://stet.obelism.studio/docs/getting-started) ·
[npm](https://www.npmjs.com/package/@obelism/stet)

[![Pages of version 1 struck out above the cards of version 2, which stand on data blocks named boots, cap, tee and bag.](.github/images/hero.webp)](https://www.obelism.studio/open-source/stet)

Stet is an opinionated [Waku](https://waku.gg) setup for Cloudflare Workers.
Choose static, cached or dynamic per page. Your data stays cached when you ship a
new version, and keeps your pages up when its source is down or rate limited.

```sh
npm create @obelism/stet@latest my-app
```

It is early: expect the API to change before 1.0, and it works with one Waku
release candidate, `1.0.0-rc.8`, pinned exactly.

## Why Stet

![Three rows of bars over time. A static page is rendered at a deploy, a cached page now and then, a dynamic page at every request.](.github/images/pages.webp)

**Three kinds of pages.** Static pages change only when you deploy. Cached pages
are rendered on request and kept in Workers Cache. Dynamic pages render every time
and stream.

<table>
<tr>
<td width="50%" valign="top"><img src=".github/images/answers.webp" alt="A source answers 200, 500, 500 and 200. Visitors get the last good value while it fails."><br><b>A source that fails.</b> The last good value is served.</td>
<td width="50%" valign="top"><img src=".github/images/tags.webp" alt="The tag product:boots purges three pages that used it. The page of another product stays."><br><b>Fresh when something changes.</b> A webhook or a server action refreshes the data with a tag, and the pages that used it.</td>
</tr>
</table>

## In this repository

| Path                   | What                                         |
| ---------------------- | -------------------------------------------- |
| `packages/stet`        | Stet, published as `@obelism/stet`           |
| `packages/create-stet` | `npm create @obelism/stet`, and its template |
| `apps/docs`            | The landing page and docs, `stet-docs`       |
| `apps/example`         | Waku app, Worker `stet-example`              |
| `apps/shop`            | Shopify shop, Worker `waku-cf-poc-shop`      |
| `apps/source`          | Fake shop with a rate limit, `stet-source`   |
| `e2e`                  | Tests against the deployed Workers           |
| `probe`                | Platform measurements the design rests on    |

## Docs

The docs are for people who use the package: https://stet.obelism.studio. Their
text is in Obelism Content, and [`apps/docs`](apps/docs) is the site that shows
it, built with the package. This file is for those who maintain it.

[Getting started](https://stet.obelism.studio/docs/getting-started) ·
[Project files](https://stet.obelism.studio/docs/project-files) ·
[Pages](https://stet.obelism.studio/docs/pages) ·
[Data](https://stet.obelism.studio/docs/data) ·
[Revalidation](https://stet.obelism.studio/docs/revalidation) ·
[Rate limited sources](https://stet.obelism.studio/docs/rate-limited-sources) ·
[Images](https://stet.obelism.studio/docs/images) ·
[Gateway hook](https://stet.obelism.studio/docs/gateway) ·
[Deploying](https://stet.obelism.studio/docs/deploying) ·
[Limits](https://stet.obelism.studio/docs/limits) ·
[API](https://stet.obelism.studio/docs/api) ·
[Shopify](https://stet.obelism.studio/docs/shopify)

A change to the text is published in Content and needs no deploy. Without a
token the site runs on a small fixture: for the real text, put
`CONTENT_DELIVERY_TOKEN` and `CONTENT_ENVIRONMENT` in `apps/docs/.dev.vars`.
The content model is `apps/docs/content/content-model.json`.

Do you have an app already? See [Add Stet to an existing app](docs/existing-app.md).

## How pages are cached

A dynamic page is cached when it has a policy: an exported `pageCache`, or an
entry in `pages` of the app's `src/stet.ts`, which wins. `page-config.ts` reads the former from
the AST, `page-plugin.ts` hands it to the Worker as `virtual:stet/pages`, and
`routes.ts` has every route rule.

A request for a cached page is rebuilt from scratch before it reaches the cache.
The page is rendered completely before it is judged, and its `Cache-Tag` is the
union of the tags of all data it used.

Cached pages have an `ETag`, so a refresh is conditional: an unchanged page is a
`304`, and a render that fails is a `503`, which leaves the good page in the
cache. **A `304` only updates `Cache-Control`** (see
`docs/platform-findings.md`), so the `ETag` covers the body, the
`Cloudflare-CDN-Cache-Control` and the tags: when one of them changes, the page
is sent whole. The `ETag` of data likewise differs per state.

A cached navigation payload is sent as `text/x-component`, so that Cloudflare
compresses it, and with a weak `ETag`: a browser that still has it is answered
`304`. That updates the headers it has, but can't take one away: a header you stop
sending stays until the page changes. HTML is answered the same way, but Cloudflare
removes its `ETag` (see `docs/platform-findings.md`), so a browser gets it whole.

### Catch-all pages

A policy on a root `[...slugs]` page covers every path without a page of its
own. That includes what middleware answers, such as `/oauth/token` or a moved
page, which Stet can't see. A covered request loses its cookies and
`Authorization`, and its answer may be cached for everyone, unless its
`Cache-Control` says `private` or `no-store`.

Say which paths the policy covers with `match`. It gets the decoded path, as
`/a b` or `/`, the same for the HTML and its navigation payload. A path it
refuses is answered without the cache, with the request as it came. So is a path
with an encoded slash or one that can't be decoded. `match` is a function, so it
goes in `pages` of `src/stet.ts`, not in `pageCache`. On any route, a path that
escapes a letter, digit, `-`, `.`, `_` or `~`, as `/%61bout`, is never cached.

```ts
export default defineStet({
	pages: {
		'/[...slugs]': {
			maxAge: 300,
			swr: 3600,
			// Only what looks like a page. Leave out moved pages that middleware redirects
			match: (path) => /^(\/[a-z0-9-]*)+$/.test(path) && !/^\/(api|oauth)(\/|$)/.test(path),
		},
	},
})
```

A catch-all policy never covers `/.well-known`, with or without `match`. A page
file at a literal path there can have its own policy. A root catch-all with a
policy and no `match`, or one below only params such as `/[lang]/[...rest]`,
gives a warning in the build and in `waku dev`.

To stop made-up URLs early, keep one cached list of the paths that exist. Check
the slug against it before loading anything else, so a made-up path costs no source
call:

```tsx
const getPagePaths = defineData({
	name: 'page-paths',
	maxAge: 300,
	tags: () => ['page-paths'],
	load: () => listPagePaths(),
})

export default async function Page({ params: { slugs } }: PageProps<'/[...slugs]'>) {
	const path = `/${slugs.join('/')}`
	if (!(await getPagePaths()).includes(path)) {
		return requestNotFound() // from 'waku/router/server'
	}
	// Load and render the page
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
```

Revalidate `page-paths` when a page is added or removed. Every page that reads
the list carries its tag, so this renders them all again. A made-up path still
makes a 404 entry of at most 60 seconds, so keep the per client rate limit of
[Security](#security).

### Personal parts

A cached page is rendered without cookies, so a name or a cart count comes
separately: a `<Slice lazy>` of a `render: 'dynamic'` slice, or a request from
the browser. `apps/example/src/pages/cart.tsx` does the first. Waku fetches a
lazy slice when it mounts: neither `requestRefresh()` nor a client navigation
that keeps it mounted fetches it again. So give it a new `key` after a change,
and sign in and out with a full page load.

### What runs when

| The answer comes from    | `onRequest` and `bypass` run | Middleware and the render run | They see cookies and `Authorization` | `Cache-Control` to the visitor |
| ------------------------ | ---------------------------- | ----------------------------- | ------------------------------------ | ------------------------------ |
| The cache (hit)          | yes                          | no                            |                                      | Stet's                         |
| A render to cache (miss) | yes                          | yes                           | no                                   | Stet's                         |
| A bypass                 | yes                          | yes                           | yes                                  | the app's own                  |
| A route without a policy | yes                          | yes                           | yes                                  | the app's own                  |
| A file from the build    | only with `run_worker_first` | no                            |                                      | the assets'                    |

- When the cache refreshes a page in the background, middleware and the render run
  as on a miss, and nobody gets the answer.
- Stet's `Cache-Control` is `public, max-age=0, must-revalidate`, or
  `private, no-store` for a page that can't be stored, such as one with a
  `Set-Cookie`. An answer that gets a cookie from `onRequest` is made `private`,
  a `304` too, and the page itself stays cached.
- On a path with a policy, an answer that the app gives a `Cache-Control` with
  `private` or `no-store` is never stored, also when middleware gives it. The
  same goes for `CDN-Cache-Control` and `Cloudflare-CDN-Cache-Control`.
- A bypass or a route without a policy is never stored by Stet.
- With `run_worker_first`, a bypass renders a prerendered page live too.

Middleware does not run on a hit, and on a miss or refresh it sees no cookies.
So decide in `onRequest` what every visit needs, such as a cookie for an A/B
test or a redirect. Use `bypass` for what has to reach the app: draft mode, a
signed-in visitor, another format asked for with `Accept`.

```ts
export default defineStet({
	bypass: { cookies: ['session'], accept: ['text/markdown'] },
})
```

Cookie names match exactly. List every name, as a library may add a prefix or a
number, such as `__Secure-session` or `session.0`.

Middleware can only renew a session when the session cookie is in `bypass`. A
page rendered at build time also needs `run_worker_first`. Middleware that sets a
cookie on every request without one keeps a page out of the cache, so set such a
cookie in `onRequest`.

A path with a trailing slash, other than `/`, is not a cached page. It reaches
the app as it came, so the app can redirect it. Waku itself does not: it renders
`/about/` as `/about`, on every visit. Redirect in `onRequest` or middleware.

### A render that is not cached

`noStore()` keeps a render out of the cache. Use it when a page shows built-in
content instead of the real one, so that it is not cached as a good page.

```tsx
import { noStore } from '@obelism/stet'

export default async function Page() {
	let content
	try {
		content = await getContent()
	} catch {
		noStore()
		content = builtInContent
	}
	// Render the page
}
```

`getContent` is a `defineData` read. It already falls back to stale data and a
KV copy when the source fails. So this is for when there is nothing at all, or
when your app has its own time limit.

A first render is shown with `private, no-store`. On a refresh the good page
stays in the cache, and visitors get that one, not the fallback. This lasts for
`stale-while-revalidate` and then `stale-if-error`. After that every visitor gets
a render of their own, until one can be cached again. Each such visit renders
twice, as the refresh is tried first. A page that is purged is gone, so there the
fallback shows at once.

`cacheFor(seconds)` caches a page at most that long, without
`stale-while-revalidate`. It does replace the cached page, so it is for content
that is right but short-lived. `stale-if-error` is not shortened. A page that may
never outlive its time, such as a countdown, needs `staleIfError: 0`.

The HTML page and its navigation payload are rendered and cached separately, so
each decides for itself. Call both in the component. They throw inside a `load`
and in a static layout, root or slice. In `waku dev` and in a page without a
policy they do nothing. A static page keeps what it was built with, also when
that is a fallback.

## Images

An answer of the image route is held in memory to be checked before it is
cached, so a failure half way still ends in the fallback, and nothing truncated
is kept for a year. Hence the low `maxBytes`: at 1920 wide the largest image of
the shop is 1.8 MB. `revision` only reaches the edge: a browser keeps what it
has for that URL. The widths are fixed (`IMAGE_WIDTHS`), as the component and the
route have to agree on them.

The Cloudflare
[rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
counts per location and only roughly: with a limit of 20 a minute, a burst of
400 misses got 298 through. Concurrent requests for one uncached image are
collapsed, so the `429` of one client might reach another that asked at the same
moment. Field details and a source that can not resize are in
[image sources](docs/image-sources.md).

## Revalidation

Expect a few seconds from `revalidateTags` to a new page. About a second after
the first tag the `Revalidator` invalidates data, waits, and purges pages, once,
for up to 100 tags with 2 calls. The next flush starts at least 10 seconds after
the last one did, so a burst of publishes shares its calls. Changes that did not fit in the 100 go out right after,
as far as the budget allows. Above 500 due tags it
invalidates and purges everything, which keeps stale data to fall back on. A
failed call keeps the tags and backs off.

With the default budget, one new tag per publish:

| Publishes      | Calls | Calls when the pages are visited | Longest wait for the page purge |
| -------------- | ----- | -------------------------------- | ------------------------------- |
| 1              | 2     | 3                                | 2 s                             |
| 10, 1 s apart  | 4     | 5                                | 11 s                            |
| 10, 3 s apart  | 8     | 8                                | 11 s                            |
| 10, 15 s apart | 18    | 18                               | 26 s, 41 s when visited         |

The second column is higher for a few publishes because a changed answer is
invalidated once more while it settles. With [`settle: false`](#a-source-that-never-answers-old)
visits add no calls.

Cloudflare limits purge and invalidate calls to 5 a minute with a burst of 25,
for the whole account and the same on every plan. The `Revalidator` keeps its own
token bucket (12, refilled by 2.5 a minute), which is per app, so two apps with
the default fit. When more apps or other Workers purge, give each a part with
`purgeBudget` in `defineStet`. All capacities together are at most 25, and all
refills at most 5:

| Apps in the account | `capacity` each | `refillPerMinute` each |
| ------------------- | --------------- | ---------------------- |
| 3                   | 8               | 1.6                    |
| 4                   | 6               | 1.25                   |

A preview with its own Worker name counts as an app. `hardPurge` spends calls of
the account but is not counted in the budget.

A stream of changes that does not stop is slower. Once the bucket is empty, it
gets one flush every 48 seconds by default, or every 24 with the whole limit of
the account.

A refused call is logged as `revalidation failed`, with the tag count, what
Cloudflare answered and `retryInMs`. A refused `hardPurge` throws instead. When
changes have to wait for the budget, `revalidation waits for the purge budget`
is logged once per wait, with `tags` and `delayMs`.

### `updateTags`: a change the visitor saves

| Use              | When                                                                                |
| ---------------- | ----------------------------------------------------------------------------------- |
| `revalidateTags` | A webhook, queue or cron: nobody is waiting to see it                               |
| `updateTags`     | A visitor saved it and looks next: a server action or a form or API route of theirs |

It queues the same purge, and from then on that visitor sees their own change,
while everyone else gets it as with `revalidateTags`. It only works while a
`POST`, `PUT`, `PATCH` or `DELETE` is handled, before the response is returned,
and throws elsewhere, so `await` it. Check who may save before you call it: the
cookie gets its holder past the cache, so an action open to anyone lets anyone
put load on your source. In `waku dev` and the build it sets no cookie: every read
is direct there already.

- In the saving request, and in later ones with the cookie, data whose tags match
  is read from the source and not stored. When that fails, the cached answer is
  used, and `fresh data not read` is logged.
- A page with a policy is rendered live for them, from the same rebuilt request
  as the cached one, and is `private, no-store`.
- This ends once no purge of the tags is waiting and the settle window since the
  save has passed, plus the 15 seconds an old answer can still be cached. With
  `settle: false` it ends once the purge is over. The cookie is then cleared. It
  ends after 10 minutes in any case, and says so in the log when the purge is
  still waiting.
- It does not refresh what is on screen. In a server action, also call
  `requestRefresh()`, or redirect to the page that shows the change.

The cost is a live render and source reads for each request of that visitor, for
at least 45 seconds by default, and a call to the `Revalidator` for each. Other requests cost nothing extra.

The cookie (`__Host-stet-fresh-` and an ID, one per save) is functional only: `HttpOnly`, signed, and gone
within 15 minutes. It holds the time of the save and the tag names, which that
visitor can read, so don't put anything secret in a tag. Tags that don't fit mark
all data.

What it does not cover:

- Other devices and browsers, and other visitors.
- Static pages: they are files from the build.
- A source that still answers with the old value when read directly.
- A page the browser or Waku's router already has, such as after the back button,
  or one prefetched before a save through an API route.
- A purge that takes more than 10 minutes.
- A source that is down: the cached answer is used.
- A gradual deployment from a version without `updateTags`: until it is done, the
  cookie can be missing or ignored. The purge is queued as always.

## Setup

Node 26. The package itself also builds apps with Node 22.19 and 24.

```sh
npm ci # also builds the package
npm run typecheck && npm test && npm run lint && npm run format:check
```

The apps use the built package, `packages/stet/dist`. Their `dev`, `build`,
`typecheck` and `deploy` scripts build it first; after editing it under a running
dev server, run `npm run build -w @obelism/stet`.

`npm run test:tarball` packs the package and follows "By hand" of Getting
started with it, in a temporary folder. `npm run test:create` creates an app and a
static one of each Cloudflare setup from the packed packages, then checks, builds
and serves them. `npm run test:plugin-v2` tests the build of an app on
`@cloudflare/vite-plugin` 2 in depth, which no app here uses.

Local: put `ADMIN_TOKEN` and `WEBHOOK_SECRET` in `apps/example/.dev.vars`, then
`npm run dev -w stet-example`. The source runs inside the same dev server.
Run `npx waku router typegen` in the app after adding a page. The docs run with
`npm run dev -w stet-docs`; it lives at
https://stet.obelism.studio (`ORIGIN` in `apps/docs/src/site.ts`), and is
`noindex` on `workers.dev`. After adding or renaming a docs page, run
`npm run og -w stet-docs` for its social image.

First deploy, in your own account:

```sh
npx wrangler kv namespace create stet-data-fallback # id into wrangler.jsonc, over ours
npx wrangler deploy --secrets-file <file with ADMIN_TOKEN> # in apps/source
npm run build                                              # in the root
npx wrangler deploy --secrets-file <file with both>        # in apps/example
```

Later: `npm run deploy`.

## Tests

| When                 | Command                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| Every PR             | `npm run typecheck && npm test && npm run lint && npm run format:check`      |
| Every PR, in CI      | also the builds, `test:tarball`, `test:create`, `test:plugin-v2`             |
| After a stack of PRs | `npm run e2e`, in the root and in `apps/shop`, against a deploy of the stack |

**The unit tests are the safety net**: holds, settling, undo, lists, `null`,
flush timing, ETags and `304`s, page headers, routes and webhook tags, with fake
time and stores, in seconds.

The e2e tests keep only what needs Cloudflare: what Workers Cache does (hits,
purges, `304`, stale answers), the Durable Objects under load, a redeploy, one
change under an alternating source and the KV copy. For them, copy
`e2e/.env.example` to `e2e/.env`. They redeploy the last build of the app, so do
not edit while they run, and need `agent-browser`.

With version 1 of `@cloudflare/vite-plugin`, which the apps here use, an app
needs `stet()` in `waku.config.ts` and the Durable Object lines in
`wrangler.jsonc`. `fill-config.ts` adds the rest when it builds.

`cloudflare-plugin.ts` picks `cloudflare-v1.ts` or `cloudflare-v2.ts` by the
installed `@cloudflare/vite-plugin`. Version 2 has `cloudflare.config.ts`, filled
by `fill-config-v2.ts`, and a build whose steps `build-output.ts` reorders.

### A source in the same zone

A Worker's `fetch()` to a hostname in its own zone skips the zone's Worker
routes, unless it has the `global_fetch_strictly_public` compatibility flag. So
an app on a custom domain, with its CMS or API behind a route in that zone,
reaches another Worker or the origin instead of it. The same code works from
`workers.dev`. Set the flag.

Make sure `load` also throws on a "not found" that does not come from the source
itself. A client that reads any 404 as `null` turns such a mistake into a result,
which is cached for its full `maxAge`.

## Security

Every handle that is unknown is a new cache key, so requests for made up handles
all reach the source, up to the rate limit, which they then use up for everyone.
In production, put a per client rate limit (a WAF rule, or the rate limiting
binding) on cached routes.

### Settling

A source can be eventually consistent: for a while after a change it answers
old and new in turn, and a purge may well be followed by an old answer. So the
`Revalidator` records each tag as changed the moment it is enqueued, and for
`settle` seconds (`src/stet.ts`, 30 by default, at least 10) after that:

- a result that carries the tag is cached for 15 seconds (`X-Data-State:
  settling`), asked after its `load`,
- a page that carries the tag, or was rendered from such a result, is cached for
  1 second without `stale-while-revalidate`, asked after its render. So a page
  as HTML and as navigation payload, and pages sharing a result, follow that
  result within about a second. A burst still renders once. A degraded page
  stays at 15 seconds, as its render may call the source.

Whatever finishes after the enqueue is short-lived, and whatever finished before
it was stored before the purge that follows. A flush that the budget or a back
off delays records its tags again just before it purges. A render that was
running during a purge has to finish within the window, which is why it can not
be shorter than 10 seconds. A tag that keeps changing is flushed about a second
after its first change, or 10 seconds after the last flush, and then every 10
seconds as far as the budget allows. Set `settle` above the longest the source
has been seen to waver. During that time a shown page reloads its data every 15
seconds, and renders about once a second.
When the `Revalidator` can not be reached, or does not answer within 3 seconds,
data is cached for at most 10 seconds and pages for 5, without
`stale-while-revalidate`. When the source fails too, both are cached for 15.
With `debugDataReads` (`src/stet.ts`), such a page has an `X-Data-Reads`
header: for each data it read, the state, the start of the ETag and the cache
status.

#### A new value is not followed by an old one

While a result is settling, what was accepted for its name and arguments is held
in a Durable Object of its own (the `Revalidator` class, under another name), and
an answer that goes back is refused: the last accepted one is served instead.

- **By version**, when the definition has one:
  `versions: (result, args) => ({ 'product-1': result.updatedAt })`. An answer in
  which any of them is older than already accepted is refused, so items of a list
  that waver on their own do not come and go. A newer one is taken at once, also
  when it says what was said before: that is a change that was undone.
- **By content**, without versions or with equal ones: an answer that was already
  replaced within the window is refused. What was served before the change comes
  from the KV copy. Without a copy, "nothing" counts as replaced, so that a new
  thing does not go missing again.

Only use a version that is older on every older answer. One that moves without a
visible change is harmless, one that lags behind what it versions is not.

**One `null` is not believed.** When `load` answers `null` for something that
was there, it is asked again half a second later. Unless that says `null` too,
the previous answer stays, briefly, and the next read decides. A removal is so
accepted when two loads in a row say it.

A refresh that fails while settling is answered with what is held, so the cache
does not keep an older entry. When the object can not be reached, the KV copy is
left as it was.

The hold ends `settle` seconds after the change it belongs to, a purge that was
late does not move that, and later changes
do not put that off. So **a change that is undone without a newer version shows
when the hold ends**, and whatever the source says then is taken, old or not.
`hardPurge` drops what is held.

When an answer replaces another, the data with the changed tags is invalidated
once more, if at least half the purge budget is left. That removes what other
locations hold of the old answer. Their pages expire on their own. When the object can not be reached, the answer at hand is
served and an error is logged.

#### What can still show an old value after a new one

| Why                                                                    | For how long                                 |
| ---------------------------------------------------------------------- | -------------------------------------------- |
| One of HTML and navigation payload, or of two pages, is still cached   | about 1 s                                    |
| Another location holds the older data                                  | 15 s, up to about 10 s with the second purge |
| A render from the old answer that finishes after a newer one is cached | 1 s                                          |
| The KV copy was behind when the hold began, and there are no versions  | until a newer answer, at most `settle`       |
| The source still says old when the window ends                         | until the next change                        |
| A removal, first read without a KV copy and with an old answer         | until the window ends                        |
| `load` ran around the cache: `Data` did not run, or an uncached read   | as long as the source wavers                 |
| The hold object could not be reached                                   | as long as the source wavers                 |

Two pages that read different results can turn new at different moments, each
without going back.

A source that drops an item from a list for a while, without saying anything old
about it, is not told apart from one that removed it. The shorter list is taken,
and the longer one is then refused until the hold ends.

This only works if a result can be recognised by its tags, also when it is the
old answer, or `null`. So `tags(result, args)` has to give, **from `args`**, a
tag that a change to the result is announced with: `product:${handle}` for a
product that may not exist, a list-wide tag such as `products-index` for a list
that a new item can join. The tags of the previous answer for the same
arguments count too, from the KV copy, which is only a help: KV is eventually
consistent and `null` results are not kept.

#### A source that never answers old

With `settle: false` in `defineStet`, the source is trusted to answer with the
new value from the moment it has changed. That saves:

- the window: a result loaded after the change is cached for its full `maxAge`,
  and pages get their own policy again once the purge is over,
- the hold objects,
- the second invalidate.

What stays is protection against work that was already running:

- A result is cached for 1 second when its `load` started before the change, or
  within a second after it, as clocks differ.
- A page is cached for 1 second while a change to one of its tags waits for its
  purge. So is one that read such a result, or whose render started before the
  purge was over.
- For 30 seconds after a `hardPurge`, its pages are cached for 1 second too.
- When the `Revalidator` can not be reached, data is cached for at most 10
  seconds and pages for 5, or 15 when the source fails too.
- `hardPurge` and the doubt about one `null` work as above.

Work that was running at the change and takes over 30 seconds is not recognised.
A page built from a fallback copy, as the source failed, stays at 15 seconds.

There is no hold and no settling after the change. If the source, or a CDN or
read replica in front of it, does answer old once after the change, that answer
is cached for its full `maxAge`. So use `settle: false` only when reads go to the
source of truth.

## When an entrypoint does not run

For the first seconds of a new Worker, a loopback call to `App` or `Data` can be
answered with a `500` that neither wrote. Both mark their answers
(`X-Entrypoint-Ran`, removed before the visitor sees it). On a 5xx without the
mark, or a call that throws:

- instead of `App`, the page is rendered without the page cache,
- instead of `Data`, `load` runs in the rendering Worker, through the rate
  limiter, and the page is cached as a degraded one.

`Images` marks its answers the same way. On a 5xx without the mark, a call that throws,
or a `400` for a request the gateway had accepted, the gateway makes the image
itself, uncached and under the same rate limit.

## Reading the logs

In Workers Logs a line has a `message` and fields to filter on. A line about a
page names its `path`, never the query, and has `payload: true` for the
navigation payload of that page. Page lines at `info` level are meant so. These
need a look:

| Message                                             | What it means                                                                | What to do                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `page not cached` (warn)                            | Every visit renders this page. `reason` says why, see below.                 | Fix what `reason` names.                                          |
| `page would not be cached when deployed` (dev)      | A page with a policy sets a cookie.                                          | Set it in `onRequest`, or remove the policy.                      |
| `page refresh failed`                               | Visitors keep the old page. After a render error, Waku's line has the error. | Fix the error of that `path`.                                     |
| `page entrypoint did not run`, `... failed`         | The page was rendered without the page cache.                                | Nothing just after a deploy. Look into it when it goes on.        |
| `Data "..." answered ... with no tags` (dev)        | A `null` or empty answer can't be revalidated before its `maxAge`.           | Give it a tag from the arguments of `load`.                       |
| `data load failed`                                  | `load` threw. An older answer is served if there is one.                     | Check the source and the `error`.                                 |
| `data result rejected`                              | A result, its tags or its versions can't be stored.                          | Fix what `error` names.                                           |
| `data entrypoint did not answer`, `... failed`      | `load` ran without the data cache.                                           | Nothing during a deploy. Look into it when it goes on.            |
| `source budget exhausted`                           | A call to `source` was not made, to stay within its rate limit.              | Cache longer, or call the source less.                            |
| `rate limiter unavailable`                          | The source is called without a limit.                                        | Check the `RateLimiter` binding.                                  |
| `revalidator unavailable, treated as settling`      | Pages and data are cached briefly.                                           | Check `error` and the `Revalidator` binding.                      |
| `revalidation failed`                               | A purge failed and is tried again after `retryInMs`.                         | Check the `error` when `failures` keeps rising.                   |
| `revalidation waits for the purge budget`           | Changes take `delayMs` longer to show.                                       | Nothing, unless it goes on: then announce fewer tags.             |
| `webhook refused: its secret is not set or empty`   | No webhook is accepted.                                                      | Set the secret.                                                   |
| `webhook payload refused`                           | A signed webhook is not JSON, `schema` refused it, or `tags` threw.          | Fix `schema` or `tags`, or what the source sends.                 |
| `webhook refused: verify threw`                     | Your `verify` threw, as some libraries do on a wrong signature. Logged once. | Check `error` if real webhooks are refused.                       |
| `webhook secret ignored: it holds no base64 key`    | `standardWebhooks` skips that secret.                                        | Copy the secret from the sender again.                            |
| `image not served`, `image refused`, `not an image` | The source did not give an image that can be served.                         | Check `url` (without its query) and `reason`, `status` or `type`. |

The `reason` of `page not cached`, several separated by commas:

| `reason`                             | Level | Meaning                                                                 |
| ------------------------------------ | ----- | ----------------------------------------------------------------------- |
| `Set-Cookie`                         | warn  | The page or middleware sets a cookie. Set it in `onRequest`.            |
| `render error`                       | warn  | A component threw. Waku's line has the error.                           |
| `too many or invalid tags`           | warn  | The tags of all its data don't fit `Cache-Tag`. See [Limits](#limits).  |
| `status ...`                         | warn  | Not a 200 or 404. A redirect is `info`.                                 |
| `unknown outcome of a navigation`    | warn  | Stet can't tell a page from a redirect or a 404 here. Please report it. |
| `private or no-store set by the app` | info  | The app's own `Cache-Control`.                                          |
| `noStore()`                          | info  | The render called it.                                                   |
| `another deployment version`         | info  | A rollout is under way.                                                 |

## Not built

- Cache warming. Nothing fills the cache ahead of visitors.

## Trade-offs

- Pages are buffered before the first byte, to know whether they may be cached.
  Cached pages do not stream.
- A settling page lives a second, also one that lists hundreds of things: under
  traffic it renders about once a second for the whole window, from cached data. A longer life would let HTML and navigation payload drift
  apart by as much.
- Pages are keyed by version: after a deploy each renders again on its next
  visit, from data that is still cached.
- Data is never served `stale-while-revalidate`, so the first request after an
  invalidation waits for the source.
- Static elements are only recognisable by a Waku warning, which
  `static-element.ts` reads.
- Render errors, and `notFound` or a redirect during client navigations, are
  only visible through Waku internals: a log line, and what the router passes to
  the render, which Stet reads with its own adapter in place of
  `waku/adapters/cloudflare`. A payload that a middleware answers without a
  render is therefore not cached. Waku is pinned, and builds of real apps test
  these, the static element warning, the search params and the route order. See
  [Upgrading Waku](CONTRIBUTING.md#upgrading-waku).
- A cached page does not get unlisted search params on the server, unless the
  request skips the cache. The browser keeps them. A client component that renders them hydrates differently.

## Removing content

`hardPurge(tags)` is for what must not be shown again. It purges the data and
the pages, and records the time of the removal for 31 days. A failing source is
then never answered with a KV copy whose load started before the removal, or
within the `settle` window after it, as a lagging source may still have had the
old value. So until a load after the window succeeds, a failing source is a
`503` for that data. For the window nothing with the tag is kept for when the
source fails either, and a load under way during the removal is not cached.

Removals are kept per tag, at most 50,000 (roughly 5 MB, all read by the first `hardPurge` of a day). Past
that the oldest 5,000 or more become one time, and no copy from before it is
used **for any key**, removed or not. A single `hardPurge` of more than 50,000
tags so ends every fallback until the data is loaded again.

It costs one `Revalidator` call and a purge of each entrypoint. When one of these
fails, the others still happen and `hardPurge` throws: call it again, or what was
removed can come back.

**After a rollout or a rollback during which you used it, run `hardPurge`
again.** A `Revalidator` of a version without removal records drops them, and
while a newer one serves older Workers, their pages are cached briefly.

`revalidateTags` is for changes: the copy stays usable. Images from `/_image`
are not purged.

A removed value can still appear:

| Why                                                                      | For how long                              |
| ------------------------------------------------------------------------ | ----------------------------------------- |
| A load under way during the removal                                      | Once, to whoever asked for it             |
| A lagging source answers without it, then with it again                  | As long as it does, unless `versions` [1] |
| The source itself still has it                                           | Until it no longer does                   |
| The `Revalidator` is out of reach while the source fails: copy is served | While both last, and the pages from it    |
| It was removed by a `hardPurge` from before removals were recorded       | Up to 30 days, while the source fails     |
| A response or page finished between its last check and the purge         | Its lifetime, `stale-if-error` if long    |
| A tag that no answer for the key carries                                 | Not removed at all                        |

[1] A removal drops what was held, so the old value is only refused if the answer
before it had a newer version of something in it.

## Limits

- `defineData` throws in a static layout, root or slice: Waku renders those
  once, so later renders would not see the call and lose its tags. Make them
  `dynamic`. A static page may call it, and is then built with that data.
- Purge and invalidate calls are limited [per account](#revalidation), 100 tags
  each. A full default budget covers at least 6 flushes of up to 100 tags. After
  that revalidation is as slow as the refill.
- A response carries at most 1000 tags, 16 KB of them together, counted as
  encoded. Tags match case-insensitively. What a `Cache-Tag` can not hold
  (spaces, commas, anything but printable ASCII) is percent-encoded, so `é` and
  `É` are different tags.
- While a deploy rolls out (about 20 seconds here), and during gradual
  deployments, gateway and `App` can be on different versions. A page rendered by another
  version than the one asked for is then not stored.
- A webhook costs one source call per cached value it touches, and another every
  15 seconds that it is visited while settling. Each of those also asks the
  value's hold object, with the whole result.
- A change that alters an answer costs up to one more purge call, and with it
  one more source call per value it touches that is visited.
- One `Revalidator` object is asked on every data miss and every page render with
  tags. It is in one place, and one object handles about a thousand requests a
  second.
- The KV copy is eventually consistent, and can be older than the last value
  served from the cache.
- Lazy slices, server functions and API routes are not cached. A slice rendered
  inside a cached page is cached with it.
- `hardPurge(tags)` removes at once and skips the purge budget. See
  [Removing content](#removing-content).
- With Workers Cache on, every request to the Worker is
  [billed at the normal rate](https://developers.cloudflare.com/workers/cache/#pricing),
  static assets and calls between Workers and entrypoints included, which are
  otherwise free. See
  [Billing](docs/existing-app.md#billing).
- `wrangler dev` has no Workers Cache: `hardPurge` and queued revalidations fail
  there.
- With `placement` in `wrangler.jsonc` every request travels to that region, also
  one for a cached page: from Amsterdam to a Worker in Seattle a hit took about
  340 ms instead of 25. See
  [the measurement](docs/platform-findings.md#placement-a-cache-hit-still-travels-to-the-placed-region).
- `basePath` and `rscBase` have to be Waku's defaults.

## Releases

Raise the version in `packages/stet/package.json` and in
`packages/create-stet/package.json` to the same, then make a GitHub release tagged
`v<version>`, marked as a prerelease if the version is one.
`.github/workflows/publish-npm.yml` publishes what is not on npm yet. The first
version of each package is published by hand, `@obelism/stet` first.

## License

[MIT](LICENSE). `apps/shop` also carries [Vercel's notice](apps/shop/LICENSE),
and the fonts and icons have their licenses next to them.
