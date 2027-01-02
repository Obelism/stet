import { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env, exports } from './cloudflare-workers.ts'
import { files } from './virtual-pages.ts'
import { asleep, memoryStore } from './memory-store.ts'
import { defineData } from '../src/define-data.ts'
import { updateTags } from '../src/update-tags.ts'
import { createWorker } from '../src/worker.ts'
import { serialize } from '../src/serialize.ts'
import { Revalidator, setSettle } from '../src/revalidator.ts'

const runtime = vi.hoisted(() => ({ uncached: false }))
// Vitest sets DEV, which would read everything directly
vi.mock(import('../src/env.ts'), async (original) => ({
	...(await original()),
	isUncachedRuntime: () => runtime.uncached,
}))
// As in a render, where `cache` keeps what was read
const memo = vi.hoisted(() => ({ current: undefined as Map<string, unknown> | undefined }))
vi.mock(import('react'), async (original) => ({
	...(await original()),
	cache: ((create: () => Map<string, unknown>) => () => (memo.current ??= create())) as never,
}))

const source = new Map<string, number>()
let sourceDown = false
let onLoad: (() => void) | undefined
const getPrice = defineData({
	name: 'price',
	maxAge: 300,
	tags: (_: number | null, { handle }: { handle: string }) => [`Product:${handle}`],
	load: async ({ handle }) => {
		onLoad?.()
		if (sourceDown) {
			throw new Error('down')
		}
		return source.get(handle) ?? null
	},
})

files.push('./pages/a.tsx', './pages/plain.tsx')
const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
const errored = vi.spyOn(console, 'error').mockImplementation(() => {})

/** What the data cache has, which a save does not change at once. */
const CACHED = new Map<string, number | null>([
	['tee', 10],
	['mug', 20],
	['new', null],
])

let respond: (request: Request) => Promise<Response>
const seen: Request[] = []
const waku = {
	fetch: async (request: Request) => {
		seen.push(request)
		return respond(request)
	},
}
const app = vi.fn(
	async () =>
		new Response('cached page', {
			headers: { ETag: '"a"', 'Cache-Control': 'public, max-age=0, must-revalidate' },
		}),
)
const hook = vi.fn<(request: Request) => Promise<Response | undefined>>()
const { handler } = createWorker({
	waku,
	pages: { '/a': { maxAge: 10, swr: 20 } },
	onRequest: hook,
})

let durable: ReturnType<typeof createDurable>
function createDurable() {
	const { store } = memoryStore()
	const setAlarm = vi.fn(async () => {})
	const ctx = {
		storage: {
			kv: store,
			transactionSync: <T>(run: () => T) => run(),
			getAlarm: async () => null,
			setAlarm,
		},
	}
	const object = new Revalidator(ctx as never, {} as never)
	const calls: string[] = []
	const stub = new Proxy(object, {
		get: (target, name: keyof Revalidator) =>
			typeof target[name] === 'function'
				? async (...args: never[]) => {
						calls.push(name)
						return (target[name] as (...args: never[]) => unknown).apply(target, args)
					}
				: undefined,
	})
	return { store: asleep(store, object), object, calls, stub }
}

beforeAll(() => {
	env.VERSION = { id: 'v' }
	exports.App = () => ({ fetch: app })
	exports.Data = ({ props }: { props: { args: string } }) => ({
		fetch: async () => {
			const handle = /"(tee|mug|new)"/.exec(props.args)![1]!
			return new Response(serialize(CACHED.get(handle)), {
				headers: { 'X-Data-State': 'fresh', 'X-Data-Tags': `product:${handle}` },
			})
		},
	})
})

beforeEach(() => {
	vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
	durable = createDurable()
	env.REVALIDATOR = { getByName: () => durable.stub }
	source.set('tee', 11).set('mug', 21).set('new', 30)
	sourceDown = false
	onLoad = undefined
	runtime.uncached = false
	memo.current = undefined
	seen.length = 0
	app.mockClear()
	hook.mockReset()
	warned.mockClear()
	errored.mockClear()
	setSettle(30)
	respond = async () => new Response('ok')
})
afterEach(() => {
	vi.useRealTimers()
})

const request = (path: string, init: { method?: string; cookie?: string; etag?: string } = {}) =>
	handler.fetch(
		new Request(`https://h${path}`, {
			method: init.method ?? 'GET',
			headers: {
				...(init.cookie && { Cookie: init.cookie }),
				...(init.etag && { 'If-None-Match': init.etag }),
			},
		}),
		{},
		{} as ExecutionContext,
	)

/** The `Cookie` a browser would send after this answer. */
const cookieOf = (response: Response) =>
	response.headers
		.getSetCookie()
		.map((cookie) => /^__Host-stet-fresh-\w+=[^;]+/.exec(cookie)?.[0])
		.find(Boolean) ?? ''

