import { beforeEach, describe, expect, it, vi } from 'vitest'
import { purgeOwnCache } from '../src/purge.ts'
import {
	changes,
	enqueueAgain,
	enqueueTags,
	flushTags,
	markChanged,
	markPurged,
	pendingRows,
} from '../src/revalidation.ts'
import { setSettle, settleSeconds } from '../src/revalidator.ts'
import {
	backoff,
	DEFAULT_PURGE_BUDGET,
	FLUSH_DELAY_MS,
	JOIN_MIN_MS,
	nextAlarm,
	planFlush,
	refill,
	type Bucket,
	type Pending,
	type PurgeBudget,
} from '../src/schedule.ts'
import { cache } from './cloudflare-workers.ts'
import { memoryStore } from './memory-store.ts'

const row = (tag: string, due = 0): Pending => ({ tag, due })
const rows = (count: number) => Array.from({ length: count }, (_, i) => row(`t${i}`))

describe('schedule', () => {
	it('starts full and refills up to the capacity', () => {
		expect(refill(undefined, DEFAULT_PURGE_BUDGET, 0).tokens).toBe(20)
		expect(refill({ tokens: 0, at: 0 }, DEFAULT_PURGE_BUDGET, 30_000).tokens).toBe(2)
		expect(refill({ tokens: 19, at: 0 }, DEFAULT_PURGE_BUDGET, 600_000).tokens).toBe(20)
	})
	it('takes at most 100 due tags, and everything beyond 500', () => {
		expect(planFlush(rows(250), 2, 0, 0)?.batch).toHaveLength(100)
		expect(planFlush(rows(500), 2, 0, 0)?.everything).toBe(false)
		const all = planFlush(rows(501), 2, 0, 0)
		expect(all?.everything).toBe(true)
		expect(all?.batch).toHaveLength(501)
	})
	it('waits for a due tag, two tokens and the end of a back off', () => {
		expect(planFlush([row('a', 10)], 2, 0, 0)).toBeUndefined()
		expect(planFlush([row('a')], 1.9, 0, 0)).toBeUndefined()
		expect(planFlush([row('a')], 2, 10, 0)).toBeUndefined()
	})
	it('sets the alarm for whichever of those comes last', () => {
		const full = { tokens: 2, at: 0 }
		const empty = { tokens: 0, at: 0 }
		expect(nextAlarm([], full, DEFAULT_PURGE_BUDGET, 0, 0)).toBeUndefined()
		expect(nextAlarm([row('a', 500)], full, DEFAULT_PURGE_BUDGET, 0, 0)).toBe(500)
		expect(nextAlarm([row('a')], empty, DEFAULT_PURGE_BUDGET, 0, 0)).toBe(30_000)
		expect(nextAlarm([row('a')], full, DEFAULT_PURGE_BUDGET, 40_000, 0)).toBe(40_000)
	})
	it('backs off further each time, to five minutes', () => {
		expect([1, 2, 3, 20].map(backoff)).toEqual([5000, 10_000, 20_000, 300_000])
	})
})

const WINDOW = 30_000

function harness() {
	const { store } = memoryStore()
	const steps: string[] = []
	const clock = { now: 0 }
	const effects = {
		budget: DEFAULT_PURGE_BUDGET,
		windowMs: WINDOW,
		now: () => clock.now,
		sleep: async (ms: number) => {
			clock.now += ms
		},
		invalidate: vi.fn(async (target: string[] | 'everything') => {
			steps.push(`invalidate ${target}`)
		}),
		purge: vi.fn(async (target: string[] | 'everything') => {
			steps.push(`purge ${target}`)
		}),
	}
	const enqueue = (...tags: string[]) => enqueueTags(store, tags, clock.now, WINDOW)
	const changed = (...tags: string[]) => !!changes(store, tags, clock.now, WINDOW)
	const flushAt = (now: number) => {
		clock.now = now
		return flushTags(store, effects)
	}
	const pending = () => store.list<Pending>({ prefix: 'tag:' }).map(([, value]) => value)
	return { store, steps, effects, clock, enqueue, changed, flushAt, pending }
}

