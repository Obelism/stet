import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collector, createCollector, loadContext } from '../src/context.ts'
import { Data } from '../src/data-entrypoint.ts'
import { accept, peek, type Proposal } from '../src/hold.ts'
import type { Store } from '../src/revalidation.ts'
import { memoryStore } from './memory-store.ts'
import { setSettle } from '../src/revalidator.ts'
import { defineData } from '../src/define-data.ts'
import { deserialize, serialize, serializeArgs } from '../src/serialize.ts'
import { env, exports } from './cloudflare-workers.ts'

// Vitest sets DEV, which would skip the cache
const runtime = vi.hoisted(() => ({ uncached: true }))
vi.mock('../src/env.ts', async (load) => ({
	...(await load<typeof import('../src/env.ts')>()),
	isUncachedRuntime: () => runtime.uncached,
}))

const priorities: (string | undefined)[] = []
const read = defineData({
	name: 'skew',
	maxAge: 1,
	tags: (_, { id }: { id: string }) => [`skew:${id}`],
	load: async ({ id }) => {
		priorities.push(loadContext.getStore()?.priority)
		return { id }
	},
})

const answer = (fetch: () => Promise<Response>) => {
	exports.Data = () => ({ fetch })
}

async function render<T>(run: () => Promise<T>) {
	const current = createCollector()
	const result = await collector.run(current, () => run().catch((error: unknown) => error as T))
	return { result, ...current }
}

describe('reading data through the cache', () => {
	beforeEach(() => {
		runtime.uncached = false
		env.VERSION = { id: 'v' }
		priorities.length = 0
		vi.spyOn(console, 'warn').mockImplementation(() => {})
	})
	afterEach(() => {
		runtime.uncached = true
	})

	it('loads itself, degraded, when Data does not have the definition yet', async () => {
		answer(
			async () => new Response('', { status: 500, headers: { 'X-Data-State': 'unregistered' } }),
		)
		const page = await render(() => read({ id: 'a' }))
		expect(page.result).toEqual({ id: 'a' })
		expect(page.degraded).toBe(true)
		expect([...page.tags]).toEqual(['skew:a'])
		expect(priorities).toEqual(['miss'])
	})

	it.each<[string, () => Promise<Response>]>([
		['the loopback call throws', () => Promise.reject(new Error('lost'))],
		['Data did not run', async () => new Response(null, { status: 500 })],
	])('loads itself, degraded, when %s', async (_, fetch) => {
		answer(fetch)
		const page = await render(() => read({ id: 'c' }))
		expect(page.result).toEqual({ id: 'c' })
		expect(page.degraded).toBe(true)
		expect([...page.tags]).toEqual(['skew:c'])
		// Still through the limiter, as a visitor's miss
		expect(priorities).toEqual(['miss'])
	})

	it('does not load again when Data ran and failed', async () => {
		answer(
			async () =>
				new Response('Source unavailable', { status: 503, headers: { 'X-Entrypoint-Ran': '1' } }),
		)
		const page = await render(() => read({ id: 'd' }))
		expect(page.result).toMatchObject({ name: 'DataUnavailableError' })
		expect(priorities).toEqual([])
	})

	it.each<[string, () => Promise<Response>]>([
		[
			'the body breaks off',
			async () => new Response(new ReadableStream({ start: (c) => c.error(new Error('broken')) })),
		],
		['the body is not data', async () => new Response('<html>')],
	])('marks the page degraded when %s', async (_, fetch) => {
		answer(fetch)
		const page = await render(() => read({ id: 'b' }))
		expect(page.result).toMatchObject({ name: 'DataUnavailableError' })
		expect(page.degraded).toBe(true)
	})
})

describe('the direct path of waku dev', () => {
	it('gives load the arguments production would', async () => {
		let seen: unknown
		const echo = defineData({
			name: 'echo',
			maxAge: 1,
			tags: () => [],
			load: async (args: object) => (seen = args),
		})
		const args = { at: new Date(0), skip: undefined }
		await echo(args)
		expect(seen).not.toBe(args)
		expect(serialize(seen)).toBe(serializeArgs(args))
	})
	it('refuses arguments production would refuse', async () => {
		let loaded = false
		const echo = defineData({
			name: 'refuse',
			maxAge: 1,
			tags: () => [],
			load: async (_args: object) => (loaded = true),
		})
		await expect(echo({ go: () => 1 })).rejects.toThrow(/function/i)
		expect(loaded).toBe(false)
	})
})

