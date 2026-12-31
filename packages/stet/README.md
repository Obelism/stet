# Obelism Stet

An opinionated [Waku](https://waku.gg) setup for Cloudflare Workers: static,
cached and dynamic pages, with a data cache that survives deploys and protects an
unstable, rate-limited source.

It is early: expect the API to change before 1.0, and it works with one Waku
release candidate, `1.0.0-rc.8`.

## Start

```sh
npm create @obelism/stet@latest my-app
```

To add it to a project, follow "By hand" in
[Getting started](https://stet.obelism.studio/docs/getting-started#by-hand).

## Example

Export a policy from a dynamic page, and it is cached at the edge:

```ts
export const pageCache = { maxAge: 300, swr: 600 }
```

Wrap a read from your source, and it is cached, shared between pages and kept
across deploys:

```ts
import { defineData } from '@obelism/stet'

export const getProduct = defineData({
	name: 'product',
	maxAge: 300,
	tags: (_, { handle }) => [`product:${handle}`],
	load: async ({ handle }: { handle: string }) => {
		const url = `https://api.example.com/products/${encodeURIComponent(handle)}`
		const response = await fetch(url)
		if (response.status === 404) {
			return null
		}
		if (!response.ok) {
			throw new Error(`Source answered ${response.status}`)
		}
		return response.json<{ title: string }>()
	},
})
```

Besides your pages and data an app has `vite: stet()` in `waku.config.ts` and a
short `wrangler.jsonc`. [The docs](https://stet.obelism.studio) have the rest.

`@cloudflare/vite-plugin` 2, with `cloudflare.config.ts` and `cf deploy`, works
[experimentally](https://github.com/Obelism/stet/blob/main/docs/existing-app.md#version-2-of-the-cloudflare-vite-plugin-experimental).

## License

[MIT](LICENSE)
