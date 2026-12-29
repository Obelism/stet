// What a page shows: the cached published content, or drafts in a preview.
import type { Entry } from '@obelism/content'
import { getDoc, getDocs, getHome, getRedirects } from '../data/content.ts'
import { draftReader, orPublished, previewToken } from './preview.ts'
import { loadDoc, loadDocs, type Reader } from './reader.ts'
import { codeKey, toHome, type Home } from './views.ts'

/** `live` is what the canvas needs to follow the typing. */
type ShownHome = { home: Home; live?: { entry: Entry; code: Record<string, string> } }

async function publishedHome(): Promise<ShownHome | null> {
	const home = await getHome()
	return home && { home }
}

/** The draft of the landing page, with its code samples already highlighted. */
async function draftHome(reader: Reader): Promise<ShownHome | null> {
	const entry = await reader.page('home')
	if (!entry) {
		return null
	}
	const { renderCode } = await import('./markdown.ts')
	const code: Record<string, string> = {}
	const highlight = (source: string, info: string) =>
		(code[codeKey(source, info)] = renderCode(source, info))
	return { home: toHome(entry, highlight), live: { entry, code } }
}

export function content(query: string) {
	const token = previewToken(new URLSearchParams(query))
	const published = {
		preview: false,
		home: publishedHome,
		docs: () => getDocs(),
		doc: (slug: string) => getDoc(slug),
		redirects: () => getRedirects(),
	}
	if (!token) {
		return published
	}
	const reader = draftReader(token)
	return {
		...published,
		preview: true,
		home: () => orPublished(() => draftHome(reader), publishedHome),
		docs: () => orPublished(() => loadDocs(reader), published.docs),
		doc: (slug: string) =>
			orPublished(
				() => loadDoc(reader, slug),
				() => published.doc(slug),
			),
	}
}
