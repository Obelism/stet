import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { withResponseHeaders } from '../src/gateway.ts'
import { files } from './virtual-pages.ts'
import { createWorker, type GatewayResult } from '../src/worker.ts'
import { env, exports } from './cloudflare-workers.ts'

// As deployed, where there is a cache. Vitest counts as dev
const runtime = vi.hoisted(() => ({ uncached: false }))
vi.mock('../src/env.ts', async (original) => ({
	...(await original<typeof import('../src/env.ts')>()),
	isUncachedRuntime: () => runtime.uncached,
}))

files.push('./pages/a.tsx', './pages/b.tsx')
const pages = {
	'/a': { maxAge: 10, swr: 20, uncachedParams: (name) => name === 'x' },
}
const cached = {
	'Cache-Control': 'public, max-age=0, must-revalidate',
	'Cloudflare-CDN-Cache-Control': 'public, max-age=10',
}
const cookie = () => new Headers({ 'Set-Cookie': 'v=1' })

let hook: (request: Request) => GatewayResult
const appRequests: Request[] = []
const assetPaths: string[] = []
const fromApp = () => new Response('page', { headers: { ...cached, 'X-Entrypoint-Ran': '1' } })
let app: (request: Request) => Promise<Response>
const { handler } = createWorker({
	waku: { fetch: async () => new Response('dynamic') },
	pages,
	onRequest: (request) => hook(request),
})
const call = (path: string, init?: RequestInit) =>
	handler.fetch(new Request(`https://h${path}`, init), {}, {} as ExecutionContext)

beforeAll(() => {
	env.VERSION = { id: 'v' }
	env.ASSETS = {
		fetch: async (request: Request) => {
			const { pathname } = new URL(request.url)
			assetPaths.push(pathname)
			return pathname === '/static'
				? new Response('asset', { headers: cached })
				: new Response(null, { status: 404 })
		},
	}
	exports.App = () => ({
		fetch: async (request: Request) => {
			appRequests.push(request)
			return app(request)
		},
	})
})

beforeEach(() => {
	hook = () => undefined
	app = async () => fromApp()
	assetPaths.length = 0
	appRequests.length = 0
})

describe('the App entrypoint', () => {
	beforeAll(() => {
		vi.spyOn(console, 'warn').mockImplementation(() => {})
	})

	it('keeps its marker from the visitor', async () => {
		const response = await call('/a')
		expect(await response.text()).toBe('page')
		expect(response.headers.has('X-Entrypoint-Ran')).toBe(false)
		expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBe('public, max-age=10')
	})

	it.each<[string, () => Promise<Response>]>([
		['it did not run', async () => new Response(null, { status: 500 })],
		['the call throws', () => Promise.reject(new Error('lost'))],
	])('is rendered around when %s', async (_, broken) => {
		app = broken
		for (const path of ['/a', '/RSC/R/a.txt']) {
			const response = await call(path)
			expect([response.status, await response.text()]).toEqual([200, 'dynamic'])
		}
	})

	it('has its redirect passed to the visitor, not followed to the target', async () => {
		// As a binding does: a `follow` request gets the target's page
		app = async (request) =>
			request.redirect === 'follow'
				? fromApp()
				: new Response(null, {
						status: 308,
						headers: { Location: '/b', 'X-Entrypoint-Ran': '1' },
					})
		const response = await call('/a')
		expect([response.status, response.headers.get('Location')]).toEqual([308, '/b'])
	})

	it('is believed when it ran and failed', async () => {
		app = async () =>
			new Response('Refresh failed', { status: 503, headers: { 'X-Entrypoint-Ran': '1' } })
		const response = await call('/a')
		expect([response.status, await response.text()]).toEqual([503, 'Refresh failed'])
		expect(response.headers.has('X-Entrypoint-Ran')).toBe(false)
	})
})

describe('the assets', () => {
	it('are not asked for a route that renders on request', async () => {
		for (const path of ['/a?x=1', '/RSC/R/a.txt?query=x%3D1']) {
			expect(await (await call(path)).text()).toBe('dynamic')
		}
		expect(assetPaths).toEqual([])
		await call('/b')
		expect(assetPaths).toEqual(['/b'])
	})
})

