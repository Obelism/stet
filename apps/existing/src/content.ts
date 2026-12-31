import { defineData } from '@obelism/stet'

export type Content = {
	title: string
	body: string
	gone?: boolean
	movedTo?: '/'
	broken?: boolean
}

const CMS = 'https://cms.example'
const TIME_LIMIT_MS = 1000

export async function loadContent({ path, draft }: { path: string; draft?: boolean }) {
	const url = new URL('/pages', CMS)
	url.searchParams.set('path', path)
	if (draft) {
		url.searchParams.set('draft', '1')
	}
	const response = await fetch(url, { signal: AbortSignal.timeout(TIME_LIMIT_MS) })
	if (!response.ok) {
		throw new Error(`The CMS answered ${response.status}`)
	}
	return response.json<Content>()
}

export const getContent = defineData({
	name: 'content',
	maxAge: 300,
	tags: (_content, { path }: { path: string }) => [`page:${path}`],
	load: loadContent,
})
