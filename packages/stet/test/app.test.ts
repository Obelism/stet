import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { collector } from '../src/context.ts'
import { files } from './virtual-pages.ts'
import { createWorker } from '../src/worker.ts'
import { entrypoints } from '../src/env.ts'
import { Revalidator, setSettle } from '../src/revalidator.ts'
import { env } from './cloudflare-workers.ts'
import { memoryStore } from './memory-store.ts'

// Vitest sets DEV, which would make a flush purge nothing
vi.mock(import('../src/env.ts'), async (original) => ({
	...(await original()),
	isUncachedRuntime: () => false,
}))

files.push('./pages/a.tsx')
const pages = { '/a': { maxAge: 10, swr: 20 } }

// Before createWorker, which wraps console.error
const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})

let render: () => Response
const waku = { fetch: async () => render() }
const { App } = createWorker({ waku, pages, debugDataReads: true })

const call = (headers: Record<string, string> = {}) => {
	const app = new App(undefined as never, undefined as never)
	Object.assign(app, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
	return app.fetch(new Request('https://h/a', { headers }))
}

const page =
	(body: string, status = 200) =>
	() =>
		new Response(body, { status })
const failing = () => {
	console.error('Error during rendering:', new Error('x'))
	return new Response('half a page')
}

beforeAll(() => {
	env.VERSION = { id: 'v' }
})

const asked = vi.fn<(tags: string[]) => Promise<object | undefined>>()
beforeEach(() => {
	asked.mockReset().mockResolvedValue(undefined)
	env.REVALIDATOR = { getByName: () => ({ changes: asked }) }
})

const tagged =
	(patch: { settling?: boolean; degraded?: boolean; unknown?: boolean } = {}) =>
	() => {
		const current = collector.getStore()!
		current.tags.add('product:tee')
		Object.assign(current, patch)
		return new Response('one')
	}
const OWN_POLICY = 'public, max-age=10, stale-while-revalidate=20, stale-if-error=86400'

describe('App', () => {
	it('refuses a definition from a module that is first run for a request', async () => {
		const { defineData } = await import('../src/define-data.ts')
		render = page('one')
		await call()
		expect(() =>
			defineData({ name: 'from-a-page', maxAge: 1, tags: () => [], load: async () => 1 }),
		).toThrow('after the Worker started')
	})

	it('tags a cached page with an ETag of its body', async () => {
		render = page('one')
		const first = await call()
		expect(first.headers.get('ETag')).toMatch(/^"[0-9a-f]{64}-[0-9a-f]{8}"$/)
		render = page('two')
		expect((await call()).headers.get('ETag')).not.toBe(first.headers.get('ETag'))
	})

	it('answers 304 to a refresh of an unchanged page, with the headers again', async () => {
		render = page('one')
		const first = await call()
		const etag = first.headers.get('ETag')!
		for (const value of [etag, `W/${etag}`]) {
			const again = await call({ 'If-None-Match': value })
			expect(again.status).toBe(304)
			expect(await again.text()).toBe('')
			expect(again.headers.get('Cloudflare-CDN-Cache-Control')).toBe(
				first.headers.get('Cloudflare-CDN-Cache-Control'),
			)
		}
	})

	it.each([
		['a render error', failing],
		['a 500', page('oops', 500)],
		[
			'a crash',
			() => {
				throw new Error('boom')
			},
		],
	])('fails a refresh that ends in %s, so the good page is kept', async (_, broken) => {
		render = broken
		const response = await call({ 'If-None-Match': '"old"' })
		expect(response.status).toBe(503)
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
	})

	it.each<[string, Record<string, string>]>([
		['a miss', {}],
		['a refresh', { 'If-None-Match': '*' }],
	])('keeps a cookie set on %s out of the cache', async (_, headers) => {
		render = () => new Response('one', { headers: { 'Set-Cookie': 'session=new' } })
		const response = await call(headers)
		expect([response.status, await response.text()]).toEqual([200, 'one'])
		expect(response.headers.getSetCookie()).toEqual(['session=new'])
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBeNull()
		expect(response.headers.get('ETag')).toBeNull()
	})

	it.each<[string, Record<string, string>]>([
		['a miss', {}],
		['a refresh', { 'If-None-Match': '*' }],
	])('does not cache what the app says is private, on %s', async (_, headers) => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {})
		render = () => new Response('one', { headers: { 'Cache-Control': 'Private, max-age=60' } })
		const response = await call(headers)
		expect([response.status, await response.text()]).toEqual([200, 'one'])
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBeNull()
		expect(response.headers.get('ETag')).toBeNull()
		expect(info).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'page not cached',
				path: '/a',
				reason: 'private or no-store set by the app',
			}),
		)
		info.mockRestore()
	})

	it('replaces another Cache-Control of the app', async () => {
		render = () => new Response('one', { headers: { 'Cache-Control': 'public, max-age=60' } })
		const response = await call()
		expect(response.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate')
		expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBe(OWN_POLICY)
	})

	it('still shows a broken first render, uncached', async () => {
		render = failing
		const response = await call()
		expect(response.status).toBe(200)
		expect(await response.text()).toBe('half a page')
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(response.headers.get('ETag')).toBeNull()
	})

	it('caches a page briefly when its tags changed during the render', async () => {
		render = tagged()
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toBe(OWN_POLICY)
		expect(asked).toHaveBeenLastCalledWith(['product:tee'])
		asked.mockResolvedValue({ changedAt: 1, resetAt: 0 })
		const settling = await call()
		expect(settling.headers.get('Cloudflare-CDN-Cache-Control')).toBe(
			'public, max-age=1, stale-if-error=86400',
		)
		// And back, whole: a 304 would keep the short lifetime
		const etag = settling.headers.get('ETag')!
		asked.mockResolvedValue(undefined)
		const settled = await call({ 'If-None-Match': etag })
		expect(settled.status).toBe(200)
		expect(settled.headers.get('Cloudflare-CDN-Cache-Control')).toBe(OWN_POLICY)
	})

	it.each([
		['settling data', { settling: true }, 'max-age=1,'],
		// Its data may not be cached: every render would call the source
		['degraded data', { degraded: true }, 'max-age=10,'],
		['both', { settling: true, degraded: true }, 'max-age=10,'],
	])('keeps a page from %s as long as that allows', async (_, patch, expected) => {
		render = tagged(patch)
		const decided = (await call()).headers.get('Cloudflare-CDN-Cache-Control')
		expect(decided).toContain(expected)
		expect(decided).not.toContain('stale-while-revalidate')
	})

	// A 304 only updates `Cache-Control`: the stored lifetime and tags would stay
	it.each<[string, { settling?: boolean; degraded?: boolean; tag?: string }]>([
		['settling', { settling: true }],
		['degraded', { degraded: true }],
		['tagged otherwise', { tag: 'product:mug' }],
	])('sends the same body whole again once it is %s', async (_, { tag, ...patch }) => {
		render = tagged()
		const etag = (await call()).headers.get('ETag')!
		expect((await call({ 'If-None-Match': etag })).status).toBe(304)

		render = () => {
			if (tag) {
				collector.getStore()!.tags.add(tag)
			}
			return tagged(patch)()
		}
		const next = await call({ 'If-None-Match': etag })
		expect(next.status).toBe(200)
		// And back again
		render = tagged()
		expect((await call({ 'If-None-Match': next.headers.get('ETag')! })).status).toBe(200)
	})

	it('says what a page was built from, only when it may be old', async () => {
		const read = (patch: { settling?: boolean; unknown?: boolean }) => () => {
			const current = collector.getStore()!
			current.tags.add('product:tee')
			current.reads.push('product fresh "abc HIT')
			Object.assign(current, patch)
			return new Response('one')
		}
		render = read({})
		expect((await call()).headers.get('X-Data-Reads')).toBeNull()
		render = read({ settling: true })
		expect((await call()).headers.get('X-Data-Reads')).toBe('product fresh "abc HIT')

		const { App: Plain } = createWorker({ waku, pages })
		const plain = new Plain(undefined as never, undefined as never)
		Object.assign(plain, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
		const response = await plain.fetch(new Request('https://h/a'))
		expect(response.headers.get('X-Data-Reads')).toBeNull()
	})

	it.each<[string, { settling?: boolean; degraded?: boolean; removed?: boolean }]>([
		['fresh data', {}],
		['a fallback', { degraded: true }],
		['data that says so', { settling: true, removed: true }],
	])('keeps no page for a failing source just after a removal, from %s', async (_, patch) => {
		render = tagged(patch)
		asked.mockResolvedValue({ changedAt: 1, resetAt: 1 })
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toContain('stale-if-error=0')
	})

	it('does not ask again when the data was settling, nor without tags', async () => {
		render = tagged({ settling: true })
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).not.toContain(
			'stale-while-revalidate',
		)
		render = page('untagged')
		await call()
		expect(asked).not.toHaveBeenCalled()
	})

	it('is cached for 5 seconds when data was read without the revalidator', async () => {
		render = tagged({ unknown: true })
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toBe(
			'public, max-age=5, stale-if-error=86400',
		)
		asked.mockResolvedValue({ changedAt: Date.now(), resetAt: 0 })
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toContain('max-age=1,')
	})

	it('caches briefly when the revalidator can not be reached', async () => {
		render = tagged()
		asked.mockRejectedValue(new Error('lost'))
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toBe(
			'public, max-age=5, stale-if-error=86400',
		)
		expect(logged).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'revalidator unavailable, treated as settling' }),
		)
	})
})

