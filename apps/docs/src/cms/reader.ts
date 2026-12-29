// What the site reads from Content, as the delivery API answers it. No caching
// here: see `data/content.ts`.
import type { ContentClient, Entry, Redirect } from '@obelism/content'
import {
	toDocRow,
	toHome,
	toMarkdown,
	type Doc,
	type DocRow,
	type DocSource,
	type Home,
} from './views.ts'

export type Reader = {
	docs(): Promise<Entry[]>
	page(path: string): Promise<Entry | null>
	redirects(): Promise<Redirect[]>
}

async function all<Item>(items: AsyncIterable<Item>) {
	const read: Item[] = []
	for await (const item of items) {
		read.push(item)
	}
	return read
}

export const clientReader = (client: ContentClient): Reader => ({
	docs: () => all(client.getAllEntries({ contentType: 'docsPage', parentPath: 'docs' })),
	page: (path) => client.getPage(path),
	redirects: () => all(client.getAllRedirects()),
})

/** The new slug of a doc that moved. */
export function movedTo(slug: string, redirects: Redirect[]) {
	const moved = redirects.find(({ from }) => from === `docs/${slug}`)
	const [folder, to] = moved?.to.split('/') ?? []
	return folder === 'docs' && to ? to : undefined
}

const inOrder = (a: DocRow, b: DocRow) => a.order - b.order || a.title.localeCompare(b.title)

/** Every doc with its Markdown, in one request and without rendering. */
export async function loadSources(reader: Reader): Promise<DocSource[]> {
	const sources = (await reader.docs()).flatMap((entry) => {
		const row = toDocRow(entry)
		return row ? [{ ...row, markdown: toMarkdown(entry) }] : []
	})
	return sources.sort(inOrder)
}

export async function loadDocs(reader: Reader): Promise<DocRow[]> {
	return (await reader.docs()).flatMap((entry) => toDocRow(entry) ?? []).sort(inOrder)
}

// The renderer is only loaded by a read that the cache can not answer
const renderer = () => import('./markdown.ts')

export async function loadDoc(reader: Reader, slug: string): Promise<Doc | null> {
	const entry = await reader.page(`docs/${slug}`)
	const row = entry && toDocRow(entry)
	if (!entry || !row) {
		return null
	}
	const markdown = toMarkdown(entry)
	const { renderMarkdown } = await renderer()
	return { ...row, markdown, ...renderMarkdown(markdown) }
}

export async function loadHome(reader: Reader): Promise<Home | null> {
	const entry = await reader.page('home')
	if (!entry) {
		return null
	}
	const { renderCode } = await renderer()
	return toHome(entry, renderCode)
}