describe('Data entrypoint', () => {
	const kv = new Map<string, string>()
	let product: unknown
	defineData({ name: 'maybe', maxAge: 1, tags: () => [], load: async () => product })

	const get = async (name: string) => {
		const data = new Data(undefined as never, undefined as never)
		Object.assign(data, { ctx: { props: { name, version: 1, args: serializeArgs('x', 'test') } } })
		const response = await data.fetch(new Request('https://data.internal/' + name))
		await new Promise((resolve) => setTimeout(resolve))
		return response
	}

	beforeEach(() => {
		kv.clear()
		env.DATA_FALLBACK = {
			get: async (key: string) => kv.get(key) ?? null,
			put: async (key: string, value: string) => void kv.set(key, value),
			delete: async (key: string) => void kv.delete(key),
		}
	})

	it('says a definition is not registered', async () => {
		const response = await get('nope')
		expect(response.headers.get('X-Entrypoint-Ran')).toBe('1')
		expect(response.headers.get('X-Data-State')).toBe('unregistered')
		expect(response.headers.get('Cache-Control')).toBe('no-store')
	})
	it.each([null, undefined])('keeps no fallback copy of %s', async (value) => {
		product = value
		expect((await get('maybe')).status).toBe(200)
		expect(kv.size).toBe(0)
	})
	it('says where a result it rejects can not be stored', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		product = { price: { format: () => 'secret' } }
		const response = await get('maybe')
		const said = 'Data "maybe": its result holds a function at .price.format.'
		expect(response.status).toBe(500)
		expect(await response.text()).toContain(said)
		expect(logged).toHaveBeenCalledWith({
			message: 'data result rejected',
			data: 'maybe',
			error: expect.stringContaining(said),
		})
		logged.mockRestore()
	})

	it('asks for the copy while the source loads, not after it', async () => {
		const order: string[] = []
		const { promise, resolve } = Promise.withResolvers<void>()
		defineData({
			name: 'slow',
			maxAge: 1,
			tags: () => [],
			load: async () => {
				await promise
				order.push('loaded')
				return 1
			},
		})
		env.DATA_FALLBACK = {
			get: async () => {
				order.push('copy asked')
				resolve()
				return null
			},
			put: async () => {},
		}
		expect((await get('slow')).status).toBe(200)
		expect(order).toEqual(['copy asked', 'loaded'])
	})

	it.each([
		['fails', () => Promise.reject(new Error('down')), 'fallback'],
		['answers null once', async () => null, 'settling'],
	])('has the copy another load stored before this one %s', async (how, answer, state) => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		const name = `raced, ${how}`
		let loads = 0
		const first = Promise.withResolvers<void>()
		defineData({
			name,
			maxAge: 1,
			tags: () => ['raced'],
			load: async () => {
				if (++loads > 1) {
					return { id: 'x' }
				}
				await first.promise
				return answer()
			},
		})
		const slow = get(name)
		await get(name)
		expect(kv.size).toBe(1)
		first.resolve()
		const response = await slow
		expect(response.status).toBe(200)
		expect(response.headers.get('X-Data-State')).toBe(state)
		expect(await response.text()).toContain('x')
		vi.restoreAllMocks()
	})

	it('drops the copy of something that is gone', async () => {
		product = { id: 'x' }
		await get('maybe')
		expect(kv.size).toBe(1)
		product = null
		await get('maybe')
		expect(kv.size).toBe(0)
	})
})

