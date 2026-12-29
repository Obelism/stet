import type { ApiContext } from 'waku/router'
import { movedTo } from '../../../cms/reader.ts'
import { getRedirects, getSources } from '../../../data/content.ts'
import { docMarkdown } from '../../../llms.ts'
import { ORIGIN } from '../../../site.ts'

// Found in the list of sources: nothing is rendered, and a made up slug reads nothing
export const GET = async (_: Request, { params }: ApiContext<'/docs/[slug].md'>) => {
	const doc = (await getSources()).find(({ slug }) => slug === params.slug)
	if (!doc) {
		const to = movedTo(params.slug, await getRedirects())
		if (to) {
			return new Response(null, { status: 308, headers: { Location: `/docs/${to}.md` } })
		}
		return new Response('Not found', { status: 404 })
	}
	const headers = new Headers({
		'Content-Type': 'text/markdown; charset=utf-8',
		// Not to compete with the HTML page
		Link: `<${ORIGIN}/docs/${doc.slug}>; rel="canonical"`,
	})
	if (doc.noindex) {
		headers.set('X-Robots-Tag', 'noindex')
	}
	return new Response(`${docMarkdown(ORIGIN, doc)}\n`, { headers })
}

export const HEAD = GET

export const getConfig = async () => ({ render: 'dynamic' }) as const
