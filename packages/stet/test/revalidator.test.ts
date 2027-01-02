import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Data } from '../src/data-entrypoint.ts'
import { defineData } from '../src/define-data.ts'
import { entrypoints } from '../src/env.ts'
import type { Proposal } from '../src/hold.ts'
import { Revalidator, setSettle } from '../src/revalidator.ts'
import { serializeArgs } from '../src/serialize.ts'
import { DurableObject, env } from './cloudflare-workers.ts'
import { asleep, memoryStore } from './memory-store.ts'

vi.mock(import('../src/env.ts'), async (original) => ({
	...(await original()),
	isUncachedRuntime: () => false,
}))

const WINDOW = 30_000

function object() {
	const { store, entries } = memoryStore()
	let alarm: number | null = null
	const ctx = {
		storage: {
			kv: store,
			transactionSync: <T>(run: () => T) => run(),
			getAlarm: async () => alarm,
			setAlarm: async (at: number) => void (alarm = at),
			deleteAll: async () => entries.clear(),
		},
	}
	const Constructed = Revalidator as unknown as new (ctx: unknown) => Revalidator
	const it = new Constructed(ctx)
	return {
		it,
		store: asleep(store, it),
		entries,
		alarm: () => alarm,
		// As Cloudflare does before it runs one
		clearAlarm: () => void (alarm = null),
	}
}

const proposal = (id: string): Proposal => ({
	answer: { id, etag: `"${id}"`, body: id, tags: ['t'], versions: {} },
	until: Date.now() + WINDOW,
	resetAt: 0,
})

beforeEach(() => {
	vi.useFakeTimers({ now: 0 })
})
afterEach(() => {
	vi.useRealTimers()
})

it('is a Durable Object', () => {
	expect(object().it).toBeInstanceOf(DurableObject)
})

describe('an object holding an answer', () => {
	it('keeps it until the hold ends, and then nothing', async () => {
		const held = object()
		await held.it.accept(proposal('a'))
		expect(held.alarm()).toBe(WINDOW)
		expect(held.it.held(0)?.body).toBe('a')

		await held.it.alarm()
		expect(held.entries.size).toBeGreaterThan(0)
		vi.setSystemTime(WINDOW)
		await held.it.alarm()
		expect(held.entries.size).toBe(0)
	})

	it('sets no alarm when it asks for what was there before', async () => {
		const held = object()
		expect(await held.it.accept({ ...proposal('a'), withheld: true })).toMatchObject({
			missing: true,
		})
		expect(held.alarm()).toBeNull()
	})
})

describe('the budget of a second purge', () => {
	it.each([
		[6, 1],
		[5, 0],
	])('with %i tokens queues %i', async (tokens, queued) => {
		const revalidator = object()
		revalidator.store.put('changed:a', 0)
		revalidator.store.put('bucket', { tokens, at: 0 })
		await revalidator.it.repurge(['a'])
		expect(revalidator.it.stats().pending).toBe(queued)
	})
})