describe('Data entrypoint while settling', () => {
	let items = ['tee']
	let down = false
	defineData({
		name: 'list',
		maxAge: 300,
		tags: (result: string[] | null) => ['list', ...(result ?? []).map((item) => `item:${item}`)],
		load: async () => {
			if (down) {
				throw new Error('down')
			}
			return items.length ? items : null
		},
	})
	const stored = new Map<string, string>()
	const asked: string[][] = []
	const changed = new Set<string>()
	const repurged: string[][] = []

	beforeEach(() => {
		stored.clear()
		asked.length = 0
		changed.clear()
		repurged.length = 0
		items = ['tee']
		down = false
		env.DATA_FALLBACK = {
			get: async (key: string) => stored.get(key) ?? null,
			put: async (key: string, value: string) => void stored.set(key, value),
			delete: async (key: string) => void stored.delete(key),
		}
		const held = new Map<string, Store>()
		env.REVALIDATOR = {
			getByName: (name: string) => {
				const store = held.get(name) ?? held.set(name, memoryStore().store).get(name)!
				return {
					changes: async (tags: string[]) => {
						asked.push(tags)
						return tags.some((tag) => changed.has(tag))
							? { changedAt: Date.now(), resetAt: 0 }
							: undefined
					},
					repurge: async (tags: string[]) => void repurged.push(tags),
					accept: async (proposal: Proposal) => accept(store, proposal, Date.now()),
					held: async (resetAt: number) => peek(store, resetAt, Date.now()),
				}
			},
		}
	})

	const load = async (headers: Record<string, string> = {}) => {
		const data = new Data(undefined as never, undefined as never)
		Object.assign(data, {
			ctx: { props: { name: 'list', version: 1, args: serializeArgs({}, 'test') } },
		})
		const response = await data.fetch(new Request('https://data.internal/list', { headers }))
		// `waitUntil` is a no-op here
		await new Promise((resolve) => setTimeout(resolve))
		return response
	}
	const state = (response: Response) => [
		response.headers.get('X-Data-State'),
		response.headers.get('Cache-Control')?.split(', ')[1],
	]

	// A 304 only updates `Cache-Control`: the stored state would stay
	it('lives briefly while a tag is settling, and says a change of state with a 200', async () => {
		const again = (response: Response) => load({ 'If-None-Match': response.headers.get('ETag')! })
		changed.add('list')
		const first = await load()
		expect(state(first)).toEqual(['settling', 'max-age=15'])
		expect((await again(first)).status).toBe(304)
		// As entries were stored before: replaced once, so their state is too
		const bare = first.headers.get('ETag')!.replace('settling-', '')
		expect((await load({ 'If-None-Match': bare })).status).toBe(200)

		changed.clear()
		const after = await again(first)
		expect(after.status).toBe(200)
		expect(state(after)).toEqual(['fresh', 'max-age=300'])
		expect((await again(after)).status).toBe(304)

		changed.add('list')
		const next = await again(after)
		expect(next.status).toBe(200)
		expect(state(next)).toEqual(['settling', 'max-age=15'])
	})

	it.each([[['mug']], [[]]])('counts the tags of the previous answer, now %j', async (now) => {
		await load()
		changed.add('item:tee')
		items = now
		expect(state(await load())).toEqual(['settling', 'max-age=15'])
	})

	it('keeps the earlier tags of a repeated null, without a body', async () => {
		await load()
		changed.add('item:tee')
		items = []
		for (let i = 0; i < 3; i++) {
			expect(state(await load())).toEqual(['settling', 'max-age=15'])
		}
		const [copy] = [...stored.values()].map((value) => JSON.parse(value))
		expect(copy.related.sort()).toEqual(['item:tee', 'list'])
		expect(copy).not.toHaveProperty('body')
		// It is not an answer to fall back on
		down = true
		expect((await load()).status).toBe(503)

		down = false
		changed.clear()
		await load()
		expect(stored.size).toBe(0)
	})

	it('writes nothing for what never existed, settling or not', async () => {
		changed.add('list')
		items = []
		await load()
		await load()
		expect(stored.size).toBe(0)
	})
})