describe('flushTags', () => {
	beforeEach(() => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
	})

	it('flushes deduped tags a second after the first, data before pages, once', async () => {
		const { steps, enqueue, clock, flushAt, pending } = harness()
		enqueue('a', 'b')
		clock.now = 500
		enqueue('a', 'c')
		expect(pending().map(({ due }) => due)).toEqual([1000, 1000, 1000])

		await flushAt(1000)
		expect(steps).toEqual(['invalidate a,b,c', 'purge a,b,c'])
		expect(pending()).toEqual([])
	})

	it('keeps a tag enqueued again while it is being flushed', async () => {
		const { effects, enqueue, flushAt, pending } = harness()
		enqueue('a', 'b')
		effects.invalidate.mockImplementationOnce(async () => void enqueue('a'))
		await flushAt(1000)
		expect(pending().map(({ tag }) => tag)).toEqual(['a'])
	})

	it('keeps every tag when a call fails, and backs off', async () => {
		const { effects, steps, enqueue, flushAt, pending } = harness()
		enqueue('a')
		effects.purge.mockRejectedValueOnce(new Error('rate limited'))
		await flushAt(1000)
		expect(pending().map(({ tag }) => tag)).toEqual(['a'])
		expect(console.error).toHaveBeenLastCalledWith({
			message: 'revalidation failed',
			failures: 1,
			tags: 1,
			error: 'Error: rate limited',
			retryInMs: 5000,
		})

		await flushAt(3000)
		expect(steps).toEqual(['invalidate a'])
		await flushAt(10_000)
		expect(steps.slice(1)).toEqual(['invalidate a', 'purge a'])
	})

	it('accumulates when there are no tokens', async () => {
		const { effects, steps, enqueue, flushAt, pending } = harness()
		effects.budget = { capacity: 2, refillPerMinute: 4 }
		enqueue('a')
		await flushAt(1000)
		enqueue('b')
		await flushAt(2000)
		enqueue('c')
		expect(steps).toHaveLength(2)
		expect(pending().map(({ tag }) => tag)).toEqual(['b', 'c'])
	})

	it('gives a tag its full delay when others are overdue', () => {
		const { enqueue, clock, pending } = harness()
		enqueue('a')
		clock.now = 60_000
		enqueue('b')
		expect(pending().map(({ tag, due }) => [tag, due])).toEqual([
			['a', 1000],
			['b', 61_000],
		])
	})

	it('purges everything with two calls when too much is due', async () => {
		const { effects, steps, store, enqueue, flushAt } = harness()
		enqueue(...rows(501).map(({ tag }) => tag))
		await flushAt(1000)
		expect(steps).toEqual(['invalidate everything', 'purge everything'])
		expect(effects.invalidate).toHaveBeenCalledTimes(1)
		expect(store.get<number>('calls')).toBe(2)
	})
})

/** Changes to one tag and the alarms they lead to, in the order the Durable Object sees them. */
async function stream(times: number[], budget: PurgeBudget = DEFAULT_PURGE_BUDGET) {
	const { store, effects, clock, enqueue, flushAt, pending } = harness()
	effects.budget = budget
	const flushes: number[] = []
	const queue = [...times]
	const change = () => {
		clock.now = queue.shift()!
		enqueue('a')
	}
	effects.invalidate.mockImplementation(async () => void flushes.push(clock.now))
	effects.sleep = async (ms) => {
		const end = clock.now + ms
		while (queue.length && queue[0]! <= end) {
			change()
		}
		clock.now = end
	}
	for (let events = 0; events < 10_000; events++) {
		const at = nextAlarm(
			pendingRows(store),
			refill(store.get<Bucket>('bucket'), budget, clock.now),
			budget,
			store.get<number>('retryAt') ?? 0,
			clock.now,
		)
		// A change due at the same time as the alarm goes first: the worse order
		if (queue.length && (at === undefined || queue[0]! <= Math.max(at, clock.now))) {
			change()
		} else if (at !== undefined) {
			await flushAt(Math.max(at, clock.now))
		} else {
			return { flushes, pending: pending() }
		}
	}
	throw new Error('the alarm never ran out')
}

