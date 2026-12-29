import { readFileSync } from 'node:fs'
import { createElement, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { fixtureReader } from '../src/cms/fixture.ts'
import { loadDocs, loadHome } from '../src/cms/reader.ts'
import { JsonLd } from '../src/components/json-ld.tsx'
import { Meta } from '../src/components/meta.tsx'
import manifest from '../src/og.gen.json' with { type: 'json' }
import DocPage from '../src/pages/docs/[slug].tsx'
import { GET as sitemapRoute } from '../src/pages/_api/sitemap.xml.ts'
import { ORIGIN } from '../src/site.ts'
import { sitemap } from '../src/sitemap.ts'
import { DEFAULT_IMAGE, socialImage } from '../src/social-image.ts'
import { docData, homeData } from '../src/structured-data.ts'

const rows = await loadDocs(fixtureReader)
const home = (await loadHome(fixtureReader))!

/** The JSON of the script, as a browser would find it. */
function rendered(data: object) {
	const html = renderToStaticMarkup(createElement(JsonLd, { data }))
	expect(html.match(/<\/script>/g)).toHaveLength(1)
	return JSON.parse(html.slice(html.indexOf('>') + 1, html.lastIndexOf('<')))
}

describe('structured data', () => {
	it('can not be closed by text from Content', () => {
		const description = '</script><script>alert(1)</script>'
		expect(rendered(homeData({ ...home, description }))['@graph'][1].description).toBe(description)
	})

	it('describes the landing page', () => {
		const nodes = rendered(homeData(home))['@graph']
		expect(nodes.map((node: { '@type': string }) => node['@type'])).toEqual([
			'Organization',
			'WebSite',
			'SoftwareSourceCode',
		])
		expect(nodes[2].author).toEqual({ '@id': nodes[0]['@id'] })
	})

	it('describes a docs page', () => {
		const [article, crumbs] = rendered(docData(rows[0]!, DEFAULT_IMAGE))['@graph']
		expect(article).toMatchObject({
			'@type': 'TechArticle',
			headline: 'Getting started',
			url: `${ORIGIN}/docs/getting-started`,
			image: `${ORIGIN}/og.png`,
			dateModified: '2026-01-01T00:00:00.000Z',
			publisher: { '@type': 'Organization', name: 'Obelism' },
		})
		expect(crumbs.itemListElement.map((item: { item: string }) => item.item)).toEqual([
			`${ORIGIN}/`,
			`${ORIGIN}/docs/getting-started`,
		])
		expect(rendered(docData({ ...rows[0]!, changedAt: 0 }, DEFAULT_IMAGE))).not.toHaveProperty(
			'@graph.0.dateModified',
		)
	})
})

function metaTitle(node: ReactNode): string | undefined {
	if (Array.isArray(node)) {
		return node.map(metaTitle).find(Boolean)
	}
	if (!isValidElement<{ title?: string; children?: ReactNode }>(node)) {
		return
	}
	return node.type === Meta ? node.props.title : metaTitle(node.props.children)
}

it('titles a docs page for search engines, with the title as the fallback', async () => {
	const title = async (slug: string) =>
		metaTitle(await DocPage({ path: `/docs/${slug}`, params: { slug }, query: '' }))
	expect(await title('pages')).toBe('Static, cached and dynamic pages · Stet')
	expect(await title('getting-started')).toBe('Getting started · Stet')
})

it('says in the sitemap when a page changed, if known', async () => {
	const xml = await (await sitemapRoute()).text()
	expect(xml.match(/<lastmod>2026-01-01T00:00:00.000Z<\/lastmod>/g)).toHaveLength(rows.length + 1)
	expect(sitemap(ORIGIN, [{ path: '/a', changedAt: 0 }])).not.toContain('lastmod')
})

it('has a social image of the size it says for every page of the manifest', () => {
	for (const [slug, title] of Object.entries(manifest)) {
		const { path } = socialImage(slug, title)
		expect(path).toBe(`/og/${slug}.png`)
		const png = readFileSync(new URL(`../public${path}`, import.meta.url))
		expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630])
		expect(socialImage(slug, `${title}, renamed`)).toBe(DEFAULT_IMAGE)
	}
	expect(socialImage('constructor', 'Constructor')).toBe(DEFAULT_IMAGE)
})
