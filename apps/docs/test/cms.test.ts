import { ContentClient, type Entry } from '@obelism/content'
import { describe, expect, it, vi } from 'vitest'
import { fixtureReader } from '../src/cms/fixture.ts'
import { renderCode, renderMarkdown } from '../src/cms/markdown.ts'
import { clientReader, loadDoc, loadDocs, loadHome } from '../src/cms/reader.ts'
import { bySection, toDocRow, toHome } from '../src/cms/views.ts'

const highlights = vi.hoisted(() => ({ count: 0 }))
vi.mock('shiki/core', async (original) => {
	const shiki = await original<typeof import('shiki/core')>()
	return {
		...shiki,
		createHighlighterCoreSync: (...options: Parameters<typeof shiki.createHighlighterCoreSync>) => {
			const highlighter = shiki.createHighlighterCoreSync(...options)
			const codeToHtml: typeof highlighter.codeToHtml = (...args) => {
				highlights.count++
				return highlighter.codeToHtml(...args)
			}
			return { ...highlighter, codeToHtml }
		},
	}
})

const entry = (fields: Record<string, unknown>, path = 'docs/x'): Entry => ({
	id: 'entry_x',
	contentType: 'docsPage',
	name: 'x',
	slug: 'x',
	path,
	paths: { en: path },
	publishedAt: '2026-01-01T00:00:00Z',
	firstPublishedAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-01T00:00:00Z',
	fields,
})

describe('markdown from an editor', () => {
	const html = (markdown: string) => renderMarkdown(markdown).html

	it('shows raw HTML as text', () => {
		const out = html('<script>alert(1)</script>\n\nA <img src=x onerror=alert(1)> B')
		expect(out).not.toMatch(/<script|<img/)
		expect(out).toContain('&lt;script&gt;')
	})

	it.each([
		'javascript:alert(1)',
		'JavaScript:alert(1)',
		'java&#115;cript:alert(1)',
		'data:text/html,x',
		'vbscript:x',
		'//evil.example',
		'/\\evil.example',
	])('does not link to %s', (href) => {
		const out = html(`[a](<${href}>) ![b](<${href}>)`)
		expect(out).not.toMatch(/href=|src=/)
		expect(out).toContain('a')
	})

	it('keeps safe links, headings, tables and titled code', () => {
		const { html: out, headings } = renderMarkdown(
			'## Same\n\n## Same\n\n[a](/docs/x#y) [b](https://example.com) [c](#d)\n\n| A |\n| - |\n| 1 |\n\n```ts title="a.ts"\nconst a = 1\n```',
		)
		expect(out.match(/<a href=/g)).toHaveLength(5)
		expect(headings.map((heading) => heading.id)).toEqual(['same', 'same-1'])
		expect(out).toContain('<div class="table" tabindex="0"><table>')
		expect(out).toContain('aria-label="Copy a.ts"')
		expect(out).toContain('color:#F2A15B')
	})

	it('shows a language it has no grammar for as plain text', () => {
		expect(renderCode('<b>', 'cobol')).toContain('cobol')
		expect(renderCode('<b>', 'cobol')).not.toContain('<b>')
	})
})

