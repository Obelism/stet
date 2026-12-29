import { getDocs, getHome } from '../../data/content.ts'
import { ORIGIN } from '../../site.ts'
import { sitemap } from '../../sitemap.ts'

export const GET = async () => {
	const docs = (await getDocs()).filter((doc) => !doc.noindex)
	const entries = [
		{ path: '/', changedAt: (await getHome())?.changedAt },
		...docs.map(({ slug, changedAt }) => ({ path: `/docs/${slug}`, changedAt })),
	]
	return new Response(sitemap(ORIGIN, entries), {
		headers: { 'Content-Type': 'application/xml' },
	})
}

export const HEAD = GET

export const getConfig = async () => ({ render: 'dynamic' }) as const
