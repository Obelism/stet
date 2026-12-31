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

## An existing Waku app

In the app's folder:

```sh
npm create @obelism/stet@latest adopt
```

It reads the app and shows what has to change to use Stet: what to install, the changes to
`waku.config.ts` and the Cloudflare config, a `src/stet.ts` that caches nothing yet, and what to look
at yourself. It changes and installs nothing: this version can't apply the plan yet.

Your files are parsed, not run. The parser is the Vite installed in your app or its workspace, so that
package is run. Strings of your own are printed as `…`, as they may be secrets. [Add Stet to an existing app](https://github.com/Obelism/stet/blob/main/docs/existing-app.md)
explains every step.

Install your dependencies first. An app without a Cloudflare setup gets
the same question as a new one, or `-- --cloudflare 1|2`. An app with one keeps it.