describe('an upgrade', () => {
	// Node can not construct one
	const upgrade = Object.create(Response.prototype, {
		status: { value: 101 },
		webSocket: { value: {} },
	}) as Response

	it('is returned as it is', async () => {
		hook = () => upgrade
		expect(await call('/a')).toBe(upgrade)
		app = async () => upgrade
		expect(withResponseHeaders(upgrade, cookie())).toBe(upgrade)
	})
})

describe('onRequest', () => {
	it('can answer a request itself', async () => {
		hook = () => Response.json({ ok: true })
		expect(await (await call('/a')).json()).toEqual({ ok: true })
		expect(appRequests).toHaveLength(0)
	})

	it('adds a cookie after the cache, to a private response', async () => {
		hook = () => ({ responseHeaders: cookie() })
		const response = await call('/a', { headers: { cookie: 'x=1' } })
		expect(await response.text()).toBe('page')
		expect(response.headers.getSetCookie()).toEqual(['v=1'])
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate')
		expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBeNull()
		expect(appRequests.at(-1)!.headers.get('cookie')).toBeNull()
	})

	it('serves static pages from the assets', async () => {
		hook = () => ({ responseHeaders: cookie() })
		const response = await call('/static')
		expect(await response.text()).toBe('asset')
		expect(response.headers.getSetCookie()).toEqual(['v=1'])
	})

	it('leaves the response alone without headers to add', async () => {
		hook = () => undefined
		const response = await call('/other')
		expect(await response.text()).toBe('dynamic')
		expect(response.headers.get('Cache-Control')).toBeNull()
	})

	it('does not wait for a streamed body', async () => {
		const stream = new ReadableStream({ start: () => {} })
		const response = withResponseHeaders(new Response(stream), cookie())
		expect(response.body).toBe(stream)
	})

	it.each([
		[null, 'private'],
		['no-store', 'private, no-store'],
		['private, no-store', 'private, no-store'],
		['public, max-age=60, s-maxage=600', 'private, max-age=60'],
	])('makes %s private', (before, after) => {
		const headers = new Headers(before ? { 'Cache-Control': before } : {})
		const response = withResponseHeaders(new Response('', { headers }), cookie())
		expect(response.headers.get('Cache-Control')).toBe(after)
	})
})

const rendered: Request[] = []
const drafting = createWorker({
	waku: {
		fetch: async (request: Request) => {
			rendered.push(request)
			return new Response('live')
		},
	},
	pages,
	bypass: (request) => request.headers.has('Cookie'),
})
const visit = (path: string, init: RequestInit = {}) =>
	drafting.handler.fetch(
		new Request(`https://h${path}`, { ...init, headers: { Cookie: 'draft=1', ...init.headers } }),
		{},
		{} as ExecutionContext,
	)

describe('under `bypass`', () => {
	const FILES: Record<string, string> = {
		'/assets/app.js': 'text/javascript',
		'/about': 'text/html; charset=utf-8',
		'/RSC/R/about.txt': 'text/plain',
	}
	beforeAll(() => {
		env.ASSETS = {
			fetch: async (request: Request) => {
				const type = FILES[new URL(request.url).pathname]
				if (request.headers.has('If-None-Match')) {
					return new Response(null, { status: 304 })
				}
				return type
					? new Response('file', { headers: { 'Content-Type': type } })
					: new Response(null, { status: 404 })
			},
		}
	})
	beforeEach(() => {
		rendered.length = 0
	})

	it('serves a file that is not a page', async () => {
		expect(await (await visit('/assets/app.js')).text()).toBe('file')
		expect(rendered).toHaveLength(0)
	})

	it.each(['/about', '/RSC/R/about.txt', '/a', '/assets/none.js'])(
		'renders %s live',
		async (path) => {
			const conditional = await visit(path, { headers: { 'If-None-Match': '"old"' } })
			expect(await conditional.text()).toBe('live')
			expect(rendered[0]!.headers.get('Cookie')).toBe('draft=1')
		},
	)
})