const every = (interval: number, duration = 60_000) =>
	Array.from({ length: Math.floor(duration / interval) + 1 }, (_, i) => i * interval)

/** How long each change waited for a flush that is late enough for it. */
const waits = (times: number[], flushes: number[]) =>
	times.map((time) => (flushes.find((at) => at >= time + JOIN_MIN_MS) ?? Infinity) - time)

describe('a tag that keeps changing', () => {
	const AMPLE = { capacity: 1000, refillPerMinute: 1000 }
	// A flush just under JOIN_MIN_MS after a change sleeps FLUSH_DELAY_MS, and a
	// change at its end makes the next one wait that long again
	const BOUND = JOIN_MIN_MS + 2 * FLUSH_DELAY_MS

	it.each([300, 700, 1000])(
		'is flushed a second after its first change, every %ims',
		async (interval) => {
			const { flushes } = await stream(every(interval))
			expect(flushes[0]).toBe(FLUSH_DELAY_MS)
		},
	)

	it.each([300, 700, 1000])('flushes every change in time, every %ims', async (interval) => {
		const times = every(interval)
		const { flushes, pending } = await stream(times, AMPLE)
		expect(Math.max(...waits(times, flushes))).toBeLessThanOrEqual(BOUND)
		expect(pending).toEqual([])
	})

	it.each([300, 700, 1000])('keeps to the budget, changing every %ims', async (interval) => {
		const times = every(interval)
		const { flushes, pending } = await stream(times)
		// Two calls at the default refill
		const refilled = 30_000
		const gaps = flushes.map((at, i) => at - (flushes[i - 1] ?? 0))
		expect(Math.max(...gaps)).toBeLessThanOrEqual(refilled + BOUND)
		expect(Math.max(...waits(times, flushes))).toBeLessThanOrEqual(refilled + BOUND)
		expect(pending).toEqual([])
	})

	it('goes out with the others that changed during a flush', async () => {
		const { effects, steps, enqueue, clock, flushAt, pending } = harness()
		enqueue('a', 'b')
		effects.sleep = async () => {
			clock.now = 1200
			enqueue('a')
			clock.now = 1900
			enqueue('b')
			clock.now = 2000
		}
		await flushAt(1000)
		expect(pending().map(({ due }) => due)).toEqual([2900, 2900])
		steps.length = 0
		effects.sleep = async () => {}
		await flushAt(2900)
		expect(steps).toEqual(['invalidate a,b', 'purge a,b'])
		expect(pending()).toEqual([])
	})

	it('goes along with the flush of another tag just before its own', async () => {
		const { effects, steps, enqueue, clock, flushAt, pending } = harness()
		enqueue('a', 'b')
		clock.now = 501
		enqueue('a')
		effects.sleep = async () => {
			clock.now = 1998
			enqueue('c')
			clock.now = 1999
			enqueue('b')
			clock.now = 2000
		}
		await flushAt(1000)
		steps.length = 0
		effects.sleep = async () => {}
		await flushAt(2998)
		expect(steps).toEqual(['invalidate c,a,b', 'purge c,a,b'])
		expect(pending()).toEqual([])
	})

	it('is flushed once for changes that waited for budget', async () => {
		const { effects, steps, enqueue, clock, flushAt, pending } = harness()
		effects.budget = { capacity: 2, refillPerMinute: 4 }
		enqueue('first')
		await flushAt(1000)
		clock.now = 2000
		enqueue('a')
		clock.now = 20_000
		enqueue('a')
		expect(pending()).toMatchObject([{ tag: 'a', due: 3000 }])
		steps.length = 0

		await flushAt(100_000)
		expect(steps).toEqual(['invalidate a', 'purge a'])
		expect(pending()).toEqual([])
	})

	it('purges the pages once for a change to a tag awaiting its second purge', async () => {
		const { store, steps, enqueue, clock, flushAt, pending } = harness()
		enqueue('a')
		await flushAt(1000)
		enqueueAgain(store, ['a'], clock.now, WINDOW)
		clock.now = 2500
		enqueue('a')
		expect(pending()).toEqual([{ tag: 'a', due: 3000, changedAt: 2500 }])
		steps.length = 0

		await flushAt(3000)
		expect(steps).toEqual(['invalidate a', 'purge a'])
		expect(pending()).toEqual([])
	})
})

