import { getDocs } from '../../data/content.ts'
import { ORIGIN } from '../../site.ts'
import { sitemap } from '../../sitemap.ts'

export const GET = async () => {
	const docs = (await getDocs()).filter((doc) => !doc.noindex)
	return new Response(sitemap(ORIGIN, ['/', ...docs.map((doc) => `/docs/${doc.slug}`)]), {
		headers: { 'Content-Type': 'application/xml' },
	})
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
