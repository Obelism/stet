import { describe, expect, it } from 'vitest'
// Waku's own encoders, so a change in the protocol fails here
import { encodeRoutePath } from '../../../node_modules/waku/dist/router/isomorphic-utils/router-protocol.js'
import { encodeRscPath } from '../../../node_modules/waku/dist/lib/utils-isomorphic/rsc-path.js'
import {
	encodeRouteRscPath,
	matchPage,
	pageRoutes,
	parseRouteRscPathname,
	hasPolicy,
	toPageRequest,
} from '../src/routes.ts'

const files = [
	'./pages/_layout.tsx',
	'./pages/_root.tsx',
	'./pages/index.tsx',
	'./pages/account.tsx',
	'./pages/(shop)/collections/[id].tsx',
	'./pages/(shop)/_layout.tsx',
	'./pages/products/[handle].tsx',
	'./pages/products/new.tsx',
	'./pages/products/sale.tsx',
	'./pages/docs/[...path].tsx',
	'./pages/docs/search.tsx',
	'./pages/[slug].tsx',
	'./pages/about/index.tsx',
	'./pages/files/@[name].tsx',
	'./pages/_components/button.tsx',
	'./pages/products/_hooks/use.ts',
	'./pages/_slices/clock.tsx',
	'./pages/_interceptors/auth.ts',
	'./pages/_api/products/feed.ts',
	'./pages/_api/hooks/index.ts',
	'./pages/_private.tsx',
]

const pages = pageRoutes(
	files,
	{},
	{
		'/products/[handle]': { maxAge: 1, swr: 1 },
		'/products/sale': { maxAge: 2, swr: 1 },
		'/collections/[id]': { maxAge: 3, swr: 1, searchParams: ['sort', 'page'] },
		'/docs/[...path]': { maxAge: 4, swr: 1 },
		'/': { maxAge: 5, swr: 1 },
		'/[slug]': { maxAge: 6, swr: 1 },
	},
)

describe('matchPage', () => {
	const maxAge = (path: string) => matchPage(pages, path)?.maxAge

	it('takes the most specific route, cached or not', () => {
		expect(maxAge('/products/sale')).toBe(2)
		expect(maxAge('/products/tee')).toBe(1)
		expect(maxAge('/products/new')).toBeUndefined()
		expect(maxAge('/products/feed')).toBeUndefined()
		expect(maxAge('/docs/search')).toBeUndefined()
		expect(maxAge('/about')).toBeUndefined()
		expect(maxAge('/_private')).toBeUndefined()
		expect(maxAge('/anything')).toBe(6)
	})
	it('matches the whole path only', () => {
		expect(maxAge('/products/tee/reviews')).toBeUndefined()
		expect(maxAge('/products//tee')).toBeUndefined()
		expect(maxAge('/docs/a/b')).toBe(4)
		expect(maxAge('/')).toBe(5)
		expect(maxAge('/collections/a')).toBe(3)
	})
	it('gives the fixed text around a param priority', () => {
		const files = ['./pages/files/@[name].tsx', './pages/files/[name].tsx']
		const cached = pageRoutes(files, {}, { '/files/[name]': { maxAge: 1, swr: 1 } })
		expect(matchPage(cached, '/files/@a')).toBeUndefined()
		expect(matchPage(cached, '/files/a')?.maxAge).toBe(1)
	})
	it('leaves ignored folders, slices and interceptors out of the routes', () => {
		const paths = pages.map((route) => route.path)
		expect(paths).not.toContain('/_slices/clock')
		expect(paths).not.toContain('/_components/button')
		expect(paths).not.toContain('/products/_hooks/use')
		expect(paths).not.toContain('/_interceptors/auth')
		expect(paths).toContain('/hooks/index')
	})
})

describe('pageRoutes', () => {
	it.each(['/nope', '/_slices/clock', '/products/feed'])(
		'refuses a policy for %s, which is no page',
		(path) => {
			expect(() => pageRoutes(files, {}, { [path]: { maxAge: 1, swr: 1 } })).toThrow(path)
		},
	)
})

