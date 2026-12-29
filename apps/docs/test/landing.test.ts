import type { Entry } from '@obelism/content'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { fixtureReader } from '../src/cms/fixture.ts'
import { renderCode } from '../src/cms/markdown.ts'
import { loadHome } from '../src/cms/reader.ts'
import { toHome } from '../src/cms/views.ts'
import { Landing } from '../src/components/landing.tsx'

const home = (layout: unknown[]) =>
	toHome({ id: 'e', fields: { layout } } as unknown as Entry, renderCode)

const render = (layout: unknown[]) =>
	renderToStaticMarkup(createElement(Landing, { home: home(layout) }))

const link = { type: 'url', url: '/docs/x' }

describe('landing blocks', () => {
	it('reads a statement, half filled or not', () => {
		const [full, half] = home([
			{ _uid: '1', _type: 'statement', heading: 'A', struck: 'B', rest: 'C', text: 'D', note: 'E' },
			{ _uid: '2', _type: 'statement', struck: 3 },
		]).blocks
		expect(full).toMatchObject({ heading: 'A', struck: 'B', rest: 'C', text: 'D', note: 'E' })
		expect(half).toMatchObject({ heading: '', struck: '', rest: '', text: '', note: '' })
	})

	it('keeps a known figure and ignores any other', () => {
		const figures = ['pages', 'data', 'tags', 'images', 'pie', 'constructor', 4, undefined]
		const { blocks } = home(
			figures.map((figure, at) => ({ _uid: `${at}`, _type: 'feature', figure })),
		)
		expect(blocks.map((block) => block.type === 'feature' && block.figure)).toEqual([
			'pages',
			'data',
			'tags',
			'images',
			undefined,
			undefined,
			undefined,
			undefined,
		])
	})

	it('gives the closing a second button, when whole', () => {
		const [whole, half] = home([
			{ _uid: '1', _type: 'closing', secondaryLabel: 'Go', secondaryLink: link },
			{ _uid: '2', _type: 'closing', secondaryLabel: 'Go' },
		]).blocks
		expect(whole).toMatchObject({ secondary: { label: 'Go', href: '/docs/x' } })
		expect(half).toMatchObject({ secondary: undefined })
	})

	it('renders content without statements or figures', () => {
		const html = render([
			{ _uid: '1', _type: 'hero', heading: 'Hero', terminal: 'npm i' },
			{
				_uid: '2',
				_type: 'feature',
				anchor: 'a',
				heading: 'Feature',
				samples: [{ _uid: '3', _type: 'codeSample', language: 'ts', code: 'const a = 1' }],
			},
			{ _uid: '4', _type: 'closing', heading: 'End', label: 'Go', link },
		])
		expect(html).toContain('<h1>Hero</h1>')
		expect(html).toContain('data-copy')
		expect(html).not.toContain('<table')
		expect(html.match(/<s>/g)).toHaveLength(1)
		expect(html.match(/class="button/g)).toHaveLength(1)
		expect(html).not.toContain('<figcaption class="visually-hidden">')
	})

	it('renders the statement as one heading, and nothing for an empty one', () => {
		const html = render([
			{ _uid: '1', _type: 'statement', heading: 'One', struck: 'two.', rest: 'The data stands.' },
		])
		expect(html.replace(/<[^>]+>/g, '')).toBe('One two. The data stands.')
		expect(html.match(/<h2/g)).toHaveLength(1)
		expect(html).toContain('<s>two.</s>')
		expect(render([{ _uid: '1', _type: 'statement' }])).toBe('')
	})

	it('renders every figure, with samples beside the data one only', () => {
		const sample = { _uid: 's', _type: 'codeSample', filename: 'a.ts', code: 'const a = 1' }
		const feature = (figure: string) =>
			render([{ _uid: figure, _type: 'feature', figure, samples: [sample] }])
		expect(feature('data')).toContain('<th scope="col">Source answers</th>')
		expect(feature('data')).toContain('data-copy')
		for (const [figure, text] of [
			['pages', 'You deploy version 2'],
			['tags', 'Purged'],
			['images', '1920w'],
		] as const) {
			expect(feature(figure)).toContain(text)
			expect(feature(figure)).not.toContain('data-copy')
		}
	})

	it('puts half tiles in rows of two', () => {
		const rows = (...figures: string[]) =>
			render(figures.map((figure, at) => ({ _uid: `${at}`, _type: 'feature', figure })))
				.split(/class="[^"]*pair[^"]*"/)
				.slice(1)
				.map((row) => row.match(/<section/g)?.length)
		expect(rows('tags')).toEqual([1])
		expect(rows('tags', 'images', 'tags')).toEqual([2, 1])
		expect(rows('tags', 'pages', 'images')).toEqual([2, 1])
	})

	it('names the control that pauses the scene', () => {
		const html = render([{ _uid: '1', _type: 'hero', heading: 'Hero' }])
		expect(html).toContain('type="checkbox"')
		expect(html).toContain('>Pause animation</span>')
	})

	it('shows the whole design from the fixture', async () => {
		const { blocks } = (await loadHome(fixtureReader))!
		expect(blocks.map((block) => (block.type === 'feature' ? block.figure : block.type))).toEqual([
			'hero',
			'statement',
			'pages',
			'data',
			'tags',
			'images',
			'points',
			'closing',
		])
	})
})
