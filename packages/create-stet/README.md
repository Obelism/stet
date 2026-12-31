# @obelism/create-stet

Start a [Stet](https://stet.obelism.studio) app, Waku on Cloudflare Workers:

```sh
npm create @obelism/stet@latest my-app
```

In a terminal it asks which Cloudflare setup the app gets:

| Setup                         | Config                 | Cloudflare Vite plugin | Deploys with           |
| ----------------------------- | ---------------------- | ---------------------- | ---------------------- |
| Wrangler (recommended)        | `wrangler.jsonc`       | 1                      | `wrangler deploy`      |
| Cloudflare CLI (experimental) | `cloudflare.config.ts` | 2                      | `cf deploy --prebuilt` |

Add `-- --cloudflare 1` or `-- --cloudflare 2` to choose without the question. Without a terminal
you get Wrangler. The Cloudflare CLI setup is experimental, as Waku itself supports only version 1
of the plugin.

Add `-- --static` for a site where every page is built ahead, without a cache, KV or Durable
Objects. It works with both setups.
