import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	acceptedFormat,
	parseImageRequest,
	type ImageOptions,
	type ImageSource,
} from '../src/image-route.ts'
import { createWorker } from '../src/worker.ts'
import { env, exports } from './cloudflare-workers.ts'

// As deployed, where there is a cache. Vitest counts as dev
vi.mock('../src/env.ts', async (original) => ({
	...(await original<typeof import('../src/env.ts')>()),
	isUncachedRuntime: () => false,
}))

const example: ImageSource = {
	host: 'images.example.com',
	pathPrefix: '/files/',
	params: ['crop'],
	versionParam: 'v',
	publicUrl: true,
	load({ url, width, quality, format }) {
		url.searchParams.set('format', format)
		url.searchParams.set('w', String(width))
		if (quality) {
			url.searchParams.set('q', String(quality))
		}
		return url.href
	},
}
const images: ImageOptions = {
	sources: [example],
	maxBytes: 10,
	timeout: 50,
}
const source = 'https://images.example.com/files/a.jpg'
const search = (url: string, rest = '&w=640') => `?url=${encodeURIComponent(url)}${rest}`
const parse = (query: string) =>
	parseImageRequest(new URL(`https://h/_image${query}`), images)?.url.href

describe('parseImageRequest', () => {
	it('keeps only the params of the source, so others make no cache entry', () => {
		expect(parse(search(`${source}?x=1&v=2&crop=3&w=9#h`))).toBe(`${source}?crop=3&v=2`)
	})

	it.each([
		['a suffixed host', 'https://images.example.com.evil.com/files/a.jpg'],
		['a prefixed host', 'https://evilimages.example.com/files/a.jpg'],
		['a trailing dot', 'https://images.example.com./files/a.jpg'],
		['userinfo as the host', 'https://images.example.com@evil.com/files/a.jpg'],
		['userinfo', 'https://user:pw@images.example.com/files/a.jpg'],
		['a backslash', 'https://evil.com\\@images.example.com/files/a.jpg'],
		['a port', 'https://images.example.com:8443/files/a.jpg'],
		['http', 'http://images.example.com/files/a.jpg'],
		['data', 'data:image/png;base64,AAAA'],
		['a relative url', '/files/a.jpg'],
		['a protocol relative url', '//images.example.com/files/a.jpg'],
		['localhost', 'https://localhost/files/a.jpg'],
		['a private address', 'https://10.0.0.1/files/a.jpg'],
		['a metadata address', 'https://169.254.169.254/files/a.jpg'],
		['a private IPv6 address', 'https://[::1]/files/a.jpg'],
		['another path', 'https://images.example.com/other/a.jpg'],
		['dot segments', 'https://images.example.com/files/../other/a.jpg'],
		['encoded dot segments', 'https://images.example.com/files/%2e%2e/other/a.jpg'],
		['an encoded slash', 'https://images.example.com/files/..%2Fother/a.jpg'],
		['an encoded backslash', 'https://images.example.com/files/..%5cother/a.jpg'],
		['double encoding', 'https://images.example.com/files/%252e%252e/a.jpg'],
	])('refuses %s', (_, url) => {
		expect(parse(search(url))).toBeUndefined()
	})

	it.each([
		['no url', '?w=640'],
		['no width', search(source, '')],
		['another width', search(source, '&w=641')],
		['another spelling of a width', search(source, '&w=0640')],
		['another quality', search(source, '&w=640&q=80')],
		['an empty quality', search(source, '&w=640&q=')],
		['another param', search(source, '&w=640&f=1')],
		['a repeated param', search(source, '&w=640&w=640')],
		['a long url', search(`${source}?v=${'1'.repeat(2048)}`)],
	])('refuses %s', (_, query) => {
		expect(parse(query)).toBeUndefined()
	})
})

it.each([
	['image/avif,image/webp,*/*', 'avif'],
	['image/webp,*/*', 'webp'],
	['image/avif,*/*', 'other'],
	['image/avif;q=0,image/webp', 'webp'],
	['*/*', 'other'],
	[null, 'other'],
])('reads %s as %s', (accept, format) => {
	expect(acceptedFormat(accept)).toBe(format)
})

