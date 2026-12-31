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
at yourself. Then it asks whether to apply that. It installs, writes the files and builds. It never
commits or deploys.

| Flag        | What it does                                       |
| ----------- | -------------------------------------------------- |
| `--dry-run` | Only shows the plan                                |
| `--yes`     | Applies without asking, which a script or CI needs |

Commit your work first. It only applies in a git repository without uncommitted changes in the app's
folder, or in the lockfile and root `package.json` of its workspace, so that git can undo everything.
When it is done, or fails, it prints the commands for that, for example:

```sh
git restore --staged --worktree -- package.json package-lock.json
npm install
git clean -fd -- src/stet.ts waku.config.ts wrangler.jsonc
```

A `build` script that may do more than build, such as deploy or migrate, is not run: only
`waku build` is. When something is left for you to do first, nothing is built, and it says with
which command to do that.

With pnpm, allow the build scripts of `workerd` and `esbuild` first. It asks for that:

```yaml
# pnpm-workspace.yaml
allowBuilds:
  esbuild: true
  workerd: true
```

Your files are parsed, not run. The parser is the Vite installed in your app or its workspace, so that
package is run. Strings of your own are printed as `…`, as they may be secrets. [Add Stet to an existing app](https://github.com/Obelism/stet/blob/main/docs/existing-app.md)
explains every step.

Install your dependencies first. An app without a Cloudflare setup gets
the same question as a new one, or `-- --cloudflare 1|2`. With `--yes` it gets Wrangler. An app with one keeps it.