const session = createWorker({
	waku: {
		fetch: async (request: Request) => {
			rendered.push(request)
			return new Response('live', { headers: { 'Set-Cookie': 'session=new' } })
		},
	},
	pages,
	bypass: { cookies: ['session', 'preview'], accept: ['text/markdown', 'Application/JSON'] },
})

describe('a declarative `bypass`', () => {
	beforeAll(() => {
		env.ASSETS = { fetch: async () => new Response(null, { status: 404 }) }
	})
	beforeEach(() => {
		rendered.length = 0
	})

	const ask = async (path: string, headers: Record<string, string>) => {
		const request = new Request(`https://h${path}`, { headers })
		const response = await session.handler.fetch(request, {}, {} as ExecutionContext)
		return { request, response }
	}

	it.each<Record<string, string>>([
		{ cookie: 'session=abc' },
		{ cookie: 'a=1; session=abc; b=2' },
		{ cookie: 'a=1;session =abc' },
		{ cookie: 'preview=' },
		{ cookie: 'session=a=b' },
		{ accept: 'text/markdown' },
		{ accept: 'TEXT/Markdown' },
		{ accept: 'text/html, text/markdown;q=0.5' },
		{ accept: 'text/markdown ; charset=utf-8 ; Q=1.0, */*' },
		{ accept: 'application/json' },
	])('leaves %o to the app, unstored', async (headers) => {
		for (const path of ['/a', '/RSC/R/a.txt']) {
			rendered.length = 0
			const { request, response } = await ask(path, headers)
			expect(await response.text()).toBe('live')
			expect(rendered).toHaveLength(1)
			expect(rendered[0]).toBe(request)
		}
		expect(appRequests).toHaveLength(0)
	})

	it.each<Record<string, string>>([
		{},
		{ cookie: 'xsession=abc' },
		{ cookie: 'session2=abc' },
		{ cookie: 'Session=abc' },
		{ cookie: 'a=session' },
		{ cookie: 'a=b=session=1' },
		{ cookie: 'session' },
		{ accept: '*/*' },
		{ accept: 'text/*, application/*' },
		{ accept: 'text/html' },
		{ accept: 'text/markdown;q=0' },
		{ accept: 'text/markdown; q=0.000, text/html' },
		{ accept: 'text/markdown;q=nope' },
		{ accept: 'text/markdown-x, x-text/markdown' },
		{ accept: 'text/html;profile=text/markdown' },
	])('caches the page for %o', async (headers) => {
		for (const path of ['/a', '/RSC/R/a.txt']) {
			expect(await (await ask(path, headers)).response.text()).toBe('page')
		}
		expect(appRequests).toHaveLength(2)
		expect(rendered).toHaveLength(0)
	})

	it('passes on a cookie the app renews for a signed-in visitor', async () => {
		const { response } = await ask('/a', { cookie: 'session=abc' })
		expect(response.headers.getSetCookie()).toEqual(['session=new'])
		expect(appRequests).toHaveLength(0)
	})

	it('passes on the cookie of a render that was not cached', async () => {
		app = async () =>
			new Response('page', {
				headers: {
					'Cache-Control': 'private, no-store',
					'Set-Cookie': 'session=new',
					'X-Entrypoint-Ran': '1',
				},
			})
		const { response } = await ask('/a', {})
		expect(response.headers.getSetCookie()).toEqual(['session=new'])
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
	})

	it.each<[NonNullable<Parameters<typeof createWorker>[0]['bypass']>, string]>([
		[{ accept: ['text/html'] }, '`bypass.accept` can not have "text/html"'],
		[{ accept: [' Text/HTML; charset=utf-8'] }, 'can not have " Text/HTML; charset=utf-8"'],
		[{ accept: ['*/*'] }, '`bypass.accept` can not have "*/*"'],
		[{ accept: ['text/*'] }, '`bypass.accept` can not have "text/*"'],
		[{ accept: [''] }, '`bypass.accept` can not have ""'],
		[{ cookies: ['session', ''] }, '`bypass.cookies` can not have ""'],
	])('refuses %o', (bypass, message) => {
		expect(() => createWorker({ waku: { fetch: async () => new Response() }, bypass })).toThrow(
			message,
		)
	})
})

