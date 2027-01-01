import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Data } from '../src/data-entrypoint.ts'
import { defineData } from '../src/define-data.ts'
import { hardPurge } from '../src/purge.ts'
import { revalidateTags } from '../src/revalidate-tags.ts'
import { Revalidator, setSettle } from '../src/revalidator.ts'
import { deserialize, serializeArgs } from '../src/serialize.ts'
import { env, exports } from './cloudflare-workers.ts'
import { memoryStore } from './memory-store.ts'

// Vitest sets DEV, which would skip the cache
vi.mock('../src/env.ts', async (load) => ({
	...(await load<typeof import('../src/env.ts')>()),
	isUncachedRuntime: () => false,
}))

const SECOND = 1000
const DAY = 86_400 * SECOND
const CAP = 50_000
// Past the default settle window
const AFTER_WINDOW = 31 * SECOND

let items: string[] = []
let down = false
/** What the next loads answer, before `items` counts again. */
const script: (() => Promise<string[] | null>)[] = []
defineData({
	name: 'removable',
	maxAge: 300,
	// The list's own tag is for changes, an item's also for removals
	tags: (result: string[] | null) => ['removable', ...(result ?? []).map((item) => `item:${item}`)],
	load: async () => {
		const scripted = script.shift()
		if (scripted) {
			return scripted()
		}
		if (down) {
			throw new Error('down')
		}
		return items.length ? items : null
	},
})

const kv = new Map<string, string>()
let lost = false
/** The storage of the one object that takes the removals. */
let removals = memoryStore().store
const rows = () => [...removals.list({ prefix: 'purged:' })].length

function revalidator() {
	const objects = new Map<string, Revalidator>()
	const create = (name: string) => {
		const store = memoryStore().store
		if (name === 'revalidator') {
			removals = store
		}
		let alarm: number | null = null
		const ctx = {
			storage: {
				kv: store,
				transactionSync: <T>(run: () => T) => run(),
				getAlarm: async () => alarm,
				setAlarm: async (at: number) => void (alarm = at),
				deleteAll: async () => {},
			},
		}
		return new Revalidator(ctx as never, undefined as never)
	}
	return {
		getByName: (name: string) => {
			if (lost) {
				throw new Error('lost')
			}
			return objects.get(name) ?? objects.set(name, create(name)).get(name)!
		},
	}
}

const load = async (headers: Record<string, string> = {}) => {
	const data = new Data(undefined as never, undefined as never)
	Object.assign(data, {
		ctx: { props: { name: 'removable', version: 1, args: serializeArgs({}, 'test') } },
	})
	const response = await data.fetch(new Request('https://data.internal/removable', { headers }))
	// `waitUntil` is a no-op here
	await new Promise((resolve) => setTimeout(resolve))
	return response
}
const shown = async (response: Response) =>
	response.status === 200 ? deserialize(await response.text()) : response.status
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const purge = async (tags: string[]) => {
	await hardPurge(tags)
	later(2 * SECOND)
}
/** A load that is under way until `finish` is called. */
async function slowLoad(result: string[]) {
	let finish: (() => void) | undefined
	script.push(() => new Promise((resolve) => (finish = () => resolve(result))))
	const response = load()
	await vi.waitFor(() => expect(finish).toBeDefined())
	later(SECOND)
	return {
		finish: () => {
			finish!()
			return response
		},
	}
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(100 * DAY)
	vi.spyOn(console, 'warn').mockImplementation(() => {})
	vi.spyOn(console, 'error').mockImplementation(() => {})
	kv.clear()
	items = ['tee']
	down = false
	lost = false
	script.length = 0
	env.DATA_FALLBACK = {
		get: async (key: string) => kv.get(key) ?? null,
		put: async (key: string, value: string) => void kv.set(key, value),
		delete: async (key: string) => void kv.delete(key),
	}
	env.REVALIDATOR = revalidator()
	exports.Data = exports.App = () => ({ purge: async () => {} })
	await load()
	later(SECOND)
})

afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
})

describe('after a hard purge, with the source down', () => {
	it.each([
		['inside the window', SECOND],
		['just after it', AFTER_WINDOW],
		['29 days later', 29 * DAY],
	])('does not serve the copy %s', async (_, wait) => {
		await purge(['item:tee'])
		later(wait)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('still does not after other removals', async () => {
		await purge(['item:tee'])
		later(29 * DAY)
		await purge(['item:other'])
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('counts a tag whatever its case', async () => {
		await purge(['ITEM:Tee'])
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('counts a tag the copy only has from an earlier answer', async () => {
		items = ['mug']
		await revalidateTags(['removable'])
		await load()
		const [copy] = [...kv.values()].map((value) => JSON.parse(value))
		expect(copy.tags).not.toContain('item:tee')
		expect(copy.related).toContain('item:tee')
		later(AFTER_WINDOW)
		await purge(['item:tee'])
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('keeps serving copies of what was not removed', async () => {
		await purge(['item:other'])
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toEqual(['tee'])
	})

	it('serves a copy written after the window', async () => {
		await purge(['item:tee'])
		later(AFTER_WINDOW)
		items = ['tee', 'mug']
		await load()
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toEqual(['tee', 'mug'])
	})

	it('keeps no copy of what a lagging source said within the window', async () => {
		await purge(['item:tee'])
		await load()
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('keeps no copy of a load that started in the window and ended after it', async () => {
		await purge(['item:tee'])
		const slow = await slowLoad(['tee'])
		later(AFTER_WINDOW)
		await slow.finish()
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('writes the copy again after the window, for an unchanged answer and a 304 too', async () => {
		const fresh = (await load()).headers.get('ETag')!
		await purge(['item:tee'])
		await load()
		later(AFTER_WINDOW)
		expect((await load({ 'If-None-Match': fresh })).status).toBe(304)
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toEqual(['tee'])
	})
})

describe('what a removal leaves', () => {
	it('falls back on the copy after an ordinary change', async () => {
		await revalidateTags(['item:tee'])
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toEqual(['tee'])
	})

	it('does not doubt a null with a removed copy after the window', async () => {
		await purge(['item:tee'])
		later(AFTER_WINDOW)
		items = []
		let loads = 0
		script.push(async () => (loads++, null))
		script.push(async () => (loads++, ['tee']))
		expect(await shown(await load())).toBeNull()
		expect(loads).toBe(1)
	})

	it('does not offer a removed copy to a hold as what was there before', async () => {
		await purge(['item:tee'])
		later(AFTER_WINDOW)
		const proposals: unknown[] = []
		const real = env.REVALIDATOR as ReturnType<typeof revalidator>
		env.REVALIDATOR = {
			getByName: (name: string) => {
				const object = real.getByName(name)
				return name.startsWith('held:')
					? {
							accept: async (proposal: Parameters<Revalidator['accept']>[0]) => {
								proposals.push(proposal.before ?? proposal.withheld)
								return object.accept(proposal)
							},
							held: async (resetAt: number) => object.held(resetAt),
						}
					: object
			},
		}
		await revalidateTags(['removable'])
		await load()
		expect(proposals).toEqual([false])
	})

	it('serves the copy, and says so, when the revalidator can not be reached', async () => {
		await purge(['item:tee'])
		later(AFTER_WINDOW)
		lost = true
		down = true
		const response = await load()
		// It may be what was removed, so it is not kept longer than that
		expect(response.headers.get('Cache-Control')).toBe('public, max-age=15, stale-if-error=0')
		expect(await shown(response)).toEqual(['tee'])
		expect(console.error).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'revalidator unavailable, treated as settling' }),
		)
	})

	it('marks data read while the revalidator can not be reached, under its own ETag', async () => {
		const settling = await load()
		lost = true
		const unknown = await load()
		expect(unknown.headers.get('X-Data-State')).toBe('settling')
		expect(unknown.headers.get('X-Data-Unknown')).toBe('1')
		// With the 5 seconds of a page, 15 in all
		expect(unknown.headers.get('Cache-Control')).toContain('max-age=10,')
		expect(unknown.headers.get('ETag')).toMatch(/^"settling-unknown-/)
		expect(settling.headers.get('X-Data-Unknown')).toBeNull()
	})

	it('purges, and throws, when the removal can not be recorded', async () => {
		const purged = vi.fn()
		exports.Data = exports.App = () => ({ purge: purged })
		lost = true
		await expect(hardPurge(['item:tee'])).rejects.toThrow('lost')
		expect(purged).toHaveBeenCalledTimes(2)
	})

	it('purges the pages, and throws, when the purge of the data is refused', async () => {
		const purged = vi.fn(async () => {})
		exports.Data = () => ({ purge: () => Promise.reject(new Error('data refused')) })
		exports.App = () => ({ purge: purged })
		await expect(hardPurge(['item:tee'])).rejects.toThrow('data refused')
		expect(purged).toHaveBeenCalledWith(['item:tee'])
	})

	it('names everything that failed', async () => {
		exports.Data = () => ({ purge: () => Promise.reject(new Error('data refused')) })
		exports.App = () => ({ purge: () => Promise.reject(new Error('pages refused')) })
		await expect(hardPurge(['item:tee'])).rejects.toThrow(/data refused.*pages refused/)
	})

	it('records the removal before anything is purged', async () => {
		const recorded: unknown[] = []
		const purged = async () => {
			recorded.push(removals.get('purged:item:tee'))
		}
		exports.Data = exports.App = () => ({ purge: purged })
		await hardPurge(['item:tee'])
		expect(recorded).toEqual([Date.now(), Date.now()])
	})

	it('forgets a removal once no copy from before it is left', async () => {
		await purge(['item:tee'])
		later(30 * DAY)
		await purge(['item:other'])
		expect(rows()).toBe(2)
		later(2 * DAY)
		await purge(['item:other'])
		expect(rows()).toBe(1)
	})

	const tags = (count: number) => Array.from({ length: count }, (_, i) => `item:${i}`)

	it('keeps the fallback of other keys through a large removal', async () => {
		await purge(tags(5000))
		expect(rows()).toBe(5000)
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toEqual(['tee'])
	})

	it('past the limit drops rows, and the older copies of every key with them', async () => {
		await purge(['item:tee'])
		await purge(tags(CAP))
		expect(rows()).toBe(CAP * 0.9)
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toBe(503)

		down = false
		items = ['mug']
		await load()
		down = true
		expect(await shown(await load())).toEqual(['mug'])
	})
})

describe('around the time of a removal', () => {
	it.each([
		['within the window', SECOND],
		['longer than the window', AFTER_WINDOW],
	])('keeps nothing of a load under way, that took %s', async (_, took) => {
		items = ['mug']
		kv.clear()
		const slow = await slowLoad(['tee'])
		await purge(['item:tee'])
		later(took)
		const response = await slow.finish()
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(kv.size).toBe(0)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('does not serve a copy written after a removal that its load did not see', async () => {
		kv.clear()
		const real = env.REVALIDATOR as ReturnType<typeof revalidator>
		let marked = false
		env.REVALIDATOR = {
			getByName: (name: string) => {
				const object = real.getByName(name)
				return name !== 'revalidator' || marked
					? object
					: {
							changes: async (tags: string[]) => {
								const before = object.changes(tags)
								marked = true
								later(2 * SECOND)
								object.mark(['item:tee'])
								later(2 * SECOND)
								return before
							},
						}
			},
		}
		await load()
		expect(kv.size).toBe(1)
		later(AFTER_WINDOW)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('counts a load started just after it as under way, as clocks differ', async () => {
		await hardPurge(['item:tee'])
		later(500)
		expect((await load()).headers.get('Cache-Control')).toBe('no-store')
	})

	it('caches nothing for when the source fails within the window', async () => {
		await purge(['item:tee'])
		const within = await load()
		expect(within.headers.get('Cache-Control')).toContain('stale-if-error=0')
		expect(within.headers.has('X-Data-Removed')).toBe(true)
		later(AFTER_WINDOW)
		const after = await load()
		expect(after.headers.get('Cache-Control')).toContain('stale-if-error=604800')
		expect(after.headers.has('X-Data-Removed')).toBe(false)
	})
})

describe('a consistent source', () => {
	const names: string[] = []
	const object = () => (env.REVALIDATOR as ReturnType<typeof revalidator>).getByName('revalidator')
	const cached = async (headers?: Record<string, string>) => {
		const response = await load(headers)
		return [response.headers.get('X-Data-State'), response.headers.get('Cache-Control')!]
	}

	beforeEach(() => {
		setSettle(false)
		names.length = 0
		const real = env.REVALIDATOR as ReturnType<typeof revalidator>
		env.REVALIDATOR = {
			getByName: (name: string) => {
				names.push(name)
				return real.getByName(name)
			},
		}
	})
	afterEach(() => {
		setSettle(30)
	})

	it('caches what was loaded after a change for its full life, without a hold', async () => {
		await object().enqueue(['removable'])
		later(2 * SECOND)
		items = ['mug']
		expect(await cached()).toEqual(['fresh', 'public, max-age=300, stale-if-error=604800'])
		expect(names.filter((name) => name.startsWith('held:'))).toEqual([])
		expect(object().stats().pending).toBe(1)
	})

	it.each([
		['was running at the change', 0],
		['took longer than the window', AFTER_WINDOW / 2],
	])('keeps briefly what a load answers that %s', async (_, took) => {
		const slow = await slowLoad(['tee'])
		await object().enqueue(['removable'])
		later(took)
		const response = await slow.finish()
		expect(response.headers.get('X-Data-State')).toBe('settling')
		// Nothing corrects it once it is stored after the invalidate
		expect(response.headers.get('Cache-Control')).toBe('public, max-age=1, stale-if-error=0')
	})

	it('counts a load started just after a change as under way, as clocks differ', async () => {
		await object().enqueue(['removable'])
		later(500)
		items = ['mug']
		expect((await cached())[0]).toBe('settling')
		// Its answer may be the old one, so it does not replace the copy
		down = true
		expect(await shown(await load())).toEqual(['tee'])
	})

	it('counts everything as under way when the revalidator can not be reached', async () => {
		lost = true
		expect(await cached()).toEqual(['settling', 'public, max-age=10, stale-if-error=604800'])
	})

	it('keeps nothing of a load under way during a removal', async () => {
		kv.clear()
		const slow = await slowLoad(['tee'])
		await purge(['item:tee'])
		const response = await slow.finish()
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(kv.size).toBe(0)
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('does not serve the copy from before a removal', async () => {
		await purge(['item:tee'])
		down = true
		expect(await shown(await load())).toBe(503)
	})

	it('keeps the copy of a load started after a removal', async () => {
		await purge(['item:tee'])
		items = ['mug']
		await load()
		down = true
		expect(await shown(await load())).toEqual(['mug'])
	})

	it('does not leave a removal mark on an entry that a 304 refreshes', async () => {
		await purge(['item:tee'])
		const within = await load()
		expect(within.headers.get('X-Data-State')).toBe('fresh')
		expect(within.headers.get('Cache-Control')).toContain('stale-if-error=0')
		expect(within.headers.has('X-Data-Removed')).toBe(true)
		later(AFTER_WINDOW)
		const after = await load({ 'If-None-Match': within.headers.get('ETag')! })
		expect(after.status).toBe(200)
		expect(after.headers.has('X-Data-Removed')).toBe(false)
	})
})
