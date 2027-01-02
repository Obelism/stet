# @obelism/create-stet

[![Pages of version 1 struck out above the cards of version 2, which stand on data blocks named boots, cap, tee and bag.](https://raw.githubusercontent.com/Obelism/stet/main/.github/images/hero.webp)](https://www.obelism.studio/open-source/stet)

Start a [Stet](https://www.obelism.studio/open-source/stet) app, Waku on Cloudflare Workers:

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

Flags go after `--`: `npm create @obelism/stet@latest adopt -- --yes`.

| Flag        | What it does                                       |
| ----------- | -------------------------------------------------- |
| `--dry-run` | Only shows the plan                                |
| `--yes`     | Applies without asking, which a script or CI needs |

Commit your work first. It only applies in a git repository without uncommitted changes in the app's
folder, or in the lockfile and root `package.json` of its workspace, and with the files it changes
tracked. When it is done, or fails, it prints commands that undo what it changed, for example:

```sh
git --literal-pathspecs restore --staged --worktree -- package.json package-lock.json
npm install
rm -- src/stet.ts waku.config.ts wrangler.jsonc
```

Files that someone else changed during the run are listed for you to look at, not put in a command.
It can't always tell: your own edits to the lockfile or `pnpm-workspace.yaml` during the install, or
to a dependency that it was installing, are undone with the rest.

The install and the build run your app's code, as they always do. The `build` script runs only when it
is made of `waku build`, `tsc`, `wrangler types` and `npm run` (or `pnpm run`, …) of such scripts.
Otherwise only `waku build` runs. When something is left for you to do first, nothing is built, and it
says with which command to do that.

It does not apply on Windows: use WSL, or follow the plan by hand.

With pnpm, allow the build scripts of `workerd` and `esbuild` first. It asks for that:

```yaml
# pnpm-workspace.yaml
allowBuilds:
  esbuild: true
  workerd: true
```

For the plan your files are parsed, not run. The parser is the Vite installed in your app or its
workspace, so that package is run. Strings of your own are printed as `…`, as they may be secrets.
[Add Stet to an existing app](https://github.com/Obelism/stet/blob/main/docs/existing-app.md)
explains every step.

Install your dependencies first. An app without a Cloudflare setup gets
the same question as a new one, or `-- --cloudflare 1|2`. With `--yes` it gets Wrangler. An app with one keeps it.