describe('RSC route paths', () => {
	const paths = ['/', '/products/tee', '/_internal', '/a_', '/_', '/caf%C3%A9', '/_root']

	it.each(paths)('encodes %s as Waku does', (path) => {
		const encoded = encodeRscPath(encodeRoutePath(path))
		expect(encodeRouteRscPath(path)).toBe(encoded)
		expect(parseRouteRscPathname(`/RSC/${encoded}`)).toBe(path)
	})

	it('rejects what Waku would not produce', () => {
		for (const pathname of [
			'/RSC/R/_root_.txt',
			'/RSC/S/clock.txt',
			'/RSC/F/abc/save.txt',
			'/RSC/R/products/.%2e/x.txt',
			'/RSC/R/products/tee',
			'/RSC/R/_oops.txt_',
		]) {
			expect(parseRouteRscPathname(pathname)).toBeNull()
		}
	})
})

const request = (url: string, init?: RequestInit) =>
	toPageRequest(new Request(`https://shop.test${url}`, init), pages)?.request

describe('toPageRequest', () => {
	it('leaves a request with an uncached param alone, for HTML and RSC', () => {
		const some = pageRoutes(
			['./pages/a.tsx'],
			{},
			{
				'/a': { maxAge: 1, swr: 0, uncachedParams: (name, value) => name === 'q' && value !== 'x' },
			},
		)
		const to = (path: string) => toPageRequest(new Request(`https://shop.test${path}`), some)
		const rsc = (query: string) => `/RSC/R/a.txt?query=${encodeURIComponent(query)}`
		for (const path of ['/a?q=1', rsc('q=1'), '/a?q=x&q=1']) {
			expect(to(path), path).toBeNull()
		}
		for (const path of ['/a?q=x', rsc('q=x'), '/a?other=1', rsc('')]) {
			expect(to(path), path).not.toBeNull()
		}
	})
	it('does not cache a repeated allowed param, for HTML and RSC', () => {
		const query = encodeURIComponent('sort=price&sort=price')
		expect(request('/collections/a?sort=price&sort=price')).toBeUndefined()
		expect(request(`/RSC/R/collections/a.txt?query=${query}`)).toBeUndefined()
		expect(request('/collections/a?sort=price&utm=1&utm=2')).toBeDefined()
	})
	it('keeps only allowed search params, sorted', () => {
		expect(request('/collections/a?utm_source=x&sort=price&page=2')?.url).toBe(
			'https://shop.test/collections/a?page=2&sort=price',
		)
		expect(request('/products/tee?utm_source=x')?.url).toBe('https://shop.test/products/tee')
	})
	it('filters the query inside an RSC request', () => {
		const query = encodeURIComponent('utm=1&sort=price&page=2')
		expect(request(`/RSC/R/collections/a.txt?query=${query}&extra=1`)?.url).toBe(
			`https://shop.test/RSC/R/collections/a.txt?query=${encodeURIComponent('page=2&sort=price')}`,
		)
		expect(request('/RSC/R/products/tee.txt')?.url).toBe(
			'https://shop.test/RSC/R/products/tee.txt?query=',
		)
	})
	it('drops everything a visitor could fragment or poison the cache with', () => {
		const headers = request('/products/tee', {
			headers: {
				cookie: 'a=1',
				authorization: 'Bearer x',
				'x-waku-etags': '{}',
				range: 'bytes=0-1',
				'if-none-match': '"a"',
				'x-forwarded-host': 'evil.test',
				'cf-visitor': '{"scheme":"https"}',
			},
		})!.headers
		expect([...headers]).toEqual([
			['accept', 'text/html'],
			['cf-visitor', '{"scheme":"https"}'],
		])
	})
	it('ignores other methods and unmatched paths', () => {
		expect(request('/products/tee', { method: 'POST' })).toBeUndefined()
		expect(request('/account')).toBeUndefined()
		expect(request('/RSC/S/clock.txt')).toBeUndefined()
		expect(request('/products/tee/index.html')).toBeUndefined()
		expect(request('/products/tee/')).toBeUndefined()
		expect(request('/products/tee/?utm_source=x')).toBeUndefined()
	})
})

