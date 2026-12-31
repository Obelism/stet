import { noStore } from '@obelism/stet'
import { Suspense } from 'react'
import type { PageProps } from 'waku/router'
import { requestNotFound, requestRedirect } from 'waku/router/server'
import { getContent, loadContent } from '../content.ts'
import { visitorCookie } from '../visitor.ts'

function Broken(): never {
	throw new Error('This part can not render')
}

async function Article({ path, sort }: { path: string; sort: string | null }) {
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
			{sort && <p>{`sorted by ${sort}`}</p>}
			{/* Without a boundary the HTML would be a 500, which is never stored */}
			{content.broken && (
				<Suspense fallback={null}>
					<Broken />
				</Suspense>
			)}
		</article>
	)
}

export default function Page({ params: { slugs }, query }: PageProps<'/[...slugs]'>) {
	const sort = new URLSearchParams(query).get('sort')
	return <Article path={`/${slugs.join('/')}`} sort={sort} />
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
