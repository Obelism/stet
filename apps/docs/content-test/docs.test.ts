// The docs as published on www, against the code of this checkout.
// `npm run test:content` fetches them first; skipped when nothing was fetched.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { commands, files } from '../test/blocks.ts'
import { addedBindings, typecheckSamples } from './samples.ts'

const SITE = 'https://www.obelism.studio'
const GITHUB = 'https://github.com/Obelism/stet'

const root = fileURLToPath(new URL('..', import.meta.url))
const repo = join(root, '../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

type Fetched = { origin: string; pages: { path: string; markdown: string }[] }

const fetched: Fetched | undefined = existsSync(join(root, '.content.json'))
	? JSON.parse(read('.content.json'))
	: undefined

const docs = new Map(fetched?.pages.map(({ path, markdown }) => [path, markdown]))
const markdown = (slug: string) => {
	const doc = docs.get(`/docs/stet/${slug}`)
	expect(doc, slug).toBeDefined()
	return doc!
}

const withoutFences = (text: string) => text.replace(/^[ \t]*```[\s\S]*?^[ \t]*```$/gm, '')
const links = (text: string) =>
	[...withoutFences(text).matchAll(/\]\(([^)\s]+)\)| href="([^"]+)"/g)].map(
		(match) => (match[1] ?? match[2])!,
	)

/** A heading's `[#id]` as www writes it, or else its slug as GitHub makes it. */
function anchors(text: string) {
	const seen = new Map<string, number>()
	return [...withoutFences(text).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => {
		const id = / \[#([^\]]+)\]$/.exec(heading!)?.[1]
		if (id) {
			return id
		}
		const slug = heading!
			.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
			.toLowerCase()
			.replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
			.replaceAll(' ', '-')
		const count = seen.get(slug) ?? 0
		seen.set(slug, count + 1)
		return count ? `${slug}-${count}` : slug
	})
}

function check(from: string, href: string) {
	const [url, anchor] = href.split('#')
	const message = `${from}: ${href}`
	if (url === GITHUB || url!.startsWith(`${GITHUB}/`)) {
		const file = /^\/(?:blob|tree)\/main\/(.+)$/.exec(url!.slice(GITHUB.length))?.[1]
		if (file) {
			expect(existsSync(join(repo, file)), message).toBe(true)
		}
		const target = file ?? (url === GITHUB ? 'README.md' : '')
		if (anchor && target.endsWith('.md')) {
			expect(anchors(readFileSync(join(repo, target), 'utf8')), message).toContain(anchor)
		}
		return
	}
	const path = url!.startsWith(SITE) ? url!.slice(SITE.length) : url!
	const page = path || from
	if (!/^\/docs\/stet(\/[\w-]+)?$/.test(page)) {
		return
	}
	const doc = docs.get(page)
	expect(doc, message).toBeDefined()
	if (anchor) {
		expect(anchors(doc!), message).toContain(anchor)
	}
}

describe.skipIf(!fetched)(`the docs on ${fetched?.origin}`, () => {
	it('have pages', () => {
		expect(docs.size).toBeGreaterThan(5)
	})

	it('link to what exists', () => {
		for (const [path, doc] of docs) {
			for (const href of links(doc)) {
				check(path, href)
			}
		}
	})

	it('have what the READMEs link to', () => {
		for (const file of ['README.md', 'packages/stet/README.md']) {
			const hrefs = links(readFileSync(join(repo, file), 'utf8')).filter((href) =>
				href.startsWith(`${SITE}/docs/stet`),
			)
			expect(hrefs.length, file).toBeGreaterThan(0)
			for (const href of hrefs) {
				check(file, href)
			}
		}
	})

	it('have every export in the API reference', () => {
		const api = markdown('api')
		const src = (file: string) => readFileSync(join(repo, 'packages/stet/src', file), 'utf8')
		const names = ['index.ts', 'worker.ts', 'vite.ts', 'image.tsx'].flatMap((file) => {
			const code = src(file)
			const declared = [
				...code.matchAll(
					/^export (?:default )?(?:async )?(?:function|class|type|interface|const) (\w+)/gm,
				),
			].map((match) => match[1]!)
			const listed = [...code.matchAll(/^export (?:type )?\{([^}]+)\}/gm)].flatMap((match) =>
				match[1]!.split(',').map((name) => name.replace(/^\s*type /, '').trim()),
			)
			return [...declared, ...listed].filter(Boolean)
		})
		expect(names.length).toBeGreaterThan(20)
		for (const name of names) {
			expect(api, name).toMatch(new RegExp(`^### ${name}( \\[#[^\\]]+\\])?$`, 'm'))
		}
	})

	// The tarball test follows the fixture, so that it needs no network
	it('start a project as the tarball test does', () => {
		const published = markdown('getting-started')
		const fixture = read('test/fixtures/getting-started.md')
		expect(files(published)).toEqual(files(fixture))
		expect(commands(published)).toEqual(commands(fixture))
	})

	it('have samples that typecheck in the app of Getting started', () => {
		const out = join(root, '.samples')
		rmSync(out, { recursive: true, force: true })
		const ratelimits = read('test/fixtures/ratelimits.txt')
		const pages = [...docs].map(([path, markdown]) => ({
			slug: path.split('/')[3] ?? 'index',
			markdown,
		}))
		// Configs are never taken from the docs, so it has to agree with the repo's
		for (const { markdown, slug } of pages) {
			const added = addedBindings(markdown)
			if (added) {
				expect(added.trim(), slug).toBe(ratelimits.trim())
			}
		}
		const starter = read('test/fixtures/getting-started.md')
		expect(typecheckSamples({ pages, starter, ratelimits, out })).toEqual([])
		rmSync(out, { recursive: true, force: true })
	}, 300_000)
})
