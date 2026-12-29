// Content entries as the pages show them. Whatever an editor left out or half
// filled in is skipped here, so that it can not break a page.
import { isImproveBlock, linkHref, pickImproveVariant, SAFE_HREF } from '@obelism/content'
import type { Block, Entry, Link } from '@obelism/content'
import { slugify, uniqueIds } from './slugify.ts'

export type Heading = { id: string; text: string; depth: number }
export type DocRow = {
	id: string
	slug: string
	title: string
	/** Empty when search engines get the title. */
	seoTitle: string
	description: string
	section: string
	order: number
	noindex: boolean
	/** Published or moved, whichever was last. */
	changedAt: number
}
export type DocSource = DocRow & { markdown: string }
export type Doc = DocSource & { markdown: string; html: string; headings: Heading[] }

export type Button = { label: string; href: string }
const FIGURES = ['pages', 'data', 'tags', 'images'] as const
export type Figure = (typeof FIGURES)[number]
export type HomeBlock = { uid: string } & (
	| {
			type: 'hero'
			heading: string
			highlight: string
			text: string
			primary?: Button
			secondary?: Button
			terminal?: string
			caption: string
	  }
	| {
			type: 'feature'
			anchor: string
			heading: string
			highlight: string
			text: string
			figure?: Figure
			samples: { uid: string; html: string }[]
	  }
	| {
			type: 'statement'
			heading: string
			struck: string
			rest: string
			text: string
			note: string
	  }
	| {
			type: 'points'
			anchor: string
			heading: string
			highlight: string
			items: { uid: string; title: string; text: string }[]
	  }
	| {
			type: 'closing'
			anchor: string
			heading: string
			text: string
			button?: Button
			secondary?: Button
	  }
)
export type Home = {
	id: string
	title: string
	description: string
	changedAt: number
	blocks: HomeBlock[]
}

export type Highlight = (code: string, info: string) => string

/** Finds code a draft highlighted on the server, in the canvas. */
export const codeKey: Highlight = (code, info) => `${info}\n${code}`
type Ids = ReturnType<typeof uniqueIds>

const string = (value: unknown) => (typeof value === 'string' ? value : '')
const time = (value: unknown) => Date.parse(string(value)) || 0
const changedAt = ({ publishedAt, updatedAt }: Entry) =>
	Math.max(time(publishedAt), time(updatedAt))

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

const isBlock = (value: unknown): value is Block =>
	isRecord(value) && typeof value._type === 'string' && typeof value._uid === 'string'

const isLink = (value: unknown): value is Extract<Link, { type: 'entry' | 'url' }> =>
	isRecord(value) &&
	((value.type === 'url' && typeof value.url === 'string') ||
		(value.type === 'entry' && isRecord(value.entry)))

const blocks = (value: unknown): Block[] =>
	(Array.isArray(value) ? value : [])
		.filter(isBlock)
		.flatMap((block) => {
			if (!isImproveBlock(block)) {
				return [block]
			}
			return isRecord(block.variants) ? pickImproveVariant(block, null) : []
		})
		.filter(isBlock)

function button(label: unknown, link: unknown): Button | undefined {
	const href = isLink(link)
		? linkHref(link, { url: (path) => (path === 'home' ? '/' : `/${path}`) })
		: undefined
	return string(label) && href && SAFE_HREF.test(href) ? { label: string(label), href } : undefined
}

export function toDocRow(entry: Entry): DocRow | undefined {
	const { fields } = entry
	const slug = string(entry.path).split('/')[1]
	const title = string(fields.title)
	if (!slug || !title) {
		return
	}
	return {
		id: entry.id,
		slug,
		title,
		seoTitle: string(fields.seoTitle),
		description: string(fields.description),
		section: string(fields.section),
		order: typeof fields.order === 'number' ? fields.order : Number.MAX_SAFE_INTEGER,
		noindex: fields.noindex === true,
		changedAt: changedAt(entry),
	}
}

export const toMarkdown = (entry: Entry) => string(entry.fields.body)

/** Rows in order, those next to each other in one section together. */
export function bySection<Row extends { section: string }>(rows: Row[]) {
	const groups: { section: string; rows: Row[] }[] = []
	for (const row of rows) {
		const group = groups.at(-1)
		if (group?.section === row.section) {
			group.rows.push(row)
		} else {
			groups.push({ section: row.section, rows: [row] })
		}
	}
	return groups
}

function toBlock(fields: Block, highlight: Highlight, id: Ids): HomeBlock | undefined {
	const block = fields
	const uid = block._uid
	const heading = string(fields.heading)
	const highlighted = string(fields.highlight)
	const text = string(fields.text)
	switch (block._type) {
		case 'hero': {
			const terminal = string(fields.terminal)
			return {
				type: 'hero',
				uid,
				heading,
				highlight: highlighted,
				text,
				primary: button(fields.primaryLabel, fields.primaryLink),
				secondary: button(fields.secondaryLabel, fields.secondaryLink),
				terminal: terminal ? highlight(terminal, 'sh title="Terminal"') : undefined,
				caption: string(fields.caption),
			}
		}
		case 'feature':
			return {
				type: 'feature',
				uid,
				anchor: id(slugify(string(fields.anchor)), uid),
				heading,
				highlight: highlighted,
				text,
				figure: FIGURES.find((figure) => figure === fields.figure),
				samples: blocks(fields.samples).map((sample) => {
					const { filename, language, code } = sample
					const info = `${string(language)} title="${string(filename).replaceAll('"', '')}"`
					return { uid: sample._uid, html: highlight(string(code), info) }
				}),
			}
		case 'statement':
			return {
				type: 'statement',
				uid,
				heading,
				struck: string(fields.struck),
				rest: string(fields.rest),
				text,
				note: string(fields.note),
			}
		case 'points':
			return {
				type: 'points',
				uid,
				anchor: id(slugify(string(fields.anchor)), uid),
				heading,
				highlight: highlighted,
				items: blocks(fields.items).map((item) => {
					const { title, text } = item
					return { uid: item._uid, title: string(title), text: string(text) }
				}),
			}
		case 'closing':
			return {
				type: 'closing',
				uid,
				anchor: id(slugify(string(fields.anchor)), uid),
				heading,
				text,
				button: button(fields.label, fields.link),
				secondary: button(fields.secondaryLabel, fields.secondaryLink),
			}
	}
}

export function toHome(entry: Entry, highlight: Highlight): Home {
	const { fields } = entry
	const id = uniqueIds()
	return {
		id: entry.id,
		title: string(fields.title),
		description: string(fields.description),
		changedAt: changedAt(entry),
		blocks: blocks(fields.layout).flatMap((block) => toBlock(block, highlight, id) ?? []),
	}
}