describe('a catch-all policy', () => {
	const life = { maxAge: 1, swr: 1 }
	const seen: string[] = []
	const covered = pageRoutes(
		['./pages/[...slugs].tsx', './pages/account.tsx'],
		{},
		{
			'/[...slugs]': {
				...life,
				match: (path) => {
					seen.push(path)
					return ['/', '/about', '/café', '/.well-known/x', '/a b'].includes(path)
				},
			},
		},
	)
	const to = (path: string) => toPageRequest(new Request(`https://shop.test${path}`), covered)

	it.each([
		['/', '/'],
		['/about', '/about'],
		['/caf%C3%A9', '/café'],
		['/a%20b', '/a b'],
		['/RSC/R/_root.txt', '/'],
		['/RSC/R/about.txt', '/about'],
	])('gives `match` the decoded path of %s', (path, decoded) => {
		seen.length = 0
		expect(to(path)).not.toBeNull()
		expect(seen).toEqual([decoded])
	})

	it('has no cached page with a trailing slash, but still a policy', () => {
		expect(to('/about/')).toBeNull()
		expect(hasPolicy(new Request('https://shop.test/about/'), covered)).toBe(true)
	})

	it.each([
		'/nope',
		'/RSC/R/nope.txt',
		'/a%2fb',
		'/a%2Fb',
		'/a%5cb',
		'/a%5Cb',
		'/RSC/R/a%2fb.txt',
		'/%zz',
		'/RSC/R/%zz.txt',
		'/%C3',
	])('does not cover %s', (path) => {
		expect(to(path)).toBeNull()
	})

	it.each([
		'/%61bout',
		'/RSC/R/%61bout.txt',
		'/%61ccount',
		'/RSC/R/%61ccount.txt',
		'/%41',
		'/%5A',
		'/%30',
		'/a%2Db',
		'/a%2eb',
		'/a%5Fb',
		'/a%7Eb',
	])('never covers the needless escape of %s', (path) => {
		seen.length = 0
		expect(to(path)).toBeNull()
		expect(seen).toEqual([])
		const files = ['./pages/[...slugs].tsx', './pages/account.tsx']
		const open = pageRoutes(files, {}, { '/[...slugs]': life })
		expect(toPageRequest(new Request(`https://shop.test${path}`), open)).toBeNull()
	})

	it('never covers a needless escape in a param', () => {
		const routes = pageRoutes(['./pages/[slug].tsx'], {}, { '/[slug]': life })
		expect(matchPage(routes, '/%61bc')).toBeUndefined()
		expect(matchPage(routes, '/a%20b')).toBe(life)
		expect(matchPage(routes, '/%2561')).toBe(life)
	})

	it.each([
		'/.well-known',
		'/.well-known/x',
		'/.well-known/%zz',
		'/.well-known%2fx',
		'/.well-known%2Fx',
		'/.well-known%5cx',
		'/.well-known/a/b',
		'/%2ewell-known/x',
		'/%2Ewell-known',
		'/.well%2Dknown/x',
		'/RSC/R/.well-known/x.txt',
	])('never covers %s', (path) => {
		seen.length = 0
		expect(to(path)).toBeNull()
		expect(seen).toEqual([])
		const open = pageRoutes(['./pages/[...slugs].tsx'], {}, { '/[...slugs]': life })
		expect(toPageRequest(new Request(`https://shop.test${path}`), open)).toBeNull()
	})

	it('leaves well-known out of any route with a catch-all', () => {
		const files = ['./pages/[lang]/[...rest].tsx', './pages/[...rest]/end.tsx']
		const routes = pageRoutes(files, {}, { '/[lang]/[...rest]': life, '/[...rest]/end': life })
		for (const path of ['/.well-known/x', '/.well-known/end']) {
			expect(matchPage(routes, path), path).toBeUndefined()
		}
		expect(matchPage(routes, '/.well-knownish/x')).toBe(life)
	})

	it('keeps the policy of a literal well-known page', () => {
		const files = ['./pages/[...rest].tsx', './pages/.well-known/terms.tsx']
		const routes = pageRoutes(files, {}, { '/.well-known/terms': life })
		expect(matchPage(routes, '/.well-known/terms')).toBe(life)
		expect(matchPage(routes, '/%2ewell-known/other')).toBeUndefined()
	})

	it('does not fall through to another policy, and leaves other routes theirs', () => {
		const files = ['./pages/[...rest].tsx', './pages/docs/[...path].tsx', './pages/about.tsx']
		const routes = pageRoutes(
			files,
			{},
			{ '/[...rest]': life, '/docs/[...path]': { ...life, match: () => false }, '/about': life },
		)
		expect(matchPage(routes, '/docs/a')).toBeUndefined()
		expect(matchPage(routes, '/about')).toBe(life)
		expect(to('/account')).toBeNull()
	})
})
