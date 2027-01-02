import { beforeEach, describe, expect, it, vi } from 'vitest'
import { purgeOwnCache } from '../src/purge.ts'
import {
	changes,
	enqueueAgain,
	enqueueTags,
	flushTags,
	markChanged,
	markPurged,
	notBefore,
	purging,
} from '../src/revalidation.ts'
import { consistentSource, setSettle, settleSeconds } from '../src/revalidator.ts'
import {
	backoff,
	CALLS_PER_FLUSH,
	DEFAULT_PURGE_BUDGET,
	FLUSH_DELAY_MS,
	FLUSH_GAP_MS,
	JOIN_MIN_MS,
	firstDue,
	nextAlarm,
	planFlush,
	refill,
	type Bucket,
	type Pending,
	type PurgeBudget,
} from '../src/schedule.ts'
import { cache } from './cloudflare-workers.ts'
import { Rows } from '../src/rows.ts'
import { memoryStore } from './memory-store.ts'

const row = (tag: string, due = 0): Pending => ({ tag, due })
const rows = (count: number) => Array.from({ length: count }, (_, i) => row(`t${i}`))

describe('schedule', () => {
	it('starts full and refills up to the capacity', () => {
		expect(refill(undefined, DEFAULT_PURGE_BUDGET, 0).tokens).toBe(12)
		expect(refill({ tokens: 0, at: 0 }, DEFAULT_PURGE_BUDGET, 48_000).tokens).toBe(2)
		expect(refill({ tokens: 11, at: 0 }, DEFAULT_PURGE_BUDGET, 600_000).tokens).toBe(12)
	})
	it('takes at most 100 due tags, and everything beyond 500', () => {
		expect(planFlush(rows(250), 2, 0, 0)?.batch).toHaveLength(100)
		expect(planFlush(rows(100), 2, 0, 0)?.changesLeft).toBe(false)
		expect(planFlush(rows(101), 2, 0, 0)?.changesLeft).toBe(true)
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
		expect(nextAlarm(Infinity, full, DEFAULT_PURGE_BUDGET, 0, 0)).toBeUndefined()
		expect(nextAlarm(500, full, DEFAULT_PURGE_BUDGET, 0, 0)).toBe(500)
		expect(nextAlarm(0, empty, DEFAULT_PURGE_BUDGET, 0, 0)).toBe(48_000)
		expect(nextAlarm(0, full, DEFAULT_PURGE_BUDGET, 50_000, 0)).toBe(50_000)
	})
	it('backs off further each time, to five minutes', () => {
		expect([1, 2, 3, 20].map(backoff)).toEqual([5000, 10_000, 20_000, 300_000])
	})
})

const WINDOW = 30_000

