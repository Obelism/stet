# Obelism Stet

**Waku on Cloudflare, with fast pages and data that survives a deploy.**

[Website](https://www.obelism.studio/open-source/stet) ·
[Docs](https://www.obelism.studio/docs/stet/getting-started) ·
[npm](https://www.npmjs.com/package/@obelism/stet)

[![Pages of version 1 struck out above the cards of version 2, which stand on data blocks named boots, cap, tee and bag.](https://raw.githubusercontent.com/Obelism/stet/main/.github/images/hero.webp)](https://www.obelism.studio/open-source/stet)

Stet is an opinionated [Waku](https://waku.gg) setup for Cloudflare Workers.
Choose static, cached or dynamic per page. Your data stays cached when you ship a
new version, and keeps your pages up when its source is down or rate limited.

```sh
npm create @obelism/stet@latest my-app
```

It is early: expect the API to change before 1.0, and it works with one Waku
release candidate, `1.0.0-rc.8`, pinned exactly.

## Why Stet

![Three rows of bars over time. A static page is rendered at a deploy, a cached page now and then, a dynamic page at every request.](https://raw.githubusercontent.com/Obelism/stet/main/.github/images/pages.webp)

**Three kinds of pages.** Static pages change only when you deploy. Cached pages
are rendered on request and kept in Workers Cache. Dynamic pages render every time
and stream.

<table>
<tr>
<td width="50%" valign="top"><img src="https://raw.githubusercontent.com/Obelism/stet/main/.github/images/answers.webp" alt="A source answers 200, 500, 500 and 200. Visitors get the last good value while it fails."><br><b>A source that fails.</b> The last good value is served.</td>
<td width="50%" valign="top"><img src="https://raw.githubusercontent.com/Obelism/stet/main/.github/images/tags.webp" alt="The tag product:boots purges three pages that used it. The page of another product stays."><br><b>Fresh when something changes.</b> A webhook or a server action refreshes the data with a tag, and the pages that used it.</td>
</tr>
</table>

## Add it to a project

To add it to a project, follow "By hand" in
[Getting started](https://www.obelism.studio/docs/stet/getting-started#by-hand).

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
short `wrangler.jsonc`. [The docs](https://www.obelism.studio/docs/stet) have the rest.

`@cloudflare/vite-plugin` 2, with `cloudflare.config.ts` and `cf deploy`, works
[experimentally](https://github.com/Obelism/stet/blob/main/docs/existing-app.md#version-2-of-the-cloudflare-vite-plugin-experimental).

## License

[MIT](LICENSE)
