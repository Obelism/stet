import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Meta } from '../src/components/meta.tsx'
import { ORIGIN } from '../src/site.ts'

const meta = (path?: string) =>
	renderToStaticMarkup(createElement(Meta, { title: 'T', description: 'D', path }))

describe('meta', () => {
	it('gives a page its address and the social image', () => {
		const html = meta('/docs/pages')
		for (const tag of [
			`<link rel="canonical" href="${ORIGIN}/docs/pages"/>`,
			`<meta property="og:url" content="${ORIGIN}/docs/pages"/>`,
			'<meta property="og:title" content="T"/>',
			'<meta property="og:description" content="D"/>',
			`<meta property="og:image" content="${ORIGIN}/og.png"/>`,
			'<meta name="twitter:card" content="summary_large_image"/>',
		]) {
			expect(html).toContain(tag)
		}
		expect(html).not.toContain('noindex')
	})

	it('keeps a page without an address out of the index', () => {
		expect(meta()).toContain('<meta name="robots" content="noindex"/>')
		expect(meta()).not.toContain('og:image')
	})

	it('names an image of the size it says', () => {
		const png = readFileSync(new URL('../public/og.png', import.meta.url))
		expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630])
	})
})

/** The rules of `_headers`: a pattern, and the headers it sets. */
const rules = new Map(
	readFileSync(new URL('../public/_headers', import.meta.url), 'utf8')
		.replace(/^#.*\n/gm, '')
		.trim()
		.split(/\n\s*\n/)
		.map((block) => {
			const [pattern, ...headers] = block.split('\n').map((line) => line.trim())
			return [pattern!, headers]
		}),
)

describe('_headers', () => {
	it('keeps the workers.dev preview out of the index', () => {
		expect(rules.get('https://:worker.:account.workers.dev/*')).toEqual(['X-Robots-Tag: noindex'])
	})

	it('leaves the site itself in it', () => {
		expect(rules.get('/*') ?? []).not.toContain('X-Robots-Tag: noindex')
	})
})