describe('a trailing slash', () => {
	const got: Request[] = []
	const slashed = createWorker({
		waku: {
			fetch: async (request: Request) => {
				got.push(request)
				return new Response(null, { status: 308, headers: { Location: '/a' } })
			},
		},
		pages,
	})
	const ask = async (path: string) => {
		const request = new Request(`https://h${path}`, { headers: { cookie: 'a=1' } })
		const response = await slashed.handler.fetch(request, {}, {} as ExecutionContext)
		return { request, response }
	}
	beforeAll(() => {
		env.ASSETS = {
			fetch: async (request: Request) => {
				const { pathname } = new URL(request.url)
				assetPaths.push(pathname)
				return pathname === '/static/'
					? new Response(null, { status: 307, headers: { Location: '/static' } })
					: new Response(null, { status: 404 })
			},
		}
	})
	beforeEach(() => {
		got.length = 0
	})

	it('leaves a page with a policy to the app as it came', async () => {
		const { request, response } = await ask('/a/?utm=1')
		expect([response.status, response.headers.get('Location')]).toEqual([308, '/a'])
		expect(got[0]).toBe(request)
		expect(appRequests).toHaveLength(0)
		expect(assetPaths).toEqual([])
	})

	it('still has the asset server redirect a file', async () => {
		const { response } = await ask('/static/')
		expect([response.status, response.headers.get('Location')]).toEqual([307, '/static'])
		expect(got).toEqual([])
	})
})

describe('under `waku dev`, without a cache', () => {
	beforeAll(() => {
		runtime.uncached = true
	})
	afterAll(() => {
		runtime.uncached = false
	})
	beforeEach(() => {
		rendered.length = 0
	})

	const plain = (path: string, init?: RequestInit) =>
		drafting.handler.fetch(new Request(`https://h${path}`, init), {}, {} as ExecutionContext)

	it('gives a cached page only what it gets when deployed', async () => {
		await plain('/a?utm=1', { headers: { 'User-Agent': 'x' } })
		expect(rendered[0]!.url).toBe('https://h/a')
		expect([...rendered[0]!.headers]).toEqual([['accept', 'text/html']])
	})

	it.each(['/a?x=1', '/b?utm=1'])('leaves %s as it is', async (path) => {
		await plain(path)
		expect(rendered[0]!.url).toBe(`https://h${path}`)
	})

	it('leaves a draft as it is', async () => {
		await visit('/a?utm=1')
		expect(rendered[0]!.url).toBe('https://h/a?utm=1')
		expect(rendered[0]!.headers.get('Cookie')).toBe('draft=1')
	})
})

describe('`purgeBudget`', () => {
	const create =
		(capacity: number, refillPerMinute = 4) =>
		() =>
			createWorker({
				waku: { fetch: async () => new Response() },
				purgeBudget: { capacity, refillPerMinute },
			})

	it('needs room for one flush', () => {
		expect(create(1)).toThrow('`purgeBudget.capacity` has to be a finite number, at least 2')
		expect(create(Number.NaN)).toThrow('at least 2')
		expect(create(Infinity)).toThrow('at least 2')
		expect(create(2)).not.toThrow()
	})

	it('needs a bucket that refills', () => {
		for (const refillPerMinute of [0, -1, Number.NaN, Infinity]) {
			expect(create(2, refillPerMinute)).toThrow(
				'`purgeBudget.refillPerMinute` has to be a finite number above 0',
			)
		}
		expect(create(2, 0.5)).not.toThrow()
	})
})

describe('during the build', () => {
	// A root catch-all matches the build's own request too
	files.push('./pages/[...rest].tsx')
	const seen: Request[] = []
	const catchAll = createWorker({
		waku: {
			fetch: async (request: Request) => {
				seen.push(request)
				return new Response()
			},
		},
		pages: { '/[...rest]': { maxAge: 10, swr: 20 } },
	})
	beforeAll(() => {
		runtime.uncached = true
		env.WAKU_INTERNAL_BUILD_TOKEN = 'secret'
	})
	afterAll(() => {
		runtime.uncached = false
		delete env.WAKU_INTERNAL_BUILD_TOKEN
	})

	it('hands Waku its request as it came', async () => {
		const request = new Request('http://h/__waku_internal_build_static_files', {
			headers: { 'x-waku-internal-build-token': 'secret' },
		})
		await catchAll.handler.fetch(request, {}, {} as ExecutionContext)
		expect(seen[0]).toBe(request)
	})
})

