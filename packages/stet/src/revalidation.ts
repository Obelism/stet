import {
	backoff,
	earliestStart,
	EVERYTHING_ABOVE,
	FLUSH_DELAY_MS,
	JOIN_MIN_MS,
	planFlush,
	refill,
	type Bucket,
	type Pending,
	type PurgeBudget,
} from './schedule.ts'

export type PurgeTarget = string[] | 'everything'

/** The synchronous KV storage of a Durable Object. */
export type Store = {
	get<T>(key: string): T | undefined
	put<T>(key: string, value: T): void
	delete(key: string): void
	list<T>(options: { prefix: string }): Iterable<[string, T]>
}

export type Effects = {
	budget: PurgeBudget
	now: () => number
	sleep: (ms: number) => Promise<unknown>
	/** The settle window. */
	windowMs: number
	/** `settle: false`: when a flush ended is recorded too. */
	consistent: boolean
	invalidate: (target: PurgeTarget) => Promise<unknown>
	purge: (target: PurgeTarget) => Promise<unknown>
}

export const pendingRows = (store: Store) =>
	Array.from(store.list<Pending>({ prefix: 'tag:' }), ([, row]) => row)

export const notBefore = (store: Store) =>
	earliestStart(store.get<number>('retryAt') ?? 0, store.get<number>('lastFlushAt'))

const tagKey = (tag: string) => `tag:${tag}`
// Cloudflare matches tags case-insensitively
const changedKey = (tag: string) => `changed:${tag.toLowerCase()}`
const purgedKey = (tag: string) => `purged:${tag.toLowerCase()}`
const againKey = (tag: string) => `again:${tag.toLowerCase()}`
const EVERYTHING_KEY = 'everything-changed'
const flushedKey = (tag: string) => `flushed:${tag.toLowerCase()}`
const EVERYTHING_FLUSHED_KEY = 'everything-flushed'
const overKey = (tag: string) => `over:${tag.toLowerCase()}`
const EVERYTHING_OVER_KEY = 'everything-over'
const REMOVED_BEFORE_KEY = 'removed-before'

/** Seconds an answer is cached for while it may still be an old one. */
export const SHORT_MAX_AGE = 15
/** Seconds a fallback copy of data lives. */
export const FALLBACK_TTL = 30 * 86_400
// A day more, for a copy that was written late
const REMOVAL_KEPT_MS = (FALLBACK_TTL + 86_400) * 1000
const REMOVALS_KEPT = 50_000
// Cut further than the limit, so that not every removal past it reads all rows
const REMOVALS_CUT_TO = REMOVALS_KEPT * 0.9
const REMOVAL_COUNT_KEY = 'removal-count'
const REMOVAL_SWEPT_KEY = 'removal-swept'
const SWEEP_EVERY_MS = 86_400_000

/** Puts the time for each key, and forgets what left the window. */
function record(store: Store, keys: string[], now: number, windowMs: number) {
	for (const prefix of ['changed:', 'again:', 'flushed:', 'over:']) {
		for (const [key, at] of Array.from(store.list<number>({ prefix }))) {
			if (at <= now - windowMs) {
				store.delete(key)
			}
		}
	}
	for (const key of keys) {
		store.put(key, now)
	}
}

/** Records that the tags changed now. */
export const markChanged = (store: Store, tags: string[], now: number, windowMs: number) =>
	record(store, tags.map(changedKey), now, windowMs)

/** Records a removal: nothing from before it may be served again. */
export function markPurged(store: Store, tags: string[], now: number, windowMs: number) {
	markChanged(store, tags, now, windowMs)
	let count = store.get<number>(REMOVAL_COUNT_KEY) ?? 0
	for (const tag of tags) {
		const key = purgedKey(tag)
		if (store.get(key) === undefined) {
			count++
		}
		store.put(key, now)
	}
	store.put(REMOVAL_COUNT_KEY, count)
	const swept = store.get<number>(REMOVAL_SWEPT_KEY) ?? 0
	if (count > REMOVALS_KEPT || now - swept >= SWEEP_EVERY_MS) {
		forgetRemovals(store, now)
	}
}

