# Contributing

Open an issue before a larger change, so the direction is agreed first.

Set up with Node 26:

```sh
npm ci
```

Before a pull request:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run test:existing # builds apps/existing and runs it locally
npm run test:tarball # when the package or Getting started changes
```

The end to end tests run against deployed Workers in your own Cloudflare
account. A pull request doesn't need them.

## Upgrading Waku

Stet pins one version of Waku, as it relies on parts of it that are not public.
The `Waku next` workflow runs the checks every week against the newest release
and Waku's `main` branch, and blocks nothing. To run them yourself, in a copy of
the repository:

```sh
npm run test:waku -- latest # or `main`, or a version
```

The new code gets none of your environment variables beyond the likes of `PATH`, but
it runs as you, and can read your files.

To upgrade, change every mention of the old version (`git grep -F 1.0.0-rc`), in
the docs in Content too, then run everything under "Before a pull request" and
`npm run test:plugin-v2`: `test:waku` does not run that one, which builds with
version 2 of the Cloudflare Vite plugin.

Then check by hand what no test would notice, in Waku's changes:

- A new or changed convention for files in `pages/`. `routes.ts` and
  `static-check.ts` copy Waku's rules, and only part of the route order is tried
  in a build.
- A new `Cache-Control` on a page render that has to stay. `adapter.ts` removes
  what Waku's render functions set.
- A render error or a `notFound` that is reported in a new place as well as the
  old one.

## Docs

The text of https://stet.obelism.studio is in Obelism Content, not in this
repository. To suggest a change, [open an issue](https://github.com/Obelism/stet/issues/new)
with the page's address, what it says now and what it should say.

The site itself is in `apps/docs`. `npm run dev` there shows a small stand-in
text without a Content token. A pull request from a fork skips the checks on the
docs' text.

### Changing the public API, with access to Content

The docs checks read the docs of `develop`: every export has to be in the API
reference, every source sample has to typecheck, and Getting started has to have
the files and commands of `apps/docs/test/fixtures/getting-started.md`, which
the tarball test follows.

A publish in `develop` therefore reaches every open pull request. A sample that
uses something new, or a changed step of Getting started, fails their docs check
until yours is merged.

1. Write the new text in `develop` and leave it as a draft. Check it with a
   preview token: `CONTENT_DELIVERY_TOKEN=cms_p_… npm run test:content` reads
   drafts.
2. Publish it right before you merge. Your pull request's docs check fails until
   then: run it again after publishing.
3. After the release, promote the entries to `production`. The nightly check
   compares `production` with the latest release.

Only `src/**/*.ts(x)` samples are typechecked. Configs come from this repository:
a change to one in the docs has to be made in the fixtures too.