describe('notes and timelines', () => {
	const html = (markdown: string) => renderMarkdown(markdown).html

	it.each([
		['NOTE', 'note', 'Note'],
		['warning', 'warning', 'Watch out'],
	])('renders a [!%s] quote as a note', (marker, kind, label) => {
		const out = html(`> [!${marker}]\n> With \`code\`.\n>\n> - and a list`)
		expect(out).toContain(`data-kind="${kind}" role="note"`)
		expect(out).toContain(`</svg>${label}</p>`)
		expect(out).toContain('<p>With <code>code</code>.</p>')
		expect(out).toContain('<li>and a list</li>')
		expect(out).not.toMatch(/\[!|<blockquote/)
	})

	it.each(['> [!TIP]\n> x', '> x [!NOTE]', '> [!NOTE] x', '> x'])(
		'keeps %j an ordinary quote',
		(markdown) => {
			expect(html(markdown)).toContain('<blockquote>')
			expect(html(markdown)).not.toContain('class="note"')
		},
	)

	it('escapes what a note holds', () => {
		const out = html('> [!NOTE]\n> <img src=x> [a](javascript:x)')
		expect(out).not.toMatch(/<img|href=/)
		expect(out).toContain('&lt;img')
	})

	const fence = (body: string, info = 'timeline title="When"') => `\`\`\`${info}\n${body}\n\`\`\``

	it('draws a timeline', () => {
		const out = html(fence('`maxAge` | You set it | Served\nKV copy | 30 days | Left\nThe `end`.'))
		expect(out).toContain('<figure class="timeline" aria-label="When">')
		expect(out.match(/<li /g)).toHaveLength(2)
		expect(out).toContain('<span class="timeline-name"><code>maxAge</code></span>')
		expect(out).toContain('<p class="timeline-end">The <code>end</code>.</p>')
	})

	it('leaves a pipe inside code alone', () => {
		const out = html(fence('`a | b` | x | y\nUse `c | d`.'))
		expect(out).toContain('<span class="timeline-name"><code>a | b</code></span>')
		expect(out).toContain('<p class="timeline-end">Use <code>c | d</code>.</p>')
	})

	it.each(['no steps', 'a | b', '| a | b | c |', 'a |  | c', 'a | b | c\nd | e', ''])(
		'shows the malformed timeline %j as code',
		(body) => {
			const out = html(fence(body))
			expect(out).toContain('<figure class="code">')
			expect(out).not.toContain('class="timeline"')
		},
	)

	it('escapes what a timeline holds', () => {
		const out = html(
			fence('<b> | <i> | [a](javascript:x)\n<script> ![b](data:x)', 'timeline title="<img src=x>"'),
		)
		expect(out).not.toMatch(/<b>|<i>|<img|<script|href=|src="/)
		expect(out).toContain('&lt;script&gt;')
	})
})

describe('entries an editor left unfinished', () => {
	it('leaves a doc without a title or a slug out', () => {
		expect(toDocRow(entry({}))).toBeUndefined()
		expect(toDocRow(entry({ title: 'A' }, 'elsewhere'))).toBeUndefined()
		expect(toDocRow(entry({ title: 'A' }))).toMatchObject({ slug: 'x', description: '' })
	})

	it('skips blocks and buttons that can not be shown', () => {
		const home = toHome(
			entry(
				{
					layout: [
						{ _uid: '1', _type: 'unknown' },
						{
							_uid: '2',
							_type: 'closing',
							label: 'Go',
							link: { type: 'url', url: 'javascript:alert(1)' },
						},
						{ _uid: '3', _type: 'feature', samples: null },
					],
				},
				'home',
			),
			renderCode,
		)
		expect(home.blocks.map((block) => block.type)).toEqual(['closing', 'feature'])
		expect(home.blocks[0]).toMatchObject({ button: undefined })
		expect(toHome(entry({ layout: 'no' }, 'home'), renderCode).blocks).toEqual([])
	})
})

describe('what an editor or a lot of content can do to a page', () => {
	it('survives empty items among blocks', () => {
		const layout = [
			null,
			{ _uid: '1', _type: 'points', items: [null, 'text', { _uid: '2', _type: 'point' }] },
			{ _uid: '3', _type: 'feature', samples: [null] },
			{ _uid: '4', _type: '_improve', variants: null },
			{ _uid: '5', _type: 'closing', label: 'Go', link: { type: 'entry' } },
		]
		const home = toHome(entry({ layout }, 'home'), renderCode)
		expect(home.blocks.map((block) => block.type)).toEqual(['points', 'feature', 'closing'])
	})

	it('gives every heading an id of its own, none that the page has', () => {
		const { html, headings } = renderMarkdown(
			'## Content\n\n## A\n\n## A\n\n## A-1\n\n## !!\n\n## On this page',
		)
		const ids = [...html.matchAll(/<h\d id="([^"]*)"/g)].map((match) => match[1])
		expect(ids).toEqual(['content-1', 'a', 'a-1', 'a-1-1', 'section', 'on-this-page-1'])
		expect(headings.map((heading) => heading.id)).toEqual(ids)
	})

	it('does not nest a link in the link of a heading', () => {
		const { html } = renderMarkdown('## Read [the docs](/docs/x)')
		expect(html).toContain('<h2 id="read-the-docs">Read <a href="/docs/x">the docs</a></h2>')
	})

	it('gives the sections of the landing page ids of their own', () => {
		const layout = ['content', 'data', 'data', ''].map((anchor, at) => ({
			_uid: `u${at}`,
			_type: 'closing',
			anchor,
		}))
		const home = toHome(entry({ layout }, 'home'), renderCode)
		expect(home.blocks.map((block) => 'anchor' in block && block.anchor)).toEqual([
			'content-1',
			'data',
			'data-1',
			'u3',
		])
	})

	it('highlights code once however often it is read', () => {
		const before = highlights.count
		const first = renderCode('const once = 1', 'ts')
		expect(renderCode('const once = 1', 'ts')).toBe(first)
		expect(highlights.count).toBe(before + 1)
	})

	it('counts a move as a change', () => {
		const moved = { ...entry({ title: 'A' }), updatedAt: '2026-02-01T00:00:00Z' }
		expect(toDocRow(moved)?.changedAt).toBe(Date.parse(moved.updatedAt))
	})

	it('reads more docs than one answer of the API holds', async () => {
		const items = Array.from({ length: 150 }, (_, at) => entry({ title: 'A' }, `docs/p${at}`))
		const client = new ContentClient({
			token: 't',
			fetch: async (input) => {
				const query = new URL(input instanceof Request ? input.url : input).searchParams
				const skip = Number(query.get('skip') ?? 0)
				const limit = Number(query.get('limit'))
				return Response.json({ items: items.slice(skip, skip + limit), total: items.length })
			},
		})
		expect(await loadDocs(clientReader(client))).toHaveLength(150)
	})

	it('groups neighbours of one section', () => {
		const rows = ['', 'A', 'A', '', 'B'].map((section, at) => ({ section, slug: String(at) }))
		expect(bySection(rows).map((group) => [group.section, group.rows.length])).toEqual([
			['', 1],
			['A', 2],
			['', 1],
			['B', 1],
		])
	})
})

it('reads the fixture as the site reads Content', async () => {
	const docs = await loadDocs(fixtureReader)
	expect(docs.map((doc) => doc.slug)).toEqual(['getting-started', 'pages'])
	expect((await loadDoc(fixtureReader, 'pages'))!.headings).toEqual([
		{ id: 'tables', text: 'Tables', depth: 2 },
	])
	expect(await loadDoc(fixtureReader, 'nope')).toBeNull()
	expect((await loadHome(fixtureReader))!.blocks.map((block) => block.type)).toEqual([
		'hero',
		'feature',
		'points',
		'closing',
	])
})