/** Past the limit, the oldest become one time before which everything counts as removed. */
function forgetRemovals(store: Store, now: number) {
	const rows = Array.from(store.list<number>({ prefix: 'purged:' })).sort(([, a], [, b]) => b - a)
	const live = rows.filter(([, at]) => at > now - REMOVAL_KEPT_MS).length
	const kept = live > REMOVALS_KEPT ? REMOVALS_CUT_TO : live
	let before = store.get<number>(REMOVED_BEFORE_KEY) ?? 0
	rows.forEach(([key, at], i) => {
		if (i < kept) {
			return
		}
		if (i < live) {
			before = Math.max(before, at)
		}
		store.delete(key)
	})
	if (before) {
		store.put(REMOVED_BEFORE_KEY, before)
	}
	store.put(REMOVAL_COUNT_KEY, kept)
	store.put(REMOVAL_SWEPT_KEY, now)
}

const removalKeys = (tags: string[]) => [REMOVED_BEFORE_KEY, ...tags.map(purgedKey)]

/** When any of the tags was last removed, however long ago. */
export const lastRemoval = (store: Store, tags: string[]) =>
	Math.max(0, ...removalKeys(tags).flatMap((key) => store.get<number>(key) ?? []))

function latest(store: Store, keys: string[], now: number, windowMs: number) {
	const times = keys.flatMap((key) => store.get<number>(key) ?? [])
	const within = times.filter((at) => at > now - windowMs)
	return within.length ? Math.max(...within) : undefined
}

/**
 * `pending` while a change to any of the tags (`null`: any tag) waits for its
 * purge, however long. Until `purgedBy` the last purge may not have reached everything.
 */
export function purging(store: Store, tags: string[] | null, now: number, windowMs: number) {
	const wanted = tags && new Set(tags.map((tag) => tag.toLowerCase()))
	const rows = pendingRows(store).filter((row) => !row.again)
	const keys = (prefix: string, keyOf: (tag: string) => string) =>
		tags ? tags.map(keyOf) : Array.from(store.list<number>({ prefix }), ([key]) => key)
	const flushed = [EVERYTHING_FLUSHED_KEY, ...keys('flushed:', flushedKey)]
	const flushedAt = latest(store, flushed, now, windowMs)
	const over = [EVERYTHING_OVER_KEY, ...keys('over:', overKey)]
	const overAt = latest(store, over, now, windowMs)
	return {
		pending:
			rows.length > EVERYTHING_ABOVE ||
			rows.some((row) => !wanted || wanted.has(row.tag.toLowerCase())),
		// The calls can take longer than the delay between them
		purgedBy: Math.max(flushedAt === undefined ? 0 : flushedAt + FLUSH_DELAY_MS, overAt ?? 0),
	}
}

/**
 * Set while any of the tags changed or was flushed within the window. `changedAt`
 * is when it changed, and is left out when only a late flush is recent.
 */
export function changes(store: Store, tags: string[], now: number, windowMs: number) {
	const within = (keys: string[]) => latest(store, keys, now, windowMs)
	const changedAt = within([EVERYTHING_KEY, ...tags.map(changedKey)])
	const flushedAt = within([EVERYTHING_FLUSHED_KEY, ...tags.map(flushedKey)])
	return changedAt === undefined && flushedAt === undefined
		? undefined
		: { changedAt, resetAt: within(removalKeys(tags)) ?? 0 }
}

/**
 * Queues one more purge for the tags that changed, once per change. For when a
 * changed answer arrives, so that what was built from the old one goes.
 */
