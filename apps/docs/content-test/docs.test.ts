// The docs as published in Content, against the code of this checkout.
// `npm run test:content` fetches them first; skipped when nothing was fetched.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Entry } from '@obelism/content'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadDoc, loadDocs, loadHome, type Reader } from '../src/cms/reader.ts'
import type { Doc, Home } from '../src/cms/views.ts'
import { GITHUB, ORIGIN } from '../src/site.ts'
import { commands, files } from '../test/blocks.ts'
import { addedBindings, typecheckSamples } from './samples.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const repo = join(root, '../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

type Fetched = { environment: string; docs: Entry[]; home: Entry }

const fetched: Fetched | undefined = existsSync(join(root, '.content.json'))
	? JSON.parse(read('.content.json'))
	: undefined

const docs = new Map<string, Doc>()
let home: Home

const ids = (html: string) => [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1])
const hrefs = (html: string) => [...html.matchAll(/ href="([^"]+)"/g)].map((match) => match[1]!)
const markdown = (slug: string) => {
	const doc = docs.get(`/docs/${slug}`)
	expect(doc, slug).toBeDefined()
	return doc!.markdown
}

describe.skipIf(!fetched)(`the docs in Content (${fetched?.environment})`, () => {
	beforeAll(async () => {
		const reader: Reader = {
			docs: async () => fetched!.docs,
			page: async (path) =>
				[fetched!.home, ...fetched!.docs].find((entry) => entry.path === path) ?? null,
			redirects: async () => [],
		}
		for (const { slug } of await loadDocs(reader)) {
			docs.set(`/docs/${slug}`, (await loadDoc(reader, slug))!)
		}
		home = (await loadHome(reader))!
	}, 120_000)

	const check = (from: string, href: string) => {
		if (href.startsWith(`${GITHUB}/blob/main/`) || href.startsWith(`${GITHUB}/tree/main/`)) {
			const [path] = href.slice(`${GITHUB}/blob/main/`.length).split('#')
			expect(existsSync(join(repo, path!)), `${from}: ${href}`).toBe(true)
			return
		}
		if (href.startsWith(`${GITHUB}#`)) {
			const readme = readFileSync(join(repo, 'README.md'), 'utf8')
			const headings = [...readme.matchAll(/^#+ (.+)$/gm)].map((match) =>
				match[1]!.toLowerCase().replace(/\s+/g, '-'),
			)
			expect(headings, `${from}: ${href}`).toContain(href.split('#')[1])
			return
		}
		if (/^(https?|mailto):/.test(href)) {
			return
		}
		const [path, anchor] = href.split('#')
		const page = path || from
		if (page === '/') {
			if (anchor) {
				const anchors = home.blocks.map((block) => ('anchor' in block ? block.anchor : ''))
				expect(anchors, `${from}: ${href}`).toContain(anchor)
			}
			return
		}
		const doc = docs.get(page)
		expect(doc, `${from}: ${href}`).toBeDefined()
		if (anchor) {
			expect(ids(doc!.html), `${from}: ${href}`).toContain(anchor)
		}
	}

	it('have pages and a landing page', () => {
		expect(docs.size).toBeGreaterThan(5)
		expect(home.blocks.length).toBeGreaterThan(0)
	})

	it('link to what exists', () => {
		for (const [path, doc] of docs) {
			for (const href of hrefs(doc.html)) {
				check(path, href)
			}
		}
		for (const block of home.blocks) {
			const buttons =
				block.type === 'hero'
					? [block.primary, block.secondary]
					: block.type === 'closing'
						? [block.button]
						: []
			for (const button of buttons) {
				if (button) {
					check('/', button.href)
				}
			}
		}
		const source = read('src/components/header.tsx')
		for (const href of hrefs(source)) {
			check('/', href)
		}
		const readme = readFileSync(join(repo, 'README.md'), 'utf8')
		for (const [, href] of readme.matchAll(/\]\(([^)]+)\)/g)) {
			if (href!.startsWith(`${ORIGIN}/docs/`)) {
				check('README.md', href!.slice(ORIGIN.length))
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
			expect(api, name).toMatch(new RegExp(`^### ${name}$`, 'm'))
		}
	})

	// The tarball test follows the fixture, so that it needs no Content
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
		const pages = [...docs.values()]
		// Configs are never taken from Content, so it has to agree with the repo's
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

	/** WCAG relative luminance. */
	function luminance(hex: string) {
		const [r, g, b] = [1, 3, 5].map((i) => {
			const channel = parseInt(hex.slice(i, i + 2), 16) / 255
			return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
		})
		return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
	}

	it('have code colours of at least 4.5:1', () => {
		const css = read('src/styles/global.css')
		const [light, dark] = css.split('@media (prefers-color-scheme: dark)')
		const hex = (block: string, name: string) =>
			'#' +
			new RegExp(`--${name}: (\\d+), (\\d+), (\\d+)`)
				.exec(block)!
				.slice(1)
				.map((value) => Number(value).toString(16).padStart(2, '0'))
				.join('')
		// Code sits on the tile in docs and on the page inside a tile on the landing page
		const themes = { light: light!, dark: dark! }
		const html = JSON.stringify(home.blocks) + [...docs.values()].map((doc) => doc.html).join('')
		for (const [theme, block] of Object.entries(themes)) {
			const colors = new Set(
				[...html.matchAll(new RegExp(`--shiki-${theme}:(#[0-9a-fA-F]{6})`, 'g'))].map((m) => m[1]!),
			)
			expect(colors.size).toBeGreaterThan(3)
			for (const background of [hex(block, 'tile'), hex(block, 'page')]) {
				for (const color of colors) {
					const [a, b] = [luminance(color), luminance(background)].sort((x, y) => y - x)
					expect((a! + 0.05) / (b! + 0.05), `${color} on ${background}`).toBeGreaterThanOrEqual(4.5)
				}
			}
		}
	})
})