describe('a root catch-all with `match`', () => {
	const got: Request[] = []
	const fromMiddleware = async (request: Request) => {
		got.push(request)
		return new Response('live', { headers: { 'Cache-Control': 'private, no-store' } })
	}
	const matching = createWorker({
		waku: { fetch: fromMiddleware },
		pages: { '/[...rest]': { maxAge: 10, swr: 20, match: (path) => path === '/about' } },
	})
	const withCredentials = { headers: { cookie: 'a=1', authorization: 'Bearer x' } }
	const send = async (path: string, init: RequestInit = withCredentials) => {
		const request = new Request(`https://h${path}`, init)
		const response = await matching.handler.fetch(request, {}, {} as ExecutionContext)
		return { request, response }
	}
	beforeAll(() => {
		env.ASSETS = {
			fetch: async (request: Request) =>
				new URL(request.url).pathname === '/static'
					? new Response('asset')
					: new Response(null, { status: 404 }),
		}
	})
	beforeEach(() => {
		got.length = 0
	})

	it.each([
		'/.well-known/oauth-authorization-server?a=1',
		'/oauth/token?grant=x',
		'/api/unknown',
		'/api/unknown/?b=2',
		'/about/',
		'/RSC/R/api/unknown.txt?query=a%3D1',
		'/%61bout?utm=1',
		'/RSC/R/%61bout.txt',
	])('leaves %s to the app as it came', async (path) => {
		const { request, response } = await send(path)
		expect(got).toEqual([request])
		expect(got[0]).toBe(request)
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(appRequests).toHaveLength(0)
	})

	it('leaves a POST as it came', async () => {
		const { request } = await send('/oauth/token', { method: 'POST', body: 'x' })
		expect(got[0]).toBe(request)
	})

	it.each([
		['/about?utm=1', 'https://h/about'],
		['/RSC/R/about.txt', 'https://h/RSC/R/about.txt?query='],
	])('rebuilds and caches %s', async (path, url) => {
		const { response } = await send(path)
		expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBe('public, max-age=10')
		expect(appRequests.map((request) => request.url)).toEqual([url])
		expect(appRequests[0]!.headers.get('cookie')).toBeNull()
		expect(appRequests[0]!.headers.get('authorization')).toBeNull()
		expect(got).toEqual([])
	})

	it('serves a file at an uncovered path from the assets', async () => {
		const { response } = await send('/static')
		expect(await response.text()).toBe('asset')
		expect(got).toEqual([])
	})

	it('leaves an uncovered path as it came without a cache too', async () => {
		runtime.uncached = true
		try {
			const { request } = await send('/api/unknown?a=1')
			expect(got[0]).toBe(request)
		} finally {
			runtime.uncached = false
		}
	})
})

