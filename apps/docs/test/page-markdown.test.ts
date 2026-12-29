import { expect, it, vi } from 'vitest'
import type { DocSource } from '../src/cms/views.ts'
import { llmsFull, llmsIndex } from '../src/llms.ts'
import { GET } from '../src/pages/_api/docs/[slug].md.ts'
import { ORIGIN } from '../src/site.ts'

const { open, hidden } = vi.hoisted(() => {
	const doc = (slug: string, noindex: boolean): DocSource => ({
		id: slug,
		slug,
		title: slug,
		seoTitle: '',
		description: 'D',
		section: '',
		order: 1,
		noindex,
		changedAt: 0,
		markdown: 'See [data](/docs/data).\n',
	})
	return { open: doc('open', false), hidden: doc('hidden', true) }
})
vi.mock('../src/data/content.ts', () => ({
	getSources: async () => [open, hidden],
	getRedirects: async () => [{ from: 'docs/old', to: 'docs/open' }],
}))

const get = (slug: string) => GET(new Request(`${ORIGIN}/docs/${slug}.md`), { params: { slug } })

it('answers a page as Markdown, pointing to the HTML page', async () => {
	const response = await get('open')
	expect(await response.text()).toBe(`# open\n\nD\n\nSee [data](${ORIGIN}/docs/data).\n`)
	expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
	expect(response.headers.get('Link')).toBe(`<${ORIGIN}/docs/open>; rel="canonical"`)
	expect(response.headers.get('X-Robots-Tag')).toBeNull()
})

it('keeps a hidden page out of the index and the lists', async () => {
	expect((await get('hidden')).headers.get('X-Robots-Tag')).toBe('noindex')
	const home = { id: 'h', title: 'T', description: 'D', changedAt: 0, blocks: [] }
	for (const list of [
		llmsIndex(ORIGIN, home, [open, hidden]),
		llmsFull(ORIGIN, home, [open, hidden]),
	]) {
		expect(list).toContain('open')
		expect(list).not.toContain('hidden')
	}
})

it('sends a page that moved on', async () => {
	const response = await get('old')
	expect(response.status).toBe(308)
	expect(response.headers.get('Location')).toBe('/docs/open.md')
})

it('does not find an unknown page', async () => {
	expect((await get('nope')).status).toBe(404)
})
