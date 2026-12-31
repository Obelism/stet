# Add Stet to an existing app

This is for a Waku app that runs, or is going to run, on Cloudflare Workers.
You can add Stet without caching anything, and then turn on one page at a time.
For a worked example with tests, see [`apps/existing`](../apps/existing).

`npm create @obelism/stet@latest adopt`, in your app's folder, shows these steps for
your own app, and applies them when you say so. It wants a git repository without
uncommitted changes, and prints commands that undo what it changed. It never
commits or runs a deploy script. [More about the command](../packages/create-stet/README.md#an-existing-waku-app).

Stet works with one Waku version, `1.0.0-rc.8`, and needs React 19.3.

## 1. Install

```sh
npm i @obelism/stet waku@1.0.0-rc.8 react@~19.3.1 react-dom@~19.3.1 react-server-dom-webpack@~19.3.1
npm i -D @cloudflare/vite-plugin@^1 vite wrangler
```

Except for its last section on version 2, this page is about version 1 of
`@cloudflare/vite-plugin`. Keep the `@^1`: version
2 reads no `wrangler.jsonc`. It works too, experimentally: see
[Version 2 of the Cloudflare Vite plugin](#version-2-of-the-cloudflare-vite-plugin-experimental).

In `waku.config.ts`:

```ts
import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

export default defineConfig({ vite: stet() })
```

`stet()` adds the Cloudflare Vite plugin. Remove your own `cloudflare()` call.
Pass your other Vite plugins as `stet({ plugins: [react()] })`. `waku dev` then
runs in workerd with your bindings, so also remove a plugin that stands in for
them there.

A build with a binding that only exists remotely, such as `AI`, connects to
Cloudflare. Without a login it fails. Use `stet({ remoteBindings: false })` to
stop that, for the build and for `waku dev`. A call to such a binding then fails
with `Binding AI needs to be run remotely`, so a static page can't use it.
`wrangler dev` does not read this option: run `wrangler dev --local`. The build
still warns that AI bindings always access remote resources. You can ignore that.

## 2. Change the Wrangler config

Remove `main`, unless it names your own Worker entry (see step 3). Waku's own
`"main": "./src/waku.server"` does nothing here. Your `src/waku.server.ts` stays
in use without it. With a `srcDir` other than `src` you do have to remove it.

| Key         | What happens                                                              |
| ----------- | ------------------------------------------------------------------------- |
| `main`      | Your Worker entry. The built config points at what Vite made from it      |
| `no_bundle` | Ignored, with a warning. The built config always has `true`               |
| `rules`     | Ignored, with a warning. The built config only lists `.js` and `.mjs`     |
| `build`     | Ignored, with a warning when it has a `command` or `cwd`. It does not run |

Remove `no_bundle`, `rules` and `build`. Import `.wasm`, `.bin`, `.txt`, `.html`
and `.sql` files from your code: Vite adds them to the Worker. Run what
`build.command` did from your `package.json` scripts.

### What Stet adds

The build adds these. Your config wins where it says something else. Where that
can't work, the build fails and says why.

| Key                   | Value                                                                            |
| --------------------- | -------------------------------------------------------------------------------- |
| `compatibility_flags` | `nodejs_als`, unless you have it or `nodejs_compat`                              |
| `assets`              | binding `ASSETS`, directory `./dist/public`, `html_handling: drop-trailing-slash` |
| `cache`               | `enabled` and `cross_version_cache`                                              |
| `exports`             | the cache off for `default`, on for `App`, `Data` and `Images`                   |
| `version_metadata`    | binding `VERSION`                                                                |
| `kv_namespaces`       | binding `DATA_FALLBACK`. Without an `id`, Wrangler creates it when you deploy    |
| `durable_objects`     | bindings `RATE_LIMITER` and `REVALIDATOR`                                        |

The bindings `ASSETS` and `VERSION` can't have another name. Leave
`assets.directory` out: Waku writes to `dist/public`.

Stet does not write what creates the two Durable Objects. You add it, as it
decides what happens to stored data. Without `migrations`:

```jsonc
"exports": {
	"RateLimiter": { "type": "durable-object", "storage": "sqlite" },
	"Revalidator": { "type": "durable-object", "storage": "sqlite" },
},
```

With `migrations`, add one more, with a tag you have not used:

```jsonc
{ "tag": "v2", "new_sqlite_classes": ["RateLimiter", "Revalidator"] }
```

To see the result, run:

```sh
npx @obelism/stet config
npx @obelism/stet config --env staging
```

It marks what Stet adds. Keys that the build ignores are printed too, unmarked.

The build writes `dist/server/wrangler.json`, and `wrangler deploy` uses that.
Deploy after every build. For an environment, build with
`CLOUDFLARE_ENV=<name>`: `wrangler deploy --env` can't change it afterwards.

## 3. If you have your own Worker handlers

Without a Worker entry you need nothing here.

Stet only calls `fetch` of your server entry. `scheduled`, `queue` and other
handlers, also those in the `handlers` option of the Waku adapter, go into a
Worker entry, such as `src/worker.ts`:

```ts
import stet from '@obelism/stet/entry'

// App, Data, Revalidator, RateLimiter and Images
export * from '@obelism/stet/entry'

export default {
	...stet,
	async scheduled(controller, env, ctx) {
		// yours
	},
} satisfies ExportedHandler<Env>
```

Keep the `export *` line: Cloudflare finds `App`, `Data`, `Revalidator` and
`RateLimiter` by these names. `export *` does not export the default, so export
one. To run code around requests, call `stet.fetch(request, env, ctx)` from your
`fetch`. `onRequest` is often enough for that: see step 6.

Export your own Durable Objects here too, under other names. Their bindings and
migrations stay in your config as they are. If you list `durable_objects`
bindings, Stet adds its own two next to them.

`src/worker.ts` is found by itself. For another file, set `main` in the Wrangler
config or `stet({ worker })`.

## 4. Start with everything bypassed

In `src/stet.ts`:

```ts
import { defineStet } from '@obelism/stet'

export default defineStet({
	bypass: () => true,
})
```

Every page now renders for each request, without the page cache. Deploy this and
check the app. `bypass` does not cover:

- static pages and other files,
- images from `/_image`,
- data read through `defineData`, which stays cached.

Later, `bypass` can say who skips the cache, such as signed-in visitors:

```ts
bypass: { cookies: ['session'], accept: ['text/markdown'] }
```

Those visitors still get cached data from `defineData`. For a draft, or content
of one visitor, call your source directly instead. What `defineData` loads is
cached, and served to every request that asks with the same argument.

## 5. Turn on one page at a time

A page is only cached when it has a policy. Before you remove `bypass`, make
sure no page has one that you don't want yet. Then remove `bypass` and add
policies one by one:

```ts
// src/pages/products/[handle].tsx
export const pageCache = { maxAge: 300, swr: 600 }
```

With a catch-all page, list the paths in `match`, and let the list grow:

```ts
const cached = ['/about', '/contact']

export default defineStet({
	pages: {
		'/[...slugs]': { maxAge: 300, swr: 600, match: (path) => cached.includes(path) },
	},
})
```

Before you cache a page, know what changes:

- The request is rebuilt. The page gets no cookies, no `Authorization`, and no
  search params unless the policy lists them.
- The answer is the same for everyone.
- Middleware of your server entry sees that rebuilt request, and only runs when
  the page is rendered. See
  [What runs when](../README.md#what-runs-when).
- `/path/` is not cached. Redirect it, or it is rendered for every visit.
- A page that shows built-in content when your source fails has to call
  `noStore()`, or that is cached as a good page.

## 6. Other settings

**Work for every request.** Middleware does not run on a cache hit. What has to
run then, such as a redirect or an A/B cookie, goes into `onRequest`. It runs
before the cache and sees the request as the visitor sent it. Return a `Response`
to answer yourself, or headers to add to the answer:

```ts
export default defineStet({
	onRequest(request) {
		const url = new URL(request.url)
		if (url.pathname !== '/' && url.pathname.endsWith('/')) {
			url.pathname = url.pathname.replace(/\/+$/, '') || '/'
			return Response.redirect(url.href, 308)
		}
		return { responseHeaders: new Headers({ 'X-Frame-Options': 'DENY' }) }
	},
})
```

It does not see images from `/_image`, nor static files, unless
`assets.run_worker_first` lists them.

**Purge budget.** Cloudflare allows 5 purge calls a minute, with a burst of 25,
for the whole account. Stet takes 12, refilled by 2.5 a minute. When other
Workers purge, lower it:

```ts
defineStet({ purgeBudget: { capacity: 6, refillPerMinute: 1 } })
```

**Your source.** Stet expects a source that can answer with the old value for a
while after a change. If yours never does, set `settle: false`. Pages then get
their full lifetime back right after a purge, and a publish costs fewer calls.

**Placement.** With `placement` in the Wrangler config, every request travels to
that region, also for a cached page. In one measurement a hit went from about 25
ms to 340 ms. Remove it, or accept that. See
[the measurement](platform-findings.md#placement-a-cache-hit-still-travels-to-the-placed-region).

**Local runs.** `waku dev` has no cache. `wrangler dev` has no Workers Cache
either, and there `hardPurge` and queued revalidations fail with
`No Workers Cache here`. Test purging on a deployed Worker.

## Billing

With Workers Cache on, every request to the Worker is
[billed at the normal request rate](https://developers.cloudflare.com/workers/cache/#pricing).
That includes static assets and calls between Workers and entrypoints, which are
otherwise free. On a hit the cached entrypoint uses no CPU time, but the gateway
before it still does.

As a rule of thumb, counting requests:

| What the visitor asks for            | Billed requests          |
| ------------------------------------ | ------------------------ |
| A static file                        | 1                        |
| A cached page, hit                   | 2                        |
| A cached page, miss                  | 2, plus 1 per data read  |
| A page without a policy              | 1, plus 1 per data read  |
| An image from `/_image`              | 2                        |

A page view is one of these pages, plus its files and images. A data read is one
`defineData` call with its own arguments in a render.

## Version 2 of the Cloudflare Vite plugin (experimental)

Stet also builds with `@cloudflare/vite-plugin` 2, which reads
`cloudflare.config.ts` and is deployed with `cf`. It is experimental: Waku itself
supports only version 1, and Stet changes the order of the build to make it work.
A new app gets this setup from
`npm create @obelism/stet@latest my-app -- --cloudflare 2`.

```sh
npm i -D @cloudflare/vite-plugin@^2.2.3 cf vite
```

`waku.config.ts` stays `vite: stet()`. A `cloudflare.config.ts` that is enough:

```ts
import { defineConfig } from 'cf/config'

export default defineConfig({
	worker: {
		name: 'my-app',
		compatibilityDate: '2026-12-17',
		exports: {
			RateLimiter: { type: 'durable-object', storage: 'sqlite' },
			Revalidator: { type: 'durable-object', storage: 'sqlite' },
		},
	},
})
```

As with version 1, Stet adds the rest and never the two Durable Object lines:
`nodejs_als`, `assets`, `cache`, the `exports` of `default`, `App`, `Data` and
`Images`, and in `env` the bindings `ASSETS`, `VERSION`, `DATA_FALLBACK`,
`RATE_LIMITER` and `REVALIDATOR`. There are no `migrations` in this config: list
the Durable Objects in `exports`. `cf deploy` creates the KV namespace of
`DATA_FALLBACK` on the first deploy and reuses it after that. It does not write
the id into your config.

**Build and deploy.** Add `.cloudflare` to `.gitignore`.

```sh
npx waku build
npx cf deploy --prebuilt
```

Build with `waku build`, and keep `--prebuilt`. Wrangler can't deploy this output.
`dist/server` and `dist/public` become links into `.cloudflare/output`. A build
that fails or is stopped leaves nothing to deploy, unless it is killed with
`SIGKILL`.

**Preview.** `waku dev` works as before. For the built app, add a `vite.config.ts`,
which Waku does not read, and run `npx vite preview`:

```ts
import { cloudflare } from '@cloudflare/vite-plugin'

export default { plugins: [cloudflare({ inspectorPort: false })] }
```

**Environments.** `CLOUDFLARE_ENV` picks nothing, and `waku build` always has the
mode `production`. Read a variable of your own instead:

```ts
export default defineConfig(() => ({
	worker: {
		name: process.env.STAGE === 'staging' ? 'my-app-staging' : 'my-app',
		// ...the rest as above
	},
}))
```

**What differs.**

- Your own Worker entry is `worker.entrypoint`, or `src/worker.ts` as before.
- `stet({ devWorkers })` takes Worker configs instead of paths:
  `{ name, compatibilityDate, entrypoint: './path/to/worker.ts' }`.
- `npx @obelism/stet config` does not work. After a build,
  `.cloudflare/output/v1/workers/default/worker.config.json` has what gets
  deployed.

## Going back

1. Remove `stet()` from `waku.config.ts`, and set up your build as before.
2. Delete `src/stet.ts`, and the Stet lines of your Worker entry. Replace
   `defineData`, `hardPurge` and other imports from Stet.
3. Restore `main`. Remove `cache` and the `exports` of `default`, `App`, `Data`
   and `Images`.
4. Delete the two Durable Objects. With `exports`:

   ```jsonc
   "exports": {
   	"RateLimiter": { "type": "durable-object", "state": "deleted" },
   	"Revalidator": { "type": "durable-object", "state": "deleted" },
   },
   ```

   With `migrations`:

   ```jsonc
   { "tag": "v3", "deleted_classes": ["RateLimiter", "Revalidator"] }
   ```

This deletes what they stored. After it you
[can't roll back](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
to a version from before. The KV namespace stays: delete it yourself.

## Checklist

- [ ] Waku `1.0.0-rc.8` and React 19.3
- [ ] `stet()` in `waku.config.ts`, no `cloudflare()` of your own
- [ ] `main` removed, or it names your Worker entry
- [ ] `no_bundle`, `rules` and `build` removed
- [ ] Durable Object `exports` or a migration added
- [ ] `npx @obelism/stet config` shows what you expect
- [ ] Other handlers moved to the Worker entry, with `export *`
- [ ] First deploy with `bypass: () => true`
- [ ] `placement` and `purgeBudget` checked
- [ ] Request costs checked
- [ ] The session cookie in `bypass`, and trailing slashes redirected
- [ ] `noStore()` where a page falls back to built-in content
- [ ] Policies turned on one page at a time