describe('the route', () => {
	const hook = vi.fn()
	const { handler, Images } = createWorker({
		waku: { fetch: async () => new Response('waku') },
		onRequest: hook,
		images,
	})
	const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
	const inner: { request: Request; props: unknown }[] = []
	const image = (type = 'image/jpeg', init: ResponseInit = {}, body = 'pixels') =>
		new Response(body, { ...init, headers: { 'Content-Type': type, ...init.headers } })
	const call = (query = search(source), init: RequestInit = {}) =>
		handler.fetch(
			new Request(`https://h/_image${query}`, {
				...init,
				headers: { Accept: 'image/webp', ...(init.headers as Record<string, string>) },
			}),
			{},
			{} as ExecutionContext,
		)

	beforeAll(() => {
		env.VERSION = { id: 'v' }
		exports.Images = ({ props }: { props: unknown }) => ({
			fetch: async (request: Request) => {
				inner.push({ request, props })
				const entrypoint = new Images({} as never, {} as never)
				Object.assign(entrypoint, { ctx: { props } })
				return entrypoint.fetch(request)
			},
		})
	})

	beforeEach(() => {
		vi.stubGlobal('fetch', fetched)
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		fetched.mockReset().mockImplementation(async () => image())
		inner.length = 0
		hook.mockClear()
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	it('serves an image with safe headers, past the hook', async () => {
		const response = await call()
		expect(response.status).toBe(200)
		expect(await response.text()).toBe('pixels')
		expect(Object.fromEntries(response.headers)).toMatchObject({
			'content-type': 'image/jpeg',
			'content-length': '6',
			'cache-control': 'public, max-age=3600, stale-while-revalidate=86400',
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'; frame-ancestors 'self'; sandbox",
			vary: 'Accept',
		})
		expect(response.headers.has('x-entrypoint-ran')).toBe(false)
		expect(hook).not.toHaveBeenCalled()
	})

	it.each([
		['image not served', () => new Response(null, { status: 500 })],
		['image refused', () => new Response(null, { status: 403 })],
		['not an image', () => image('text/html')],
	])('logs `%s` without the query', async (message, answer) => {
		fetched.mockImplementation(async () => answer())
		await call(search(`${source}?v=SECRET`))
		expect(console.warn).toHaveBeenCalledWith(expect.objectContaining({ message, url: source }))
		expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('SECRET')
	})

	it('keeps the query and userinfo out of the error of a failed fetch', async () => {
		fetched.mockRejectedValue(
			new TypeError('Fetch API cannot load: ftp://u:SECRET@cdn.example.com/a.jpg?key=SECRET'),
		)
		await call()
		expect(console.warn).toHaveBeenCalledWith({
			message: 'image not served',
			reason: 'TypeError: Fetch API cannot load: ftp://cdn.example.com/a.jpg?…',
			url: source,
		})
	})

	it('logs another request to the Images entrypoint without the query', async () => {
		const entrypoint = new Images({} as never, {} as never)
		Object.assign(entrypoint, { ctx: { props: { format: 'webp' } } })
		await entrypoint.fetch(new Request('https://h/other?token=SECRET'))
		expect(console.warn).toHaveBeenCalledWith({
			message: 'image entrypoint got another request',
			url: 'https://h/other',
		})
	})

	it('keeps a versioned URL for good', async () => {
		const response = await call(search(`${source}?v=1`))
		expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
	})

	it('passes nothing of the visitor on, to the cache or the source', async () => {
		await call(search(source), {
			headers: { Cookie: 'a=1', Authorization: 'Bearer x', 'X-Other': '1' },
		})
		expect([...inner[0]!.request.headers]).toEqual([])
		expect(inner[0]!.props).toEqual({ format: 'webp', revision: '2:' })
		const [url, init] = fetched.mock.calls[0]!
		expect(url).toBe(`${source}?format=webp&w=640`)
		expect([...new Headers(init.headers)]).toEqual([['accept', 'image/webp,*/*']])
		expect(init.redirect).toBe('manual')
	})

	it('sends no cookies of the source', async () => {
		fetched.mockImplementation(async () => image('image/png', { headers: { 'Set-Cookie': 'a=1' } }))
		expect((await call()).headers.has('set-cookie')).toBe(false)
	})

	it('answers 400 to bad input without asking the cache or the source', async () => {
		const response = await call(search('https://evil.com/a.jpg'))
		expect(response.status).toBe(400)
		expect(response.headers.get('cache-control')).toBe('private, no-store')
		expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
		expect(await response.text()).toBe('')
		expect(inner).toHaveLength(0)
		expect(fetched).not.toHaveBeenCalled()
	})

	it('only answers GET and HEAD', async () => {
		const posted = await call(search(source), { method: 'POST' })
		expect(posted.status).toBe(405)
		expect(posted.headers.get('allow')).toBe('GET, HEAD')
		const head = await call(search(source), { method: 'HEAD' })
		expect(head.status).toBe(200)
		expect(head.body).toBeNull()
	})

	it.each([301, 302, 307])('does not follow or pass on a %i', async (status) => {
		fetched.mockImplementation(
			async () => new Response(null, { status, headers: { Location: 'https://evil.com/' } }),
		)
		const response = await call()
		expect(response.status).toBe(502)
		expect(response.headers.has('location')).toBe(false)
		expect(fetched).toHaveBeenCalledOnce()
	})

	it.each(['text/html', 'image/svg+xml', 'application/octet-stream'])(
		'does not serve %s',
		async (type) => {
			fetched.mockImplementation(async () => image(type))
			const response = await call()
			expect(response.status).toBe(502)
			expect(response.headers.get('cache-control')).toBe('private, no-store')
			expect(await response.text()).toBe('')
		},
	)

	it('keeps a missing image briefly', async () => {
		fetched.mockImplementation(async () => new Response('no', { status: 404 }))
		const response = await call()
		expect(response.status).toBe(404)
		expect(response.headers.get('cache-control')).toBe('public, max-age=60')
		expect(await response.text()).toBe('')
	})

	// Cloudflare can share one subrequest of a URL, whatever its `Accept`
	it('asks the source a URL of its own per format', async () => {
		for (const accept of ['image/avif,image/webp,*/*', 'image/webp,*/*', '*/*']) {
			await call(search(source), { headers: { Accept: accept } })
		}
		expect(fetched.mock.calls.map(([url]) => url)).toEqual(
			['avif', 'webp', 'other'].map((format) => `${source}?format=${format}&w=640`),
		)
	})

	it.each([
		['image/avif,image/webp,*/*', 'image/avif,image/webp,*/*'],
		['image/webp', 'image/webp,*/*'],
		['text/html', '*/*'],
	])('asks for the format of a client that takes %s', async (accept, asked) => {
		await call(search(source), { headers: { Accept: accept } })
		expect(new Headers(fetched.mock.calls[0]![1].headers).get('accept')).toBe(asked)
	})

	const own = (extra: Partial<ImageSource>, query = search(source)) =>
		createWorker({
			waku: { fetch: async () => new Response() },
			images: { sources: [{ ...example, ...extra }] },
		}).handler.fetch(new Request(`https://h/_image${query}`), {}, {} as ExecutionContext)

	it('lets a source send its own Accept and other init', async () => {
		const running = exports.Images
		exports.Images = () => ({ fetch: async () => new Response(null, { status: 500 }) })
		await own({
			load: ({ url }) => ({
				url: url.href,
				init: { headers: { accept: 'image/png', 'X-Key': 'k' }, method: 'POST' },
			}),
		})
		exports.Images = running
		const init = fetched.mock.calls[0]![1]
		expect(Object.fromEntries(new Headers(init.headers))).toEqual({
			accept: 'image/png',
			'x-key': 'k',
		})
		expect(init.method).toBe('POST')
		expect(init.redirect).toBe('manual')
	})

	it('takes only the version param of a source to mean a URL never changes', async () => {
		const running = exports.Images
		exports.Images = () => ({ fetch: async () => new Response(null, { status: 500 }) })
		const response = await own({ versionParam: 'rev' }, search(`${source}?v=1`))
		exports.Images = running
		expect(response.headers.get('cache-control')).not.toContain('immutable')
		expect(fetched.mock.calls[0]![0]).toBe(`${source}?format=other&w=640`)
	})

	it('passes a revalidation to the cache, and its 304 back', async () => {
		const running = exports.Images
		let asked: string | null = null
		exports.Images = () => ({
			fetch: async (request: Request) => {
				asked = request.headers.get('If-None-Match')
				return new Response(null, { status: 304, headers: { ETag: '"a"' } })
			},
		})
		const response = await call(search(source), { headers: { 'If-None-Match': '"a"' } })
		exports.Images = running
		expect(asked).toBe('"a"')
		expect(response.status).toBe(304)
		expect(fetched).not.toHaveBeenCalled()
	})

	it('does not make an image again that the entrypoint failed to get', async () => {
		fetched.mockImplementation(async () => image('text/html'))
		expect((await call()).status).toBe(502)
		expect(fetched).toHaveBeenCalledTimes(1)
	})

	it.each<[string, () => Promise<Response>]>([
		['a failing source', async () => new Response(null, { status: 503 })],
		['a rate limit', async () => new Response(null, { status: 429 })],
		['a network error', () => Promise.reject(new TypeError('down'))],
		['too many bytes', async () => image('image/jpeg', {}, 'x'.repeat(11))],
		[
			'a too long Content-Length',
			async () => image('image/jpeg', { headers: { 'Content-Length': '11' } }),
		],
		['AVIF for a client without it', async () => image('image/avif')],
	])('sends the browser to the source on %s, without caching', async (_, answer) => {
		fetched.mockImplementation(answer)
		const response = await call()
		expect(response.status).toBe(302)
		expect(response.headers.get('location')).toBe(`${source}?format=webp&w=640`)
		expect(response.headers.get('cache-control')).toBe('private, no-store')
	})

	it('sends the browser to the checked URL when `load` throws', async () => {
		const load = vi.spyOn(example, 'load').mockImplementation(() => {
			throw new Error('bug in load')
		})
		const response = await call()
		load.mockRestore()
		expect(response.status).toBe(302)
		expect(response.headers.get('location')).toBe(source)
		expect(response.headers.get('cache-control')).toBe('private, no-store')
		expect(fetched).not.toHaveBeenCalled()
		expect(console.warn).toHaveBeenCalledWith(
			expect.objectContaining({ reason: 'Error: bug in load' }),
		)
	})

	it('gives up on a slow source', async () => {
		fetched.mockImplementation(
			(_, { signal }) =>
				new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))),
		)
		expect((await call()).status).toBe(302)
	})

	it('keys the cache on the revision of the app', async () => {
		await createWorker({
			waku: { fetch: async () => new Response() },
			images: { ...images, revision: 'crop-2' },
		}).handler.fetch(new Request(`https://h/_image${search(source)}`), {}, {} as ExecutionContext)
		expect(inner[0]!.props).toEqual({ format: 'other', revision: '2:crop-2' })
	})

	it.each([
		['another host', `https://images.example.com/_image${search(source)}`],
		['another path', `https://images/other${search(source)}`],
	])('refuses a request with %s in the entrypoint', async (_, url) => {
		const entrypoint = new Images({} as never, {} as never)
		Object.assign(entrypoint, { ctx: { props: { format: 'webp' } } })
		expect((await entrypoint.fetch(new Request(url))).status).toBe(400)
		expect(fetched).not.toHaveBeenCalled()
	})

	describe('with a limit', () => {
		const limit = vi.fn<(request: Request) => Promise<boolean>>()
		const limited = createWorker({
			waku: { fetch: async () => new Response() },
			images: { ...images, limit },
		})
		const ask = () =>
			limited.handler.fetch(
				new Request(`https://h/_image${search(source)}`, {
					headers: { 'CF-Connecting-IP': '1.2.3.4', Cookie: 'a=1' },
				}),
				{},
				{} as ExecutionContext,
			)
		let running: unknown

		beforeAll(() => {
			running = exports.Images
		})
		beforeEach(() => {
			limit.mockReset()
			exports.Images = ({ props }: { props: unknown }) => ({
				fetch: async (request: Request) => {
					inner.push({ request, props })
					const entrypoint = new limited.Images({} as never, {} as never)
					Object.assign(entrypoint, { ctx: { props } })
					return entrypoint.fetch(request)
				},
			})
		})
		afterEach(() => {
			exports.Images = running
		})

		it('is asked on a miss, with the client and nothing else of the visitor', async () => {
			limit.mockResolvedValue(true)
			expect((await ask()).status).toBe(200)
			expect([...limit.mock.calls[0]![0].headers]).toEqual([['cf-connecting-ip', '1.2.3.4']])
		})

		it('answers 429, uncached, without asking the source', async () => {
			limit.mockResolvedValue(false)
			const response = await ask()
			expect(response.status).toBe(429)
			expect(response.headers.get('cache-control')).toBe('private, no-store')
			expect(fetched).not.toHaveBeenCalled()
		})

		it('is not asked when the cache answers', async () => {
			exports.Images = () => ({ fetch: async () => image() })
			expect((await ask()).status).toBe(200)
			expect(limit).not.toHaveBeenCalled()
		})

		it('holds when the entrypoint does not run', async () => {
			exports.Images = () => ({ fetch: async () => new Response(null, { status: 500 }) })
			limit.mockResolvedValue(false)
			expect((await ask()).status).toBe(429)
		})

		it('lets the image through when it fails', async () => {
			limit.mockRejectedValue(new Error('down'))
			expect((await ask()).status).toBe(200)
		})
	})

	it.each<[string, boolean | undefined, string]>([
		['the source URL, which holds no key', undefined, source],
		['the resized URL when it is public', true, `${source}?key=k`],
	])('falls back to %s', async (_, publicUrl, location) => {
		const signed: ImageOptions = {
			sources: [
				{
					host: 'images.example.com',
					publicUrl,
					load: ({ url }) => `${url.href}?key=k`,
				},
			],
		}
		const { handler } = createWorker({
			waku: { fetch: async () => new Response() },
			images: signed,
		})
		exports.Images = () => ({ fetch: async () => new Response(null, { status: 500 }) })
		fetched.mockImplementation(async () => new Response(null, { status: 503 }))
		const response = await handler.fetch(
			new Request(`https://h/_image${search(source)}`),
			{},
			{} as ExecutionContext,
		)
		expect(response.headers.get('location')).toBe(location)
	})

	it.each([500, 400])('serves without the cache when the entrypoint says %i', async (status) => {
		const running = exports.Images
		exports.Images = () => ({ fetch: async () => new Response(null, { status }) })
		const response = await call()
		exports.Images = running
		expect(await response.text()).toBe('pixels')
	})
})