describe('the settle window', () => {
	it('starts when a tag is enqueued, before its flush, whatever the case', () => {
		const { enqueue, changed, clock } = harness()
		expect(changed('product:Tee')).toBe(false)
		enqueue('product:Tee')
		expect(changed('other', 'PRODUCT:tee')).toBe(true)
		expect(changed('other')).toBe(false)
		clock.now = WINDOW - 1
		expect(changed('product:tee')).toBe(true)
		clock.now = WINDOW
		expect(changed('product:tee')).toBe(false)
	})

	it('starts again at a new change', () => {
		const { enqueue, changed, clock } = harness()
		enqueue('a')
		clock.now = 20_000
		enqueue('a')
		clock.now = 40_000
		expect(changed('a')).toBe(true)
	})

	it('forgets what left the window', () => {
		const { store } = harness()
		markChanged(store, ['a'], 0, WINDOW)
		markChanged(store, ['b'], WINDOW, WINDOW)
		expect([...store.list({ prefix: 'changed:' })].map(([key]) => key)).toEqual(['changed:b'])
	})

	it('counts for every tag once everything is flushed', async () => {
		const { enqueue, changed, flushAt, clock } = harness()
		enqueue(...rows(300).map(({ tag }) => tag))
		expect(changed('unrelated')).toBe(false)
		enqueue(...rows(201).map(({ tag }) => `more-${tag}`))
		expect(changed('unrelated')).toBe(true)

		clock.now = WINDOW
		expect(changed('unrelated')).toBe(false)
		// Held back past the window: it counts again from the purge
		await flushAt(WINDOW)
		expect(changed('unrelated')).toBe(true)
	})
})

describe('joining a flush', () => {
	const due = (second: number) => {
		const { enqueue, clock, pending } = harness()
		enqueue('a')
		clock.now = second
		enqueue('b')
		return pending().map((row) => row.due)
	}

	it('takes one with at least 500ms left', () => {
		expect(due(500)).toEqual([1000, 1000])
	})

	it('waits the full delay when it is about to start', () => {
		expect(due(501)).toEqual([1000, 1501])
	})
})

describe('the minimum settle window', () => {
	it.each([0, 1, 9])('is 10s when %ss is asked', (seconds) => {
		setSettle(seconds)
		expect(settleSeconds()).toBe(10)
		setSettle(30)
	})
})

describe('a flush delayed past the settle window', () => {
	// Change at 0, no budget until 100s, window 30s. A render that read old data
	// before the purge and finishes after it must still be short-lived
	it('counts the tags as changed again from the purge', async () => {
		const { effects, enqueue, changed, flushAt, clock } = harness()
		effects.budget = { capacity: 2, refillPerMinute: 4 }
		enqueue('first')
		await flushAt(1000)
		clock.now = 2000
		enqueue('product:tee')
		clock.now = 40_000
		expect(changed('product:tee')).toBe(false)

		let whileInvalidating: boolean | undefined
		effects.invalidate.mockImplementationOnce(async () => {
			whileInvalidating = changed('product:tee')
		})
		await flushAt(100_000)
		expect(effects.purge).toHaveBeenLastCalledWith(['product:tee'])
		expect(whileInvalidating).toBe(true)
		// The render in flight finishes now
		clock.now += 5000
		expect(changed('product:tee')).toBe(true)
	})
})