export function enqueueAgain(store: Store, tags: string[], now: number, windowMs: number) {
	for (const tag of tags) {
		const changedAt = store.get<number>(changedKey(tag))
		if (
			changedAt === undefined ||
			changedAt <= now - windowMs ||
			(store.get<number>(againKey(tag)) ?? -1) >= changedAt ||
			store.get(tagKey(tag))
		) {
			continue
		}
		store.put(againKey(tag), changedAt)
		store.put<Pending>(tagKey(tag), { tag, due: now + FLUSH_DELAY_MS, again: true })
	}
}

export function enqueueTags(store: Store, tags: string[], now: number, windowMs: number) {
	markChanged(store, tags, now, windowMs)
	// A result stored just before now needs time before it is purged
	const due = pendingRows(store)
		.filter((row) => row.due - now >= JOIN_MIN_MS)
		.reduce((min, row) => Math.min(min, row.due), now + FLUSH_DELAY_MS)
	for (const tag of tags) {
		const row = store.get<Pending>(tagKey(tag))
		// Never later, or a tag that keeps changing is never flushed
		const earliest = row && !row.again ? Math.min(row.due, due) : due
		store.put<Pending>(tagKey(tag), { tag, due: earliest, changedAt: now })
	}
	if (pendingRows(store).length > EVERYTHING_ABOVE) {
		store.put(EVERYTHING_KEY, now)
	}
}

export async function flushTags(store: Store, effects: Effects) {
	const bucket = refill(store.get<Bucket>('bucket'), effects.budget, effects.now())
	const plan = planFlush(pendingRows(store), bucket.tokens, notBefore(store), effects.now())
	if (!plan) {
		store.put('bucket', bucket)
		return
	}
	const target = plan.everything ? 'everything' : plan.batch.map((row) => row.tag)
	// A second purge is for data: the pages of a settling tag expire on their own
	const changed = plan.batch.filter((row) => !row.again).map((row) => row.tag)
	if (plan.everything) {
		store.put(EVERYTHING_FLUSHED_KEY, effects.now())
	}
	const spend = () => {
		bucket.tokens--
		store.put('bucket', bucket)
		store.put('calls', (store.get<number>('calls') ?? 0) + 1)
	}

	let startedAt: number
	try {
		// A delayed flush can be past the window of its change, while a render
		// from before the purge is still running
		record(store, changed.map(flushedKey), effects.now(), effects.windowMs)
		// Data first, so a page rendered after its purge cannot read the old data
		spend()
		startedAt = effects.now()
		await effects.invalidate(target)
		if (plan.everything || changed.length) {
			await effects.sleep(FLUSH_DELAY_MS)
			spend()
			await effects.purge(plan.everything ? target : changed)
			if (effects.consistent) {
				const over = plan.everything ? [EVERYTHING_OVER_KEY] : []
				record(store, [...over, ...changed.map(overKey)], effects.now(), effects.windowMs)
			}
		}
	} catch (error) {
		const failures = (store.get<number>('failures') ?? 0) + 1
		store.put('failures', failures)
		const retryInMs = backoff(failures)
		store.put('retryAt', effects.now() + retryInMs)
		console.error({
			message: 'revalidation failed',
			failures,
			tags: plan.batch.length,
			error: String(error),
			retryInMs,
		})
		return
	}

	store.delete('failures')
	store.delete('retryAt')
	// The rest of a backlog does not wait
	if (changed.length && !plan.changesLeft) {
		store.put('lastFlushAt', startedAt)
	}
	const early: { tag: string; changedAt: number }[] = []
	for (const { tag } of plan.batch) {
		const changedAt = store.get<Pending>(tagKey(tag))?.changedAt
		// Too soon after its latest change, or before it: it has to go out again
		if (changedAt !== undefined && changedAt > startedAt - JOIN_MIN_MS) {
			early.push({ tag, changedAt })
		} else {
			store.delete(tagKey(tag))
		}
	}
	// Together, as each flush costs calls
	const due = early.reduce((max, row) => Math.max(max, row.changedAt), 0) + FLUSH_DELAY_MS
	for (const row of early) {
		store.put<Pending>(tagKey(row.tag), { ...row, due })
	}
}