describe('a wait for the purge budget', () => {
	const waits = (delayMs: number, tags: number) => ({
		message: 'revalidation waits for the purge budget',
		tags,
		delayMs,
	})
	beforeEach(() => {
		vi.spyOn(console, 'warn').mockImplementation(() => {})
	})
	afterEach(() => {
		vi.restoreAllMocks()
	})

	it('is logged once, and a later one again', async () => {
		const revalidator = object()
		revalidator.store.put('bucket', { tokens: 0, at: 0 })
		await revalidator.it.enqueue(['a', 'b'])
		expect(console.warn).toHaveBeenCalledExactlyOnceWith(waits(48_000, 2))

		vi.setSystemTime(5000)
		await revalidator.it.enqueue(['c'])
		expect(console.warn).toHaveBeenCalledOnce()

		vi.setSystemTime(48_000)
		revalidator.store.put('bucket', { tokens: 0, at: 48_000 })
		await revalidator.it.enqueue(['d'])
		expect(console.warn).toHaveBeenCalledTimes(2)
		expect(console.warn).toHaveBeenLastCalledWith(waits(48_000, 4))
	})

	it('does not count the tags of a flush that is under way', async () => {
		const revalidator = object()
		const purgeable = {
			fetch: async () => new Response(),
			invalidate: async () => {
				await revalidator.it.enqueue(['late'])
			},
			purge: async () => {},
		}
		Object.assign(entrypoints, { Data: () => purgeable, App: () => purgeable })
		revalidator.store.put('bucket', { tokens: 2, at: 0 })
		await revalidator.it.enqueue(['a', 'b'])
		vi.setSystemTime(1000)
		const flushed = revalidator.it.alarm()
		await vi.advanceTimersByTimeAsync(1000)
		await flushed
		expect(console.warn).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ message: 'revalidation waits for the purge budget', tags: 1 }),
		)
	})

	it('is not logged with tokens to spare, however late the tags are', async () => {
		const revalidator = object()
		await revalidator.it.enqueue(['a'])
		vi.setSystemTime(10_000)
		await revalidator.it.enqueue(['b'])
		expect(console.warn).not.toHaveBeenCalled()
	})

	it('is not logged when the gap between flushes decides', async () => {
		const revalidator = object()
		revalidator.store.put('lastFlushAt', 0)
		await revalidator.it.enqueue(['a'])
		expect(revalidator.alarm()).toBe(10_000)
		expect(console.warn).not.toHaveBeenCalled()
	})

	it('is logged when the budget outlasts the gap', async () => {
		const revalidator = object()
		revalidator.store.put('lastFlushAt', 0)
		revalidator.store.put('bucket', { tokens: 0, at: 0 })
		await revalidator.it.enqueue(['a'])
		expect(console.warn).toHaveBeenCalledExactlyOnceWith(waits(48_000, 1))
	})

	it('is not logged when a back off decides', async () => {
		const revalidator = object()
		revalidator.store.put('retryAt', 50_000)
		revalidator.store.put('bucket', { tokens: 0, at: 0 })
		await revalidator.it.enqueue(['a'])
		expect(revalidator.alarm()).toBe(50_000)
		expect(console.warn).not.toHaveBeenCalled()
	})
})

describe('calls when the pages of a consistent source are visited', () => {
	let price = 0
	defineData({ name: 'visited', maxAge: 300, tags: () => ['visited'], load: async () => price })
	const visit = () => {
		const data = new Data(undefined as never, undefined as never)
		Object.assign(data, {
			ctx: { props: { name: 'visited', version: 1, args: serializeArgs({}, 'test') } },
		})
		return data.fetch(new Request('https://data.internal/visited'))
	}

	beforeEach(() => {
		const kv = new Map<string, string>()
		env.DATA_FALLBACK = {
			get: async (key: string) => kv.get(key) ?? null,
			put: async (key: string, value: string) => void kv.set(key, value),
			delete: async (key: string) => void kv.delete(key),
		}
		const purgeable = { invalidate: async () => {}, purge: async () => {} }
		Object.assign(entrypoints, { Data: () => purgeable, App: () => purgeable })
		setSettle(false)
	})
	afterEach(() => {
		setSettle(30)
	})

	it.each([
		[1, 2],
		[10, 8],
	])('%i publishes 3 s apart take %i calls', async (publishes, calls) => {
		const revalidator = object()
		const names = new Set<string>()
		env.REVALIDATOR = { getByName: (name: string) => (names.add(name), revalidator.it) }
		await visit()
		const flushes: Promise<void>[] = []
		for (let now = 0; now <= 60_000; now += 500) {
			if (now % 3000 === 0 && now < publishes * 3000) {
				price++
				await revalidator.it.enqueue(['visited'])
			}
			await visit()
			const alarm = revalidator.alarm()
			if (alarm !== null && alarm <= Date.now()) {
				revalidator.clearAlarm()
				flushes.push(revalidator.it.alarm())
			}
			await vi.advanceTimersByTimeAsync(500)
		}
		await Promise.all(flushes)
		expect(revalidator.it.stats()).toEqual({ calls, pending: 0 })
		expect([...names]).toEqual(['revalidator'])
	})
})