function harness() {
	const { store: stored } = memoryStore()
	const store = new Rows(stored)
	const steps: string[] = []
	const clock = { now: 0 }
	const effects = {
		budget: DEFAULT_PURGE_BUDGET,
		windowMs: WINDOW,
		consistent: true,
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
	const pending = () => [...store.tag.values()]
	const alarm = () =>
		nextAlarm(
			firstDue(pending()),
			refill(store.get<Bucket>('bucket'), effects.budget, clock.now),
			effects.budget,
			notBefore(store),
			clock.now,
		)
	return { store, stored, steps, effects, clock, enqueue, changed, flushAt, pending, alarm }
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
		await flushAt(11_000)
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

/** Publishes and the alarms they lead to, in the order the Durable Object sees them. */
async function stream(
	times: number[],
	budget: PurgeBudget = DEFAULT_PURGE_BUDGET,
	{ tagOf = (() => 'a') as (i: number) => string, traffic = false } = {},
) {
	const { store, effects, clock, enqueue, flushAt, pending, alarm } = harness()
	effects.budget = budget
	const flushes: number[] = []
	/** When the pages of each tag were last purged. */
	const purged = new Map<string, number>()
	const queue = times.map((at, i) => ({ at, run: () => enqueue(tagOf(i)) }))
	const next = () => {
		const { at, run } = queue.shift()!
		clock.now = at
		run()
	}
	// A changed answer arrives just after the purge
	const answer = (tags: string[]) => ({
		at: clock.now + 500,
		run: () => {
			if (refill(store.get<Bucket>('bucket'), budget, clock.now).tokens >= budget.capacity / 2) {
				enqueueAgain(store, tags, clock.now, WINDOW)
			}
		},
	})
	effects.invalidate.mockImplementation(async () => void flushes.push(clock.now))
	effects.purge.mockImplementation(async (target) => {
		const tags = target as string[]
		tags.forEach((tag) => purged.set(tag, clock.now))
		if (traffic) {
			queue.push(answer(tags))
			queue.sort((a, b) => a.at - b.at)
		}
	})
	effects.sleep = async (ms) => {
		const end = clock.now + ms
		while (queue.length && queue[0]!.at <= end) {
			next()
		}
		clock.now = end
	}
	for (let events = 0; events < 10_000; events++) {
		const at = alarm()
		// A change due at the same time as the alarm goes first: the worse order
		if (queue.length && (at === undefined || queue[0]!.at <= Math.max(at, clock.now))) {
			next()
		} else if (at !== undefined) {
			await flushAt(Math.max(at, clock.now))
		} else {
			return { flushes, pending: pending(), purged, calls: store.get<number>('calls') ?? 0 }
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
	// Too late for one flush, a change waits for the next
	const BOUND = FLUSH_GAP_MS + JOIN_MIN_MS

	it.each([300, 700, 1000, 3000])(
		'is flushed a second after its first change, every %ims',
		async (interval) => {
			const { flushes } = await stream(every(interval))
			expect(flushes[0]).toBe(FLUSH_DELAY_MS)
		},
	)

	it.each([300, 700, 1000, 3000])('flushes every change in time, every %ims', async (interval) => {
		const times = every(interval)
		const { flushes, pending } = await stream(times, AMPLE)
		expect(Math.max(...waits(times, flushes))).toBeLessThanOrEqual(BOUND)
		expect(pending).toEqual([])
	})

	it.each([300, 700, 1000, 3000])('keeps to the budget, changing every %ims', async (interval) => {
		const times = every(interval, 600_000)
		const { flushes, pending, calls } = await stream(times)
		const { capacity, refillPerMinute } = DEFAULT_PURGE_BUDGET
		expect(calls).toBeLessThanOrEqual(capacity + (flushes.at(-1)! / 60_000) * refillPerMinute)
		const refilled = (CALLS_PER_FLUSH / refillPerMinute) * 60_000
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
		await flushAt(11_000)
		expect(steps).toEqual(['invalidate a,b', 'purge a,b'])
		expect(pending()).toEqual([])
	})

	it('goes along with the flush of another tag just before its own', async () => {
		const { steps, enqueue, clock, flushAt, pending } = harness()
		enqueue('a')
		await flushAt(1000)
		clock.now = 2000
		enqueue('c')
		clock.now = 10_400
		enqueue('b')
		steps.length = 0
		await flushAt(11_000)
		expect(steps).toEqual(['invalidate c,b', 'purge c,b'])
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

		await flushAt(11_000)
		expect(steps).toEqual(['invalidate a', 'purge a'])
		expect(pending()).toEqual([])
	})
})

describe('publishes in a burst', () => {
	// The wait ends when the pages of the change are purged
	const publish = async (count: number, interval: number, traffic: boolean) => {
		const times = Array.from({ length: count }, (_, i) => i * interval)
		const { calls, purged } = await stream(times, DEFAULT_PURGE_BUDGET, {
			tagOf: (i) => `t${i}`,
			traffic,
		})
		return { calls, wait: Math.max(...times.map((at, i) => purged.get(`t${i}`)! - at)) }
	}

	it.each([
		[1, 0, 2, 2000],
		[10, 1000, 4, 11_000],
		[10, 3000, 8, 11_000],
		// The budget merges two of these, the float of its refill adds the 1ms
		[10, 15_000, 18, 26_001],
	])(
		'%i publishes %ims apart take %i calls, waiting %ims',
		async (count, interval, calls, wait) => {
			expect(await publish(count, interval, false)).toEqual({ calls, wait })
		},
	)

	it.each([
		[1, 0, 3, 2000],
		[10, 1000, 5, 11_000],
		[10, 3000, 8, 11_000],
		[10, 15_000, 18, 41_001],
	])(
		'%i publishes %ims apart, visited, take %i calls, waiting %ims',
		async (count, interval, calls, wait) => {
			expect(await publish(count, interval, true)).toEqual({ calls, wait })
		},
	)
})

describe('the gap between flushes', () => {
	beforeEach(() => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
	})

	it('holds a second change until 10s after the last flush started', async () => {
		expect((await stream([0, 2000])).flushes).toEqual([1000, 11_000])
	})

	it('lets a change after a quiet period out in a second', async () => {
		expect((await stream([0, 30_000])).flushes).toEqual([1000, 31_000])
	})

	it('does not start at a failed flush', async () => {
		const { effects, steps, enqueue, flushAt, alarm } = harness()
		effects.purge.mockRejectedValueOnce(new Error('rate limited'))
		enqueue('a')
		await flushAt(1000)
		expect(alarm()).toBe(7000)
		steps.length = 0
		await flushAt(7000)
		expect(steps).toEqual(['invalidate a', 'purge a'])
	})

	const awaitingAgain = async () => {
		const run = harness()
		run.enqueue('a')
		await run.flushAt(1000)
		enqueueAgain(run.store, ['a'], run.clock.now, WINDOW)
		run.steps.length = 0
		return run
	}

	it('holds a second purge, which does not start one itself', async () => {
		const { steps, enqueue, clock, flushAt, alarm } = await awaitingAgain()
		expect(alarm()).toBe(11_000)
		await flushAt(11_000)
		expect(steps).toEqual(['invalidate a'])
		clock.now = 11_500
		enqueue('b')
		expect(alarm()).toBe(12_500)
	})

	it('is all a publish waits while a second purge does', async () => {
		const { steps, enqueue, clock, flushAt, alarm } = await awaitingAgain()
		clock.now = 10_800
		enqueue('b')
		// Too late for this flush, which holds no change
		await flushAt(alarm()!)
		expect(steps).toEqual(['invalidate a'])
		expect(alarm()).toBe(11_800)
	})

	it('is not between the batches of one backlog', async () => {
		const times = [...Array<number>(250).fill(0), 5000]
		const { flushes, calls, pending } = await stream(times, DEFAULT_PURGE_BUDGET, {
			tagOf: (i) => `t${i}`,
		})
		expect(flushes).toEqual([1000, 2000, 3000, 13_000])
		expect(calls).toBe(8)
		expect(pending).toEqual([])
	})
})

describe('the end of a flush', () => {
	it('is only stored for a consistent source', async () => {
		const ends = async (consistent: boolean) => {
			const run = harness()
			run.effects.consistent = consistent
			run.enqueue('a')
			await run.flushAt(1000)
			return [...run.stored.list({ prefix: 'over:' })].length
		}
		expect(await ends(true)).toBe(1)
		expect(await ends(false)).toBe(0)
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
		const { store, stored } = harness()
		markChanged(store, ['a'], 0, WINDOW)
		markChanged(store, ['b'], WINDOW, WINDOW)
		expect([...stored.list({ prefix: 'changed:' })].map(([key]) => key)).toEqual(['changed:b'])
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
		expect(consistentSource()).toBe(false)
		setSettle(30)
	})
})

describe('`settle`', () => {
	it.each([Number.NaN, Infinity, -1, '30', null, undefined])('refuses %o', (seconds) => {
		expect(() => setSettle(seconds as number)).toThrow(
			'`settle` has to be a finite number of seconds',
		)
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
		await run.flushAt(11_000)
		again(run, 'product:tee')
		expect(run.pending()).toEqual([])

		run.clock.now = 13_000
		run.enqueue('product:tee')
		await run.flushAt(21_000)
		again(run, 'product:tee')
		expect(run.pending()).toHaveLength(1)
	})

	// The pages of a settling tag live a second: only other locations' data is left
	it('invalidates data and leaves the pages', async () => {
		const run = await settled()
		again(run, 'product:tee')
		run.steps.length = 0
		await run.flushAt(11_000)
		expect(run.steps).toEqual(['invalidate product:tee'])
		expect(run.pending()).toEqual([])
	})

	it('still purges the pages of a change that goes out with it', async () => {
		const run = await settled()
		again(run, 'product:tee')
		run.enqueue('product:mug')
		run.steps.length = 0
		await run.flushAt(11_000)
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
		const store = new Rows(memoryStore().store)
		markChanged(store, ['a'], 1000, WINDOW)
		expect(changes(store, ['a'], 2000, WINDOW)).toEqual({ changedAt: 1000, resetAt: 0 })
		markPurged(store, ['a'], 3000, WINDOW)
		expect(changes(store, ['a'], 4000, WINDOW)).toEqual({ changedAt: 3000, resetAt: 3000 })
		expect(changes(store, ['a'], 3000 + WINDOW, WINDOW)).toBeUndefined()
	})
})

describe('a purge that is not over', () => {
	const state = ({ store, clock }: ReturnType<typeof harness>, ...tags: string[]) =>
		purging(store, tags, clock.now, WINDOW)

	it('is pending from the change, and after its flush lasts a second more', async () => {
		const run = harness()
		run.enqueue('product:Tee')
		expect(state(run, 'PRODUCT:tee')).toEqual({ pending: true, purgedBy: 0 })
		expect(state(run, 'other')).toEqual({ pending: false, purgedBy: 0 })
		await run.flushAt(1000)
		expect(state(run, 'product:tee')).toEqual({ pending: false, purgedBy: 2000 })
	})

	it('counts from the end of calls that took long', async () => {
		const run = harness()
		run.effects.invalidate.mockImplementationOnce(async () => void (run.clock.now += 5000))
		run.enqueue('a')
		await run.flushAt(1000)
		expect(state(run, 'a').purgedBy).toBe(7000)
	})

	it('is pending again for a change during the flush, and one that waits for the gap', async () => {
		const run = harness()
		run.enqueue('a', 'b')
		run.effects.invalidate.mockImplementationOnce(async () => {
			expect(state(run, 'a').pending).toBe(true)
			run.enqueue('a')
		})
		await run.flushAt(1000)
		expect(state(run, 'a').pending).toBe(true)
		expect(state(run, 'b').pending).toBe(false)
		await run.flushAt(11_000)
		run.clock.now = 13_000
		run.enqueue('b')
		expect(state(run, 'b')).toEqual({ pending: true, purgedBy: 2000 })
		expect(state(run, 'a').pending).toBe(false)
	})

	it('stays pending past the window, and while calls fail', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const run = harness()
		run.effects.purge.mockRejectedValueOnce(new Error('rate limited'))
		run.enqueue('a')
		await run.flushAt(1000)
		run.clock.now = 2 * WINDOW
		expect(state(run, 'a').pending).toBe(true)
	})

	it('is not a second purge', async () => {
		const run = harness()
		run.enqueue('a')
		await run.flushAt(1000)
		enqueueAgain(run.store, ['a'], run.clock.now, WINDOW)
		expect(state(run, 'a').pending).toBe(false)
	})

	it('counts for every tag while everything waits', async () => {
		const run = harness()
		run.enqueue(...rows(501).map(({ tag }) => tag))
		expect(state(run, 'unrelated').pending).toBe(true)
		await run.flushAt(1000)
		expect(state(run, 'unrelated')).toEqual({ pending: false, purgedBy: 2000 })
	})
})