async function save(tags: string[], cookie?: string, method = 'POST') {
	const before = respond
	respond = async () => {
		await updateTags(tags)
		return new Response('saved', { headers: { 'Cache-Control': 'public, max-age=5' } })
	}
	const response = await request('/save', { method, cookie })
	respond = before
	return response
}

const read = async (cookie?: string, handle = 'tee') => {
	let price: number | null | undefined
	const before = respond
	respond = async () => {
		price = await getPrice({ handle })
		return new Response('read')
	}
	const response = await request('/plain', { cookie })
	respond = before
	return { price, response }
}

/** The purge that `updateTags` queued. */
async function flush() {
	for (const [key] of durable.store.list({ prefix: 'tag:' })) {
		durable.store.delete(key)
	}
}

const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)

const decode = (cookie: string) =>
	JSON.parse(atob(cookie.split('=')[1]!.split('.')[0]!.replaceAll('-', '+').replaceAll('_', '/')))

describe('updateTags', () => {
	it('queues the purge and sets a private cookie with the tags', async () => {
		const response = await save(['Product:tee', 'two words'])
		expect(response.headers.get('Set-Cookie')).toMatch(
			/^__Host-stet-fresh-[\da-f]{8}=[\w-]+\.[\w-]{43}; Max-Age=900; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
		)
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=5')
		expect(decode(cookieOf(response))).toEqual([Date.now(), ['product:tee', 'two%20words']])
		expect(durable.store.get('tag:Product:tee')).toBeTruthy()
		expect(durable.store.get('tag:two%20words')).toBeTruthy()
	})

	it('refuses the tags revalidateTags refuses', async () => {
		respond = async () => {
			await updateTags(['a'.repeat(2000)])
			return new Response('saved')
		}
		await expect(request('/save', { method: 'POST' })).rejects.toThrow('Invalid cache tag')
	})

	it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('can be called while a %s is handled', async (m) => {
		expect(cookieOf(await save(['a'], undefined, m))).not.toBe('')
	})

	it.each(['GET', 'HEAD'])('throws while a %s is handled', async (method) => {
		await expect(save(['a'], undefined, method)).rejects.toThrow('Use revalidateTags')
	})

	it('throws outside a request, and after the response', async () => {
		await expect(updateTags(['a'])).rejects.toThrow('Use revalidateTags')
		let late!: () => Promise<void>
		respond = async () => {
			late = AsyncLocalStorage.bind(() => updateTags(['a']))
			return new Response('saved')
		}
		await request('/save', { method: 'POST' })
		await expect(late()).rejects.toThrow('before its response is sent')
		expect(durable.store.get('tag:a')).toBeUndefined()
	})

	it('reads matching data from the source in the saving request, whatever the case', async () => {
		const prices: (number | null)[] = []
		respond = async () => {
			prices.push(await getPrice({ handle: 'tee' }))
			await updateTags(['PRODUCT:TEE'])
			prices.push(await getPrice({ handle: 'tee' }), await getPrice({ handle: 'mug' }))
			return new Response('saved')
		}
		await request('/save', { method: 'POST' })
		// The memo of before the save does not answer
		expect(prices).toEqual([10, 11, 20])
	})

	it('does so in later requests with the cookie, and only those', async () => {
		const cookie = cookieOf(await save(['product:tee']))
		expect((await read(cookie)).price).toBe(11)
		memo.current = undefined
		expect((await read(cookie, 'mug')).price).toBe(20)
		memo.current = undefined
		expect((await read()).price).toBe(10)
	})

	it('counts the tags of a cached null', async () => {
		const cookie = cookieOf(await save(['product:new']))
		expect((await read(cookie, 'new')).price).toBe(30)
	})

	it.each(['waku dev', 'a save'])('keeps the request from a load in %s', async (where) => {
		// As Waku holds what `getRequest` gives
		const waku = new AsyncLocalStorage<string>()
		const inLoad = vi.fn()
		onLoad = () => inLoad(waku.getStore())
		runtime.uncached = where === 'waku dev'
		respond = () =>
			waku.run('the visitor', async () => {
				await updateTags(['product:tee'])
				await getPrice({ handle: 'tee' })
				expect(waku.getStore()).toBe('the visitor')
				return new Response('saved')
			})
		await request('/save', { method: 'POST' })
		expect(inLoad.mock.calls).toEqual([[undefined]])
	})

	it('uses the cached answer when the source fails, and says so once', async () => {
		const cookie = cookieOf(await save(['product:tee', 'product:mug']))
		sourceDown = true
		respond = async () =>
			new Response(`${await getPrice({ handle: 'tee' })} ${await getPrice({ handle: 'mug' })}`)
		expect(await (await request('/plain', { cookie })).text()).toBe('10 20')
		expect(warned.mock.calls).toEqual([
			[expect.objectContaining({ message: 'fresh data not read, cached answer used' })],
		])
	})

	it('merges a cookie that is there: tags together, the latest time', async () => {
		const first = cookieOf(await save(['a']))
		later(5)
		const response = await save(['b', 'A'], first)
		const second = cookieOf(response)
		expect(response.headers.getSetCookie()[0]).toMatch(`${first.split('=')[0]}=; Max-Age=0;`)
		expect(decode(second)).toEqual([Date.now(), ['a', 'b']])
	})

	it('keeps both of two saves at once', async () => {
		const both = [await save(['product:tee']), await save(['product:mug'])].map(cookieOf).join('; ')
		durable.calls.length = 0
		expect((await read(both)).price).toBe(11)
		expect(durable.calls).toEqual(['purged'])
		memo.current = undefined
		expect((await read(both, 'mug')).price).toBe(21)
	})

	it('says nothing of a cookie it can not check', async () => {
		const cookie = `__Host-stet-fresh-a=${btoa('[1000000,[]]')}.${'a'.repeat(43)}`
		for (const binding of [undefined, { getByName: () => ({}) as never }]) {
			env.REVALIDATOR = binding
			expect((await read(cookie)).price).toBe(10)
		}
		expect(warned).not.toHaveBeenCalled()
		expect(errored).not.toHaveBeenCalled()
	})

	it('marks all data when the tags are too many for a cookie', async () => {
		const tags = Array.from({ length: 200 }, (_, i) => `product:number-${i}`)
		const cookie = cookieOf(await save(tags))
		expect(cookie.length).toBeLessThan(200)
		expect(decode(cookie)[1]).toBeNull()
		expect((await read(cookie)).price).toBe(11)
		// And stays so
		expect(decode(cookieOf(await save(['a'], cookie)))[1]).toBeNull()
	})

	it('ignores a forged, malformed or expired cookie, without calling the object', async () => {
		const cookie = cookieOf(await save(['product:tee']))
		const [payload, signature] = cookie.split('=')[1]!.split('.')
		const other = btoa(JSON.stringify([Date.now(), ['product:mug']])).replace(/=+$/, '')
		const cases = [
			`__Host-stet-fresh-a=${other}.${signature}`,
			`__Host-stet-fresh-a=${payload}.${'a'.repeat(43)}`,
			`__Host-stet-fresh-a=${payload}.%%%`,
			'__Host-stet-fresh-a=nonsense',
			`stet-fresh-a=${payload}.${signature}`,
			`x__Host-stet-fresh-a=${payload}.${signature}`,
		]
		durable.calls.length = 0
		for (const forged of cases) {
			memo.current = undefined
			const { price, response } = await read(forged)
			expect(price, forged).toBe(10)
			expect(response.headers.get('Set-Cookie')).toBeNull()
		}
		later(901)
		memo.current = undefined
		expect((await read(cookie)).price).toBe(10)
		expect(durable.calls.filter((name) => name !== 'signingKey')).toEqual([])
	})

	it('renders a cached page live from the rebuilt request, and stores nothing of it', async () => {
		const cookie = cookieOf(await save(['product:tee']))
		respond = async () =>
			new Response(`${await getPrice({ handle: 'tee' })}`, {
				status: 404,
				headers: {
					'Cache-Control': 'public',
					ETag: '"x"',
					'Cache-Tag': 'a',
					'Cloudflare-CDN-Cache-Control': 'max-age=1',
					Vary: 'Accept-Language',
				},
			})
		for (const path of ['/a?utm=1', '/RSC/R/a.txt?query=']) {
			memo.current = undefined
			const response = await request(path, { cookie: `session=1; ${cookie}`, etag: '"a"' })
			expect(await response.text()).toBe('11')
			expect(response.status).toBe(404)
			expect(Object.fromEntries(response.headers)).toMatchObject({
				'cache-control': 'private, no-store',
				vary: 'Accept-Language',
			})
			for (const name of ['ETag', 'Cache-Tag', 'Cloudflare-CDN-Cache-Control', 'Set-Cookie']) {
				expect(response.headers.get(name), name).toBeNull()
			}
			const rendered = seen.at(-1)!
			expect(rendered.headers.get('Cookie')).toBeNull()
			expect(rendered.headers.get('If-None-Match')).toBeNull()
			expect(rendered.url).not.toContain('utm')
		}
		expect(app).not.toHaveBeenCalled()
		await request('/a')
		expect(app).toHaveBeenCalledTimes(1)
	})

	it('adds nothing for a request without the cookie', async () => {
		durable.calls.length = 0
		await request('/a')
		expect((await read()).price).toBe(10)
		expect(durable.calls).toEqual([])
	})

	it('gives the reads of a hook that answers itself the same', async () => {
		const cookie = cookieOf(await save(['product:tee']))
		hook.mockImplementation(async () => new Response(`${await getPrice({ handle: 'tee' })}`))
		expect(await (await request('/a', { cookie })).text()).toBe('11')
	})

	it('leaves a streamed response streaming', async () => {
		respond = async () => {
			await updateTags(['a'])
			const body = new ReadableStream({
				start: (controller) => controller.enqueue(new TextEncoder().encode('first')),
			})
			return new Response(body)
		}
		const response = await request('/save', { method: 'POST' })
		expect(cookieOf(response)).not.toBe('')
		const { value } = await response.body!.getReader().read()
		expect(new TextDecoder().decode(value)).toBe('first')
	})

	it('still queues the purge for an object that does not know the cookie yet', async () => {
		vi.resetModules()
		const fresh = await import('../src/update-tags.ts')
		const { env: own } = await import('../src/env.ts')
		const enqueue = vi.fn()
		own.REVALIDATOR = { getByName: () => ({ enqueue }) as never }
		const response = await fresh.withFreshness(
			new Request('https://h/save', { method: 'POST' }),
			async () => {
				await fresh.updateTags(['a'])
				return new Response('saved')
			},
		)
		expect(enqueue).toHaveBeenCalledWith(['a'])
		expect(response.headers.get('Set-Cookie')).toBeNull()
		expect(errored).toHaveBeenCalled()
	})

	it.each(['waku dev', 'the build'])('has no cookie in %s, and needs no object', async () => {
		runtime.uncached = true
		env.REVALIDATOR = undefined
		const response = await save(['a'])
		expect(await response.text()).toBe('saved')
		expect(response.headers.get('Set-Cookie')).toBeNull()
	})
})