describe('purgeOwnCache', () => {
	it('throws when Cloudflare refuses', async () => {
		Object.assign(cache, { purge: async () => ({ success: false, errors: [{ code: 1 }] }) })
		await expect(purgeOwnCache('purge', ['a'])).rejects.toThrow('Cache purge refused: [{"code":1}]')
	})
	it('asks for everything by name', async () => {
		const invalidate = vi.fn(async () => ({ success: true }))
		Object.assign(cache, { invalidate })
		await purgeOwnCache('invalidate', 'everything')
		expect(invalidate).toHaveBeenCalledWith({ purgeEverything: true })
	})
})

describe('the second purge of a change', () => {
	const settled = async () => {
		const run = harness()
		run.enqueue('product:tee')
		await run.flushAt(1000)
		return run
	}
	const again = ({ store, clock }: Awaited<ReturnType<typeof settled>>, ...tags: string[]) =>
		enqueueAgain(store, tags, clock.now, WINDOW)

	it('happens once per change, and only for tags that changed', async () => {
		const run = await settled()
		again(run, 'product:tee', 'products')
		expect(run.pending()).toMatchObject([{ tag: 'product:tee', due: 2000 + 1000, again: true }])
		await run.flushAt(10_000)
		again(run, 'product:tee')
		expect(run.pending()).toEqual([])

		run.clock.now = 11_000
		run.enqueue('product:tee')
		await run.flushAt(13_000)
		again(run, 'product:tee')
		expect(run.pending()).toHaveLength(1)
	})

	// The pages of a settling tag live a second: only other locations' data is left
	it('invalidates data and leaves the pages', async () => {
		const run = await settled()
		again(run, 'product:tee')
		run.steps.length = 0
		await run.flushAt(10_000)
		expect(run.steps).toEqual(['invalidate product:tee'])
		expect(run.pending()).toEqual([])
	})

	it('still purges the pages of a change that goes out with it', async () => {
		const run = await settled()
		again(run, 'product:tee')
		run.enqueue('product:mug')
		run.steps.length = 0
		await run.flushAt(10_000)
		expect(run.steps).toEqual(['invalidate product:tee,product:mug', 'purge product:mug'])
	})

	it('does not make the window longer', async () => {
		const run = await settled()
		const before = changes(run.store, ['product:tee'], run.clock.now, WINDOW)
		again(run, 'product:tee')
		await run.flushAt(20_000)
		expect(changes(run.store, ['product:tee'], run.clock.now, WINDOW)).toEqual(before)
	})

	it('leaves a change that is still waiting as it is', () => {
		const run = harness()
		run.enqueue('product:tee')
		enqueueAgain(run.store, ['product:tee'], 0, WINDOW)
		expect(run.pending()[0]).not.toHaveProperty('again')
	})
})

describe('the end of a hold', () => {
	beforeEach(() => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
	})

	it('counts from the change, not from a flush that was late', async () => {
		const run = harness()
		run.effects.purge.mockRejectedValueOnce(new Error('rate limited'))
		run.enqueue('a')
		await run.flushAt(1000)
		await run.flushAt(20_000)
		expect(changes(run.store, ['a'], 20_000, WINDOW)).toMatchObject({ changedAt: 0 })
		// Still settling for the sake of a render, with no change to hold for
		await run.flushAt(20_000)
		expect(changes(run.store, ['a'], WINDOW, WINDOW)).toEqual({ resetAt: 0 })
	})
})

describe('a removal', () => {
	it('is told apart from a change, within the window', () => {
		const { store } = memoryStore()
		markChanged(store, ['a'], 1000, WINDOW)
		expect(changes(store, ['a'], 2000, WINDOW)).toEqual({ changedAt: 1000, resetAt: 0 })
		markPurged(store, ['a'], 3000, WINDOW)
		expect(changes(store, ['a'], 4000, WINDOW)).toEqual({ changedAt: 3000, resetAt: 3000 })
		expect(changes(store, ['a'], 3000 + WINDOW, WINDOW)).toBeUndefined()
	})
})
