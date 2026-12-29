import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { fixtureReader } from '../src/cms/fixture.ts'
import { renderCode } from '../src/cms/markdown.ts'
import { loadDoc, loadDocs, loadHome } from '../src/cms/reader.ts'
import { llmsFull, llmsIndex } from '../src/llms.ts'
import { robots } from '../src/robots.ts'
import { sitemap } from '../src/sitemap.ts'

it('lists every page for language models and search engines', async () => {
	const home = (await loadHome(fixtureReader))!
	const rows = await loadDocs(fixtureReader)
	const docs = await Promise.all(rows.map(async (row) => (await loadDoc(fixtureReader, row.slug))!))
	const index = llmsIndex('https://example.com', home, rows)
	const full = llmsFull('https://example.com', home, docs)
	for (const row of rows) {
		expect(index).toContain(`](https://example.com/docs/${row.slug}):`)
		expect(full).toContain(`# ${row.title}\n`)
	}
	expect(full).toContain('](https://example.com/docs/pages#tables)')
	expect(full).not.toContain('](/')
	expect(sitemap('https://example.com', ['/a']).match(/<loc>/g)).toHaveLength(1)
	expect(sitemap('', ['/a'])).not.toContain('<loc>')
	expect(robots('https://example.com')).toContain('Sitemap: https://example.com/sitemap.xml\n')
	expect(robots('')).not.toContain('Sitemap')
})

/** WCAG relative luminance. */
function luminance(hex: string) {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const channel = parseInt(hex.slice(i, i + 2), 16) / 255
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

const SAMPLE = `// A comment
import { a } from 'b'
export const c: number = 1 + (await d(\`e \${f}\`))
export const G = () => <p className="h">{null}</p>`

it('has code colours of at least 4.5:1', () => {
	const css = readFileSync(new URL('../src/styles/global.css', import.meta.url), 'utf8')
	const [light, dark] = css.split('@media (prefers-color-scheme: dark)')
	const hex = (block: string, token: string) =>
		'#' +
		new RegExp(`--${token}: (\\d+), (\\d+), (\\d+)`)
			.exec(block)!
			.slice(1)
			.map((value) => Number(value).toString(16).padStart(2, '0'))
			.join('')
	// Code sits on the tile in docs and on the page inside a tile on the landing page
	const themes = { light: light!, dark: dark! }
	const html = renderCode(SAMPLE, 'tsx')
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
