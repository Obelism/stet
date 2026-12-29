import { defineStet } from '@obelism/stet'
import { env } from 'cloudflare:workers'
import { previewToken } from './cms/preview.ts'

export default defineStet({
	// Content may answer with the previous version for up to 60 seconds
	settle: 90,
	// Other Workers in the account purge too
	purgeBudget: { capacity: 6, refillPerMinute: 2 },
	// A preview renders its drafts anew every time
	bypass: (request) => !!previewToken(new URL(request.url).searchParams),
	onRequest: async (request) => {
		const url = new URL(request.url)
		// The canvas opens the landing page by its path in Content
		if (url.pathname === '/home') {
			url.pathname = '/'
			return Response.redirect(url.href, 307)
		}
		const { pathname } = url
		if (
			(request.method === 'GET' || request.method === 'HEAD') &&
			pathname.length > 1 &&
			pathname.endsWith('/') &&
			!pathname.startsWith('/RSC/') &&
			!pathname.startsWith('/api/')
		) {
			// Not `/\/+$/`, which is quadratic on a path full of slashes
			let end = pathname.length
			while (end > 1 && pathname[end - 1] === '/') {
				end--
			}
			// Appended to the origin: alone, `//host` would lead off the site
			return Response.redirect(url.origin + pathname.slice(0, end) + url.search, 308)
		}
		const headers = new Headers()
		if (previewToken(url.searchParams)) {
			// A made up token of the right shape skips the cache too
			const key = request.headers.get('cf-connecting-ip') ?? ''
			if (!(await env.PREVIEW_LIMIT.limit({ key })).success) {
				return new Response('Too many previews', { status: 429 })
			}
			headers.set('Cache-Control', 'private, no-store')
			// The token is in the address
			headers.set('Referrer-Policy', 'no-referrer')
		} else if (!url.hostname.endsWith('.workers.dev') && !url.pathname.startsWith('/RSC/')) {
			return
		}
		// What the Worker renders never passes `public/_headers`, which says this for files
		headers.set('X-Robots-Tag', 'noindex')
		return { responseHeaders: headers }
	},
})
