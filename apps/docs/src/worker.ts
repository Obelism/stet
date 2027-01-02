const SITE = 'https://www.obelism.studio'
const DOCS = `${SITE}/docs/stet`

function moved(path: string) {
	if (path === '/' || path === '/home') {
		return `${SITE}/open-source/stet`
	}
	if (path === '/llms.txt' || path === '/llms-full.txt') {
		return DOCS + path
	}
	if (path === '/docs' || path.startsWith('/docs/')) {
		return DOCS + path.slice('/docs'.length)
	}
}

const text = (status: number, body: string, headers?: Record<string, string>) =>
	new Response(body, {
		status,
		headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers },
	})

export default {
	fetch(request: Request) {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return text(405, 'Method not allowed\n', { Allow: 'GET, HEAD' })
		}
		const url = new URL(request.url)
		const path = url.pathname.replace(/\/+$/, '') || '/'
		if (path === '/robots.txt') {
			return text(200, 'User-agent: *\nAllow: /\n')
		}
		const target = moved(path)
		if (!target) {
			return text(404, 'Not found\n')
		}
		// An old preview link must not hand its token on
		if (url.searchParams.has('cms_token')) {
			url.searchParams.delete('cms_token')
		}
		return new Response(null, {
			status: 301,
			headers: { Location: target + url.search, 'Cache-Control': 'public, max-age=300' },
		})
	},
}