describe('Data entrypoint holding what it served', () => {
	type Item = { id: string; price: number; updatedAt: number }
	let source: Item[] | null
	let down = false
	let loads = 0
	/** What the next loads answer, before `source` counts again. */
	const script: (() => Item[] | null | Promise<Item[] | null>)[] = []
	defineData({
		name: 'priced',
		maxAge: 300,
		tags: () => ['priced'],
		versions: (items: Item[] | null) =>
			Object.fromEntries((items ?? []).map(({ id, updatedAt }) => [id, updatedAt])),
		load: async () => {
			loads++
			const scripted = script.shift()
			if (scripted) {
				return scripted()
			}
			if (down) {
				throw new Error('down')
			}
			return source
		},
	})
	const kv = new Map<string, string>()
	const hold = vi.fn()
	const repurge = vi.fn()

	beforeEach(() => {
		kv.clear()
		down = false
		loads = 0
		script.length = 0
		resetAt = 0
		unreachable = false
		let store = memoryStore().store
		hold.mockReset().mockImplementation(async (p: Proposal) => accept(store, p, Date.now()))
		repurge.mockReset()
		env.DATA_FALLBACK = {
			get: async (key: string) => kv.get(key) ?? null,
			put: async (key: string, value: string) => void kv.set(key, value),
			delete: async (key: string) => void kv.delete(key),
		}
		const changedAt = Date.now()
		env.REVALIDATOR = {
			getByName: () => ({
				changes: async () => {
					if (unreachable) {
						throw new Error('lost')
					}
					return settled ? undefined : { changedAt, resetAt, ...flushes }
				},
				accept: hold,
				held: async (at: number) => peek(store, at, Date.now()),
				repurge,
			}),
		}
		settled = true
		flushes = {}
	})
	let flushes: { pending?: boolean; purgedBy?: number } = {}
	let settled = true
	let resetAt = 0
	let unreachable = false

	const item = (id: string, price: number): Item => ({ id, price, updatedAt: price })
	const load = async (headers: Record<string, string> = {}) => {
		const data = new Data(undefined as never, undefined as never)
		Object.assign(data, {
			ctx: { props: { name: 'priced', version: 1, args: serializeArgs({}, 'test') } },
		})
		const response = await data.fetch(new Request('https://data.internal/priced', { headers }))
		await new Promise((resolve) => setTimeout(resolve))
		return response
	}
	const prices = async (response: Response) =>
		response.status === 200
			? (deserialize(await response.text()) as Item[] | null)?.map(({ price }) => price)
			: response.status
	/** Serves `before` outside the window, then opens it. */
	const change = async (...before: Item[]) => {
		source = before
		await load()
		settled = false
	}

	it('only asks to hold while settling', async () => {
		await change(item('a', 1))
		expect(hold).not.toHaveBeenCalled()
		await load()
		// Once more, with what was there before
		expect(hold).toHaveBeenCalledTimes(2)
	})

	it('serves what it accepted when the old answer comes back, with its etag', async () => {
		await change(item('a', 1))
		source = [item('a', 2)]
		const next = await load()
		source = [item('a', 1)]
		const again = await load()
		expect(await prices(again)).toEqual([2])
		expect(again.headers.get('ETag')).toBe(next.headers.get('ETag'))
		expect(again.headers.get('X-Data-State')).toBe('settling')
		expect((await load({ 'If-None-Match': next.headers.get('ETag')! })).status).toBe(304)
		// The copy keeps what was accepted
		expect([...kv.values()].map((value) => deserialize(JSON.parse(value).body))).toEqual([
			[item('a', 2)],
		])
	})

	it('falls back on what it accepted, not on an older copy', async () => {
		await change(item('a', 1))
		const [[key, old]] = [...kv]
		source = [item('a', 2)]
		await load()
		kv.set(key!, old!)
		down = true
		expect(await prices(await load())).toEqual([2])
	})

	it('queues a second purge when an answer is replaced', async () => {
		await change(item('a', 1))
		await load()
		expect(repurge).not.toHaveBeenCalled()
		source = [item('a', 2)]
		await load()
		expect(repurge).toHaveBeenCalledExactlyOnceWith(['priced'])
	})

	it('serves the answer at hand when it can not be held, and says so', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		await change(item('a', 1))
		hold.mockRejectedValue(new Error('lost'))
		source = [item('a', 2)]
		expect(await prices(await load())).toEqual([2])
		expect(logged).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'answer not held, served as it is' }),
		)
		logged.mockRestore()
	})

	const stored = () => [...kv.values()].map((value) => deserialize(JSON.parse(value).body))

	it('does not take one null for something that was there', async () => {
		await change(item('a', 1))
		script.push(
			() => null,
			() => [item('a', 1)],
		)
		const response = await load()
		expect(await prices(response)).toEqual([1])
		expect(response.headers.get('Cache-Control')).toContain('max-age=15')
		expect(loads).toBe(3)
		expect(hold).not.toHaveBeenCalled()
		expect(stored()).toEqual([[item('a', 1)]])
		// Nothing was refused: the next read is as usual
		expect(await prices(await load())).toEqual([1])
	})

	it('takes a null that a second load says too, and nothing old after it', async () => {
		await change(item('a', 1))
		source = null
		expect((await load()).status).toBe(200)
		source = [item('a', 1)]
		const after = await load()
		expect(deserialize(await after.text())).toBeNull()
	})

	it('keeps what was there when the second load fails', async () => {
		await change(item('a', 1))
		script.push(
			() => null,
			() => Promise.reject(new Error('down')),
		)
		expect(await prices(await load())).toEqual([1])
	})

	it('asks once about what never existed', async () => {
		source = null
		await load()
		expect(loads).toBe(1)
	})

	it('does not bring back what a removal took, to doubt a null', async () => {
		await change(item('a', 1))
		resetAt = Date.now() + 1000
		source = null
		expect(deserialize(await (await load()).text())).toBeNull()
		expect(loads).toBe(2)
	})

	it('answers a refresh that fails while settling with what it holds', async () => {
		await change(item('a', 1))
		const old = (await load()).headers.get('ETag')!
		source = [item('a', 2)]
		await load()
		down = true
		const response = await load({ 'If-None-Match': old })
		expect(response.status).toBe(200)
		expect(await prices(response)).toEqual([2])
		expect(response.headers.get('Cache-Control')).toContain('max-age=15')
	})

	it.each([
		['outside the window', true],
		['with nothing held', false],
	])('fails a refresh %s', async (_, quiet) => {
		await change(item('a', 1))
		settled = quiet
		down = true
		expect((await load({ 'If-None-Match': '"x"' })).status).toBe(503)
	})

	it.each(['the hold', 'the revalidator'])(
		'leaves the copy when %s is out of reach',
		async (what) => {
			vi.spyOn(console, 'error').mockImplementation(() => {})
			await change(item('a', 1))
			if (what === 'the hold') {
				hold.mockRejectedValue(new Error('lost'))
			} else {
				unreachable = true
			}
			source = [item('a', 2)]
			expect(await prices(await load())).toEqual([2])
			expect(stored()).toEqual([[item('a', 1)]])
			vi.mocked(console.error).mockRestore()
		},
	)

	it('does not let an older load that finishes last win', async () => {
		await change(item('a', 1))
		let finishOld!: () => void
		script.push(
			() => new Promise((resolve) => (finishOld = () => resolve([item('a', 1)]))),
			() => [item('a', 2)],
		)
		const slow = load()
		await vi.waitFor(() => expect(loads).toBe(2))
		expect(await prices(await load())).toEqual([2])
		finishOld()
		expect(await prices(await slow)).toEqual([2])
	})

	it('sends what was there before only to a hold that has nothing', async () => {
		await change(item('a', 1))
		await load()
		await load()
		expect(hold.mock.calls.map(([proposal]) => !!proposal.before)).toEqual([false, true, false])
	})

	describe('of a consistent source', () => {
		beforeEach(() => {
			setSettle(false)
			flushes = { pending: true, purgedBy: 0 }
		})
		afterEach(() => {
			setSettle(30)
		})

		it('does not take one null, without a hold', async () => {
			await change(item('a', 1))
			script.push(
				() => null,
				() => [item('a', 1)],
			)
			expect(await prices(await load())).toEqual([1])
			expect(loads).toBe(3)
			expect(hold).not.toHaveBeenCalled()
		})

		it('takes a null that a second load says too', async () => {
			await change(item('a', 1))
			source = null
			expect(deserialize(await (await load()).text())).toBeNull()
			expect(loads).toBe(3)
			expect(hold).not.toHaveBeenCalled()
			expect(repurge).not.toHaveBeenCalled()
		})

		it('counts an answer of an older object as settling', async () => {
			await change(item('a', 1))
			vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5000 })
			expect((await load()).headers.get('X-Data-State')).toBe('fresh')
			flushes = {}
			expect((await load()).headers.get('X-Data-State')).toBe('settling')
			vi.useRealTimers()
		})
	})
})