describe('the log', () => {
	const request = (url: string, headers: Record<string, string> = {}) => {
		const app = new App(undefined as never, undefined as never)
		Object.assign(app, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
		return app.fetch(new Request(url, { headers }))
	}
	// Not restored: the render error watch sits on top of `logged`
	const spies = () => ({
		info: vi.spyOn(console, 'info').mockImplementation(() => {}),
		warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
		error: logged,
	})
	beforeEach(() => {
		Object.values(spies()).forEach((spy) => spy.mockClear())
	})

	it.each<['info' | 'warn', string, () => Response]>([
		['warn', 'Set-Cookie', () => new Response('x', { headers: { 'Set-Cookie': 'a=secret' } })],
		['warn', 'render error', failing],
		['warn', 'status 500', page('secret', 500)],
		[
			'warn',
			'too many or invalid tags',
			() => {
				collector.getStore()!.tags.add('not a tag')
				return new Response('x')
			},
		],
		['info', 'status 307', page('x', 307)],
	])('says at %s level that %s keeps a page out', async (level, reason, broken) => {
		const log = spies()
		render = broken
		await request('https://h/a?token=secret')
		expect(log[level]).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'page not cached', path: '/a', reason }),
		)
		expect(log[level === 'info' ? 'warn' : 'info']).not.toHaveBeenCalled()
		const lines = [...log.info.mock.calls, ...log.warn.mock.calls]
		expect(JSON.stringify(lines)).not.toContain('secret')
	})

	it('says that another version rendered, as expected', async () => {
		const log = spies()
		env.VERSION = { id: 'next' }
		render = page('x')
		await request('https://h/a')
		env.VERSION = { id: 'v' }
		expect(log.info).toHaveBeenCalledWith(
			expect.objectContaining({ reason: 'another deployment version' }),
		)
		expect(log.warn).not.toHaveBeenCalled()
	})

	it('names a payload by the path of its page', async () => {
		const log = spies()
		render = () => {
			collector.getStore()!.intent = 307
			return new Response('payload')
		}
		await request('https://h/RSC/R/a.txt?query=token%3Dsecret')
		expect(log.info).toHaveBeenCalledWith(
			expect.objectContaining({ path: '/a', payload: true, reason: 'status 307' }),
		)
		expect(JSON.stringify(log.info.mock.calls)).not.toContain('secret')
	})

	it('says nothing of a page that is cached', async () => {
		const log = spies()
		render = page('x')
		await request('https://h/a')
		expect([...log.info.mock.calls, ...log.warn.mock.calls, ...log.error.mock.calls]).toEqual([])
	})

	it.each<[string, () => Response, object]>([
		['a render error', failing, { reason: 'render error' }],
		['a 500', page('secret', 500), { reason: 'status 500' }],
		[
			'a crash',
			() => {
				throw new Error('boom')
			},
			{ reason: 'render threw', error: 'Error: boom' },
		],
	])('logs one line for a refresh that ends in %s', async (_, broken, fields) => {
		const log = spies()
		render = broken
		await request('https://h/a?token=secret', { 'If-None-Match': '"old"' })
		const ours = log.error.mock.calls.filter(([first]) => typeof first === 'object')
		expect(ours).toEqual([[{ message: 'page refresh failed', path: '/a', ...fields }]])
		expect(log.warn).not.toHaveBeenCalled()
	})

	it('names the page of a refused refresh', async () => {
		const log = spies()
		render = () => {
			collector.getStore()!.noStore = true
			return new Response('x')
		}
		await request('https://h/a', { 'If-None-Match': '"old"' })
		expect(log.info).toHaveBeenCalledWith({
			message: 'page refresh refused by noStore()',
			path: '/a',
		})
	})

	it.each<[string, () => Promise<Response>]>([
		['page entrypoint did not run', async () => new Response(null, { status: 500 })],
		['page entrypoint failed', () => Promise.reject(new Error('lost'))],
	])('names the page when %s', async (message, fetch) => {
		const log = spies()
		render = page('x')
		Object.assign(entrypoints, { App: () => ({ fetch }) })
		const worker = createWorker({ waku, pages }).handler
		await worker.fetch(new Request('https://h/a?token=secret'), {}, {} as ExecutionContext)
		expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ message, path: '/a' }))
		expect(JSON.stringify(log.warn.mock.calls)).not.toContain('secret')
	})
})