describe('a browser that asks again', () => {
	const stored = (body = 'page', headers: Record<string, string> = {}, status = 200) =>
		new Response(body, {
			status,
			headers: { ...cached, ETag: '"one"', 'X-Entrypoint-Ran': '1', ...headers },
		})
	const ask = (path: string, ifNoneMatch: string, init: RequestInit = {}) =>
		call(path, { ...init, headers: { 'If-None-Match': ifNoneMatch } })

	beforeEach(() => {
		app = async () => stored()
	})

	it.each(['/a', '/RSC/R/a.txt'])('gets a weak ETag for %s', async (path) => {
		const response = await call(path)
		expect([response.status, response.headers.get('ETag')]).toEqual([200, 'W/"one"'])
	})

	it.each(['W/"one"', '"one"', 'W/"old", W/"one"'])('gets a 304 for %s', async (value) => {
		const response = await ask('/a', value)
		expect([response.status, await response.text()]).toEqual([304, ''])
		expect(appRequests.at(-1)!.headers.has('If-None-Match')).toBe(false)
	})

	it('gets every header again, but those of a body', async () => {
		app = async () =>
			stored('page', {
				'Content-Type': 'text/html',
				'Content-Length': '4',
				Vary: 'accept',
				'X-Own': 'yes',
			})
		const response = await ask('/a', 'W/"one"')
		expect(Object.fromEntries(response.headers)).toEqual({
			'cache-control': cached['Cache-Control'],
			'cloudflare-cdn-cache-control': cached['Cloudflare-CDN-Cache-Control'],
			etag: 'W/"one"',
			vary: 'accept',
			'x-own': 'yes',
		})
	})

	it('has the cached body cancelled', async () => {
		const cancel = vi.fn()
		app = async () =>
			new Response(new ReadableStream({ cancel }), {
				headers: { ETag: '"one"', 'X-Entrypoint-Ran': '1' },
			})
		expect((await ask('/a', 'W/"one"')).status).toBe(304)
		expect(cancel).toHaveBeenCalled()
	})

	it('gets a changed page whole', async () => {
		app = async () => stored('new', { ETag: '"two"' })
		const response = await ask('/a', 'W/"one"')
		expect([response.status, await response.text()]).toEqual([200, 'new'])
		expect(response.headers.get('ETag')).toBe('W/"two"')
	})

	it('can ask with HEAD', async () => {
		const response = await ask('/a', 'W/"one"', { method: 'HEAD' })
		expect(response.status).toBe(304)
		expect(appRequests.at(-1)!.method).toBe('HEAD')
	})

	it('gets a 404 whole', async () => {
		app = async () => stored('missing', {}, 404)
		const response = await ask('/a', 'W/"one"')
		expect([response.status, await response.text()]).toEqual([404, 'missing'])
	})

	it('gets a page that is not cached whole', async () => {
		app = async () =>
			new Response('mine', {
				headers: { 'Cache-Control': 'private, no-store', 'X-Entrypoint-Ran': '1' },
			})
		const response = await ask('/a', 'W/"one"')
		expect([response.status, await response.text()]).toEqual([200, 'mine'])
		expect(response.headers.has('ETag')).toBe(false)
	})

	it.each<[string, () => Promise<Response>]>([
		['a refused refresh', async () => stored('', { 'X-Refresh-Refused': '1' }, 503)],
		['an App that did not run', async () => new Response(null, { status: 500 })],
		['a call that throws', () => Promise.reject(new Error('lost'))],
	])('gets a render after %s', async (_, broken) => {
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		app = broken
		const response = await ask('/a', 'W/"one"')
		expect([response.status, await response.text()]).toEqual([200, 'dynamic'])
	})

	it.each(['/other', '/a?x=1', '/RSC/R/other.txt'])('gets %s whole', async (path) => {
		const response = await ask(path, '*')
		expect([response.status, await response.text()]).toEqual([200, 'dynamic'])
		expect(appRequests).toHaveLength(0)
	})

	it('gets a render without a cache', async () => {
		runtime.uncached = true
		const response = await ask('/a', 'W/"one"')
		runtime.uncached = false
		expect([response.status, await response.text()]).toEqual([200, 'dynamic'])
	})

	it('gets a render under `bypass`', async () => {
		const response = await visit('/a', { headers: { 'If-None-Match': 'W/"one"' } })
		expect([response.status, await response.text()]).toEqual([200, 'live'])
	})

	it('gets the cookie of the hook on a 304, which is then private', async () => {
		hook = () => ({ responseHeaders: cookie() })
		const response = await ask('/a', 'W/"one"')
		expect(response.status).toBe(304)
		expect(response.headers.getSetCookie()).toEqual(['v=1'])
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate')
		expect(response.headers.has('Cloudflare-CDN-Cache-Control')).toBe(false)
	})

	it('has a type for a payload, so that it is compressed', async () => {
		app = async () => new Response(new Blob(['x']), { headers: { 'X-Entrypoint-Ran': '1' } })
		const type = async (path: string) => (await call(path)).headers.get('Content-Type')
		expect(await type('/RSC/R/a.txt')).toBe('text/x-component')
		expect(await type('/a')).toBeNull()
		app = async () => stored('x', { 'Content-Type': 'text/plain' })
		expect(await type('/RSC/R/a.txt')).toBe('text/plain')
	})
})