describe('the end of the mark', () => {
	const ended = (response: Response) =>
		/^__Host-stet-fresh-\w+=; Max-Age=0;/.test(response.headers.get('Set-Cookie') ?? '')

	const saved = async () => cookieOf(await save(['product:tee']))

	it('waits for the purge, the settle window and what was cached in it, then reads the cache again', async () => {
		const cookie = await saved()
		later(60)
		// A flush that failed, or waits for its budget
		expect(ended((await read(cookie)).response)).toBe(false)
		await flush()
		vi.setSystemTime(Date.now() - 45_000)
		memo.current = undefined
		expect((await read(cookie)).price).toBe(11)
		// Settled, but an old answer may still be cached
		later(25)
		memo.current = undefined
		expect((await read(cookie)).price).toBe(11)
		later(10)
		memo.current = undefined
		const { price, response } = await read(cookie)
		expect(price).toBe(10)
		expect(ended(response)).toBe(true)
		expect(response.headers.get('Cache-Control')).toMatch(/^private/)
	})

	it('leaves the cookie of a newer save alone when a slow response clears an old one', async () => {
		const old = await saved()
		await flush()
		later(50)
		const { response } = await read(old)
		const newer = await saved()
		const cleared = response.headers.get('Set-Cookie')!.split('=')[0]
		expect(cleared).toBe(old.split('=')[0])
		expect(cleared).not.toBe(newer.split('=')[0])
	})

	it('uses the cached page in the same request', async () => {
		const cookie = await saved()
		await flush()
		later(50)
		const response = await request('/a', { cookie })
		expect(await response.text()).toBe('cached page')
		expect(ended(response)).toBe(true)
	})

	it('with `settle: false` ends when the purge is over', async () => {
		setSettle(false)
		const cookie = await saved()
		durable.store.put('over:product:tee', Date.now() + 5000)
		await flush()
		later(3)
		expect((await read(cookie)).price).toBe(11)
		later(4)
		memo.current = undefined
		expect(ended((await read(cookie)).response)).toBe(true)
	})

	it('waits for any tag when all are marked', async () => {
		const cookie = cookieOf(await save(Array.from({ length: 200 }, (_, i) => `product:no-${i}`)))
		await flush()
		durable.store.put('tag:other', { tag: 'other', due: 0 })
		later(50)
		expect(ended((await read(cookie)).response)).toBe(false)
		durable.store.delete('tag:other')
		memo.current = undefined
		expect(ended((await read(cookie)).response)).toBe(true)
	})

	it('stays live while the object can not be asked', async () => {
		const cookie = await saved()
		await flush()
		later(50)
		env.REVALIDATOR = { getByName: () => ({}) }
		const { price, response } = await read(cookie)
		expect(price).toBe(11)
		expect(ended(response)).toBe(false)
	})

	it('ends after 10 minutes, with a warning while the purge is still pending', async () => {
		const cookie = await saved()
		later(601)
		const { price, response } = await read(cookie)
		expect(price).toBe(10)
		expect(ended(response)).toBe(true)
		expect(warned).toHaveBeenCalledWith(
			expect.objectContaining({ message: expect.stringContaining('after 10 minutes') }),
		)
	})
})
