# Image sources

The image route (see "Images" in the [README](../README.md)) knows no CDN or
CMS. A source, part of your app, says which URLs it accepts and which request
gives a resized image.

| Field          | What                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------- |
| `host`         | Exact host name of the source URLs, always over `https`                                           |
| `pathPrefix`   | Only paths that start with it. Set it on a host that serves other people's files too              |
| `params`       | Search params of a source URL that are kept, such as a crop. All others are dropped               |
| `versionParam` | A param that names a version of the file. Kept, and a URL with it is cached for a year            |
| `publicUrl`    | The URL of `load` holds no key or signature, so a browser may be sent to it when the source fails |
| `load`         | `({ url, width, quality, format }) => url`, or `{ url, init }` for `fetch`                        |

`url` is a copy you may change. `quality` is only set when the image asked for
one. `format` is what the client takes: `avif` (and WebP), `webp`, or `other`.
The route sends a matching `Accept`, unless `init.headers` has one of your own.
It always sets `redirect` and `signal` itself.

**The URL has to differ per `format`** when the source picks one by `Accept`:
Cloudflare can share one subrequest between requests for the same URL, whatever
their `Accept` (see [platform findings](./platform-findings.md)). A param the
source ignores is enough.

## Shopify

Shopify's CDN resizes by `width`, and picks AVIF or WebP by `Accept`. It ignores
the `accept` param, which is only there to give every format a URL of its own:
without it, a client has been sent another client's format. A `v` param names
the version of a file.

```ts
import type { ImageSource } from '@obelism/stet/worker'

export const shopify: ImageSource = {
	host: 'cdn.shopify.com',
	// Your store's files only: the CDN host serves every store's
	pathPrefix: '/s/files/1/0000/0000/0000/',
	versionParam: 'v',
	publicUrl: true,
	load({ url, width, quality, format }) {
		url.searchParams.set('accept', format)
		url.searchParams.set('width', String(width))
		if (quality) {
			url.searchParams.set('quality', String(quality))
		}
		return url.href
	},
}
```

It does not always give WebP to a client that takes it, see the findings.

## A source that can not resize

[Cloudflare Images transformations](https://developers.cloudflare.com/images/transform-images/transform-via-workers/)
can resize it, if the zone has them enabled. It is free up to 5,000 unique
transformations a month, then paid, and nothing here turns it on. **This example is untested**, including whether Cloudflare keeps the
formats of one URL apart here.

```ts
load: ({ url, width, quality, format }) => ({
	url: url.href,
	init: {
		cf: { image: { width, quality, format: format === 'other' ? 'jpeg' : format } },
	},
})
```
