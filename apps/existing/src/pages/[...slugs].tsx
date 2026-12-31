import { noStore } from '@obelism/stet'
import type { PageProps } from 'waku/router'
import { requestNotFound, requestRedirect } from 'waku/router/server'
import { getContent, loadContent } from '../content.ts'
import { visitorCookie } from '../visitor.ts'

async function Article({ path }: { path: string }) {
	// A real app checks a secret here: anyone can set a cookie
	const draft = visitorCookie('draft') !== undefined
	let content
	try {
		// Signed in and drafts read the CMS itself, so nothing of them is kept
		content =
			draft || visitorCookie('session') !== undefined
				? await loadContent({ path, draft })
				: await getContent({ path })
	} catch {
		noStore()
		content = { title: 'Back soon', body: 'This page is temporarily unavailable.' }
	}
	if (content.gone) {
		requestNotFound()
	}
	if (content.movedTo) {
		requestRedirect(content.movedTo)
	}
	return (
		<article>
			<h1>{content.title}</h1>
			<p>{content.body}</p>
		</article>
	)
}

export default function Page({ params: { slugs } }: PageProps<'/[...slugs]'>) {
	return <Article path={`/${slugs.join('/')}`} />
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