describe('a navigation payload', () => {
	const payload = async (intent?: number | 'unresolved' | 'none', status = 200) => {
		render = () => {
			collector.getStore()!.intent = intent
			return new Response('payload', { status })
		}
		const app = new App(undefined as never, undefined as never)
		Object.assign(app, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
		const response = await app.fetch(new Request('https://h/RSC/R/a.txt'))
		return response.headers.get('Cloudflare-CDN-Cache-Control')
	}

	it('is cached when the render had no intent', async () => {
		expect(await payload('none')).toBe(OWN_POLICY)
	})

	it('of a missing page is kept briefly, as a 404 is', async () => {
		expect(await payload(404)).toBe('public, max-age=10, stale-if-error=0')
	})

	it.each([307, 'unresolved'] as const)('is not cached with %s', async (intent) => {
		expect(await payload(intent)).toBeNull()
	})

	it('is not cached when the adapter saw nothing of it', async () => {
		expect(await payload(undefined)).toBeNull()
		expect(logged).not.toHaveBeenCalled()
	})

	it('keeps a status that is not 200 when the adapter saw nothing of it', async () => {
		expect(await payload(undefined, 404)).toBe('public, max-age=10, stale-if-error=0')
	})

	it('leaves the intent out of HTML', async () => {
		render = () => {
			collector.getStore()!.intent = 307
			return new Response('page')
		}
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toBe(OWN_POLICY)
	})
})

describe('pages of a consistent source', () => {
	const SHORT = 'public, max-age=1, stale-if-error=86400'
	let object: Revalidator
	let lost = false
	let app: ReturnType<typeof createWorker>['App']
	let slowly = 0

	beforeEach(() => {
		vi.useFakeTimers({ now: 100_000 })
		lost = false
		slowly = 0
		const { store } = memoryStore()
		const storage = {
			kv: store,
			transactionSync: <T>(run: () => T) => run(),
			getAlarm: async () => null,
			setAlarm: async () => {},
		}
		object = new Revalidator({ storage } as never, undefined as never)
		env.REVALIDATOR = {
			getByName: () => {
				if (lost) {
					throw new Error('lost')
				}
				return object
			},
		}
		const purgeable = {
			invalidate: async () => void (await new Promise((done) => setTimeout(done, slowly))),
			purge: async () => {},
		}
		Object.assign(entrypoints, { Data: () => purgeable, App: () => purgeable })
		app = createWorker({ waku, pages, settle: false }).App
		render = tagged()
	})
	afterEach(() => {
		vi.useRealTimers()
		setSettle(30)
	})

	const policy = async () => {
		const instance = new app(undefined as never, undefined as never)
		Object.assign(instance, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
		const response = await instance.fetch(new Request('https://h/a'))
		return response.headers.get('Cloudflare-CDN-Cache-Control')
	}
	const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
	/** A render that is under way until `finish` is called. */
	const underWay = async () => {
		let finish!: () => void
		render = () => {
			const answer = tagged()()
			return new Promise<Response>((resolve) => (finish = () => resolve(answer))) as never
		}
		const result = policy()
		await vi.waitFor(() => expect(finish).toBeDefined())
		render = tagged()
		return () => {
			finish()
			return result
		}
	}

	it('are kept briefly from a change until its purge is over', async () => {
		expect(await policy()).toBe(OWN_POLICY)
		await object.enqueue(['product:tee'])
		await wait(500)
		expect(await policy()).toBe(SHORT)
		await wait(500)
		const flushed = object.alarm()
		const during = await underWay()
		await wait(1000)
		await flushed
		await wait(3000)
		expect(await during()).toBe(SHORT)
		expect(await policy()).toBe(OWN_POLICY)
		// Waits for the flush gap
		await object.enqueue(['product:tee'])
		expect(await policy()).toBe(SHORT)
	})

	it('are kept briefly when rendering started before slow calls ended', async () => {
		slowly = 5000
		await object.enqueue(['product:tee'])
		await wait(1000)
		const flushed = object.alarm()
		await wait(3000)
		const during = await underWay()
		await wait(3000)
		await flushed
		expect(await during()).toBe(SHORT)
	})

	it('are kept briefly around a removal', async () => {
		object.mark(['product:tee'])
		await wait(5000)
		expect(await policy()).toBe('public, max-age=1, stale-if-error=0')
	})

	it('are kept briefly when the revalidator can not be reached', async () => {
		lost = true
		expect(await policy()).toBe('public, max-age=5, stale-if-error=86400')
	})

	it('are kept briefly on an answer of an older object', async () => {
		env.REVALIDATOR = { getByName: () => ({ changes: async () => ({ resetAt: 0 }) }) }
		expect(await policy()).toBe(SHORT)
	})
})
