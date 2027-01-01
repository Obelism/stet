---
title: Getting started
description: Create a Waku app on Cloudflare Workers that can serve static, cached and dynamic pages, run it and deploy it.
---

You get a [Waku](https://waku.gg) app on Cloudflare Workers, set up with Obelism Stet (`@obelism/stet`), which serves static, cached and dynamic pages and keeps data cached when you deploy again.

You need Node 22.19+, 24 or 26 and, to deploy, a Cloudflare account. Stet works with Waku `1.0.0-rc.8`.

## Create an app

```sh
npm create @obelism/stet@latest my-app
cd my-app
npm install
npm run dev
```

`pnpm create`, `yarn create` and `bun create` work too. In an empty folder, give `.` as the name. Open `http://localhost:3000`: there is a static page, and a cached one that reads data through `defineData`. Under `waku dev` nothing is cached: every request renders.

In a terminal it asks which Cloudflare setup you want. **Wrangler** is recommended, and this page follows it. **Cloudflare CLI** is experimental: it uses `cloudflare.config.ts` and version 2 of the Cloudflare Vite plugin. There you log in with `npx cf auth login`, and `npm run deploy` stays the same. Add `-- --cloudflare 1` or `-- --cloudflare 2` to choose without the question.

Three files set it up.

| File             | What is in it                                        |
| ---------------- | ---------------------------------------------------- |
| `waku.config.ts` | `vite: stet()`                                       |
| `wrangler.jsonc` | The name, a date and when the Durable Objects appear |
| `tsconfig.json`  | TypeScript                                           |

The rest is your pages and data. There is no Worker or server entry to write: [Project files](/docs/project-files) shows what each file does and how to take over.

For a site where every page is static, add `-- --static`. It has no cache, KV namespace or Durable Objects.

## Deploy it

```sh
npx wrangler login
npm run deploy
```

The first deploy creates the KV namespace that keeps a copy of your data. Open `/cached` on the address it prints and reload: the time stays for about a minute, as the page comes from the cache. For the first seconds of a new Worker, pages may render without the cache.

## Add it to an existing app

In the folder of your Waku app, with your work committed:

```sh
npm create @obelism/stet@latest adopt
```

It shows what has to change and asks before it does anything. Then it installs, writes the files and builds, and prints how to undo that. It never commits or runs a deploy script. Nothing is cached until you turn it on, page by page. On Windows, use WSL.

[Add Stet to an existing app](https://github.com/Obelism/stet/blob/main/docs/existing-app.md) explains each step.

## By hand

To add Stet to a project of your own, or to see that nothing is hidden. Start with this `package.json`.

```json title="package.json"
{
	"name": "my-app",
	"private": true,
	"type": "module",
	"scripts": {
		"dev": "waku dev",
		"build": "waku build",
		"typecheck": "wrangler types && waku router typegen && tsc --noEmit",
		"deploy": "waku build && wrangler deploy"
	}
}
```

Install Stet, Waku and the tools.

```sh
npm install @obelism/stet \
	react@~19.3.1 react-dom@~19.3.1 react-server-dom-webpack@~19.3.1
npm install --save-exact waku@1.0.0-rc.8
npm install --save-dev @cloudflare/vite-plugin@^1.72.4 vite@^8 wrangler \
	typescript @types/node @types/react @types/react-dom
```

Keep the `^1` on `@cloudflare/vite-plugin`: version 2 no longer reads `wrangler.jsonc`. With pnpm, also add the [`pnpm-workspace.yaml`](/docs/project-files).

```ts title="waku.config.ts"
import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

export default defineConfig({
	vite: stet(),
})
```

```json title="tsconfig.json"
{
	"extends": "@obelism/stet/tsconfig.json",
	"include": ["src", "waku.config.ts", "worker-configuration.d.ts"]
}
```

```jsonc title="wrangler.jsonc"
{
	"$schema": "./node_modules/wrangler/config-schema.json",
	"name": "my-app",
	"compatibility_date": "2026-12-26",
	"observability": { "enabled": true },
	// `stet()` adds the cache, KV namespace and bindings when it builds:
	// `npx @obelism/stet config` shows them
	// Creates the Durable Objects Stet uses. Removing a line does not delete one
	"exports": {
		"RateLimiter": { "type": "durable-object", "storage": "sqlite" },
		"Revalidator": { "type": "durable-object", "storage": "sqlite" },
	},
}
```

`stet()` adds the rest when it builds: the cache, the KV namespace, the bindings and the files to serve. `npx @obelism/stet config` prints the result.

```text title=".gitignore"
node_modules
dist
.wrangler
.dev.vars
worker-configuration.d.ts
```

### Data and pages

`defineData` wraps one read from your source. This one makes the value up, so you can see when it was loaded. Yours would call an API or a CMS, and throw when that fails.

```ts title="src/data/index.ts"
import { defineData } from '@obelism/stet'

export const getProduct = defineData({
	name: 'product',
	maxAge: 300,
	tags: (_, { handle }) => [`product:${handle}`],
	// Type the argument here: the other types follow from load
	load: async ({ handle }: { handle: string }) => ({
		title: handle,
		loadedAt: new Date().toISOString(),
	}),
})
```

A **static** page is rendered once, during the build.

```tsx title="src/pages/index.tsx"
export default function HomePage() {
	return (
		<>
			<h1>Static page</h1>
			<p>
				<a href="/products/boots">A cached page</a>
			</p>
			<p>
				<a href="/now">A dynamic page</a>
			</p>
		</>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
```

A **cached** page is a dynamic page that exports a `pageCache`: here it is fresh for 5 minutes, then served stale for 10 while it renders again.

```tsx title="src/pages/products/[handle].tsx"
import type { PageCache } from '@obelism/stet'
import type { PageProps } from 'waku/router'
import { getProduct } from '../../data/index'

export const pageCache = { maxAge: 300, swr: 600 } satisfies PageCache

export default async function ProductPage({ params: { handle } }: PageProps<'/products/[handle]'>) {
	const product = await getProduct({ handle })
	return (
		<>
			<h1>{product.title}</h1>
			<p>Data loaded {product.loadedAt}</p>
			<p>Page rendered {new Date().toISOString()}</p>
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
```

A **dynamic** page has no `pageCache`. It renders on every request.

```tsx title="src/pages/now.tsx"
export default function NowPage() {
	return <p>Rendered {new Date().toISOString()}</p>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
```

## Run it

```sh
npm run dev
```

Check the types and make a production build:

```sh
npm run typecheck
npm run build
```

Then [deploy](#deploy-it). Open `/products/boots` and reload: both times stay the same. Run `npm run deploy` again. A rollout takes a moment, then "Page rendered" moves and "Data loaded" stays, for as long as the data is fresh. After its `maxAge` of 5 minutes the next read calls your source again.

## Next steps

- [Project files](/docs/project-files): what each file does, and how to extend it.
- [Pages](/docs/pages): the three modes and what a cached page can read.
- [Data](/docs/data): tags, lifetimes and versions.
- [Revalidation](/docs/revalidation): refresh data and pages when your source changes.
