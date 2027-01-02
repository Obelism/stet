import {
	backoff,
	earliestStart,
	EVERYTHING_ABOVE,
	FLUSH_DELAY_MS,
	JOIN_MIN_MS,
	planFlush,
	refill,
	type Bucket,
	type PurgeBudget,
} from './schedule.ts'
import type { Rows, Times } from './rows.ts'

export type PurgeTarget = string[] | 'everything'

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

export const notBefore = (rows: Rows) =>
	earliestStart(rows.get<number>('retryAt') ?? 0, rows.get<number>('lastFlushAt'))

const EVERYTHING_KEY = 'everything-changed'
const EVERYTHING_FLUSHED_KEY = 'everything-flushed'
const EVERYTHING_OVER_KEY = 'everything-over'
const REMOVED_BEFORE_KEY = 'removed-before'

/** Seconds an answer is cached for while it may still be an old one. */
export const SHORT_MAX_AGE = 15
/** Seconds a fallback copy of data lives. */
export const FALLBACK_TTL = 30 * 86_400
// A day more, for a copy that was written late
const REMOVAL_KEPT_MS = (FALLBACK_TTL + 86_400) * 1000
const REMOVALS_KEPT = 50_000
// Cut further than the limit, so that not every removal past it has to cut again
const REMOVALS_CUT_TO = REMOVALS_KEPT * 0.9
const REMOVAL_COUNT_KEY = 'removal-count'
const REMOVAL_SWEPT_KEY = 'removal-swept'
const SWEEP_EVERY_MS = 86_400_000

/** Puts the time for each tag, and forgets what left the window. */
function record(rows: Rows, times: Times, tags: string[], now: number, windowMs: number) {
	for (const group of [rows.changed, rows.again, rows.flushed, rows.over]) {
		group.forgetUntil(now - windowMs)
	}
	for (const tag of tags) {
		times.put(tag.toLowerCase(), now)
	}
}

/** Records that the tags changed now. */
export const markChanged = (rows: Rows, tags: string[], now: number, windowMs: number) =>
	record(rows, rows.changed, tags, now, windowMs)

/** Records a removal: nothing from before it may be served again. */
export function markPurged(rows: Rows, tags: string[], now: number, windowMs: number) {
	markChanged(rows, tags, now, windowMs)
	for (const tag of tags) {
		rows.purged.put(tag.toLowerCase(), now)
	}
	const swept = rows.get<number>(REMOVAL_SWEPT_KEY) ?? 0
	if (rows.purged.size > REMOVALS_KEPT || now - swept >= SWEEP_EVERY_MS) {
		forgetRemovals(rows, now)
	}
	// For 0.6 and older, after a rollback
	rows.put(REMOVAL_COUNT_KEY, rows.purged.size)
}

/** Past the limit, the oldest become one time before which everything counts as removed. */
function forgetRemovals(rows: Rows, now: number) {
	rows.purged.forgetUntil(now - REMOVAL_KEPT_MS)
	if (rows.purged.size > REMOVALS_KEPT) {
		let before = rows.get<number>(REMOVED_BEFORE_KEY) ?? 0
		let excess = rows.purged.size - REMOVALS_CUT_TO
		for (const [tag, at] of rows.purged.entries()) {
			if (excess-- <= 0) {
				break
			}
			before = Math.max(before, at)
			rows.purged.delete(tag)
		}
		rows.put(REMOVED_BEFORE_KEY, before)
	}
	rows.put(REMOVAL_SWEPT_KEY, now)
}

/** The latest time of any of the tags (`null`: of all), if there is one after `since`. */
function latest(times: Times, tags: string[] | null, since: number) {
	// Most of the time nothing happened lately, whatever the number of tags
	if (times.latest <= since) {
		return -Infinity
	}
	if (!tags) {
		return times.latest
	}
	let found = -Infinity
	for (const tag of tags) {
		found = Math.max(found, times.get(tag.toLowerCase()) ?? -Infinity)
	}
	return found
}

/** The same, where the row of `key` counts for every tag. `undefined` when there is none. */
function within(rows: Rows, key: string, times: Times, tags: string[] | null, since: number) {
	const at = Math.max(rows.get<number>(key) ?? -Infinity, latest(times, tags, since))
	return at > since ? at : undefined
}

/** When any of the tags was last removed, however long ago. */
export const lastRemoval = (rows: Rows, tags: string[]) =>
	Math.max(0, rows.get<number>(REMOVED_BEFORE_KEY) ?? 0, latest(rows.purged, tags, 0))

/**
 * `pending` while a change to any of the tags (`null`: any tag) waits for its
 * purge, however long. Until `purgedBy` the last purge may not have reached everything.
 */
export function purging(rows: Rows, tags: string[] | null, now: number, windowMs: number) {
	const flushedAt = within(rows, EVERYTHING_FLUSHED_KEY, rows.flushed, tags, now - windowMs)
	const overAt = within(rows, EVERYTHING_OVER_KEY, rows.over, tags, now - windowMs)
	const wanted = tags && rows.tag.size ? new Set(tags.map((tag) => tag.toLowerCase())) : undefined
	let waiting = 0
	let pending = false
	for (const row of rows.tag.values()) {
		if (!row.again) {
			waiting++
			pending ||= !tags || wanted!.has(row.tag.toLowerCase())
		}
	}
	return {
		pending: pending || waiting > EVERYTHING_ABOVE,
		// The calls can take longer than the delay between them
		purgedBy: Math.max(flushedAt === undefined ? 0 : flushedAt + FLUSH_DELAY_MS, overAt ?? 0),
	}
}

/**
 * Set while any of the tags changed or was flushed within the window. `changedAt`
 * is when it changed, and is left out when only a late flush is recent.
 */
export function changes(rows: Rows, tags: string[], now: number, windowMs: number) {
	const since = now - windowMs
	const changedAt = within(rows, EVERYTHING_KEY, rows.changed, tags, since)
	const flushedAt = within(rows, EVERYTHING_FLUSHED_KEY, rows.flushed, tags, since)
	return changedAt === undefined && flushedAt === undefined
		? undefined
		: { changedAt, resetAt: within(rows, REMOVED_BEFORE_KEY, rows.purged, tags, since) ?? 0 }
}

/**
 * Queues one more purge for the tags that changed, once per change. For when a
 * changed answer arrives, so that what was built from the old one goes.
 */
export function enqueueAgain(rows: Rows, tags: string[], now: number, windowMs: number) {
	for (const tag of tags) {
		const key = tag.toLowerCase()
		const changedAt = rows.changed.get(key)
		if (
			changedAt === undefined ||
			changedAt <= now - windowMs ||
			(rows.again.get(key) ?? -1) >= changedAt ||
			rows.tag.get(tag)
		) {
			continue
		}
		rows.again.put(key, changedAt)
		rows.tag.put(tag, { tag, due: now + FLUSH_DELAY_MS, again: true })
	}
}

export function enqueueTags(rows: Rows, tags: string[], now: number, windowMs: number) {
	markChanged(rows, tags, now, windowMs)
	// A result stored just before now needs time before it is purged
	let due = now + FLUSH_DELAY_MS
	for (const row of rows.tag.values()) {
		if (row.due < due && row.due - now >= JOIN_MIN_MS) {
			due = row.due
		}
	}
	for (const tag of tags) {
		const row = rows.tag.get(tag)
		// Never later, or a tag that keeps changing is never flushed
		const earliest = row && !row.again ? Math.min(row.due, due) : due
		rows.tag.put(tag, { tag, due: earliest, changedAt: now })
	}
	if (rows.tag.size > EVERYTHING_ABOVE) {
		rows.put(EVERYTHING_KEY, now)
	}
}

export async function flushTags(rows: Rows, effects: Effects) {
	const bucket = refill(rows.get<Bucket>('bucket'), effects.budget, effects.now())
	const plan = planFlush([...rows.tag.values()], bucket.tokens, notBefore(rows), effects.now())
	if (!plan) {
		rows.put('bucket', bucket)
		return
	}
	const target = plan.everything ? 'everything' : plan.batch.map((row) => row.tag)
	// A second purge is for data: the pages of a settling tag expire on their own
	const changed = plan.batch.filter((row) => !row.again).map((row) => row.tag)
	if (plan.everything) {
		rows.put(EVERYTHING_FLUSHED_KEY, effects.now())
	}
	const spend = () => {
		bucket.tokens--
		rows.put('bucket', bucket)
		rows.put('calls', (rows.get<number>('calls') ?? 0) + 1)
	}

	let startedAt: number
	try {
		// A delayed flush can be past the window of its change, while a render
		// from before the purge is still running
		record(rows, rows.flushed, changed, effects.now(), effects.windowMs)
		// Data first, so a page rendered after its purge cannot read the old data
		spend()
		startedAt = effects.now()
		await effects.invalidate(target)
		if (plan.everything || changed.length) {
			await effects.sleep(FLUSH_DELAY_MS)
			spend()
			await effects.purge(plan.everything ? target : changed)
			if (effects.consistent) {
				if (plan.everything) {
					rows.put(EVERYTHING_OVER_KEY, effects.now())
				}
				record(rows, rows.over, changed, effects.now(), effects.windowMs)
			}
		}
	} catch (error) {
		const failures = (rows.get<number>('failures') ?? 0) + 1
		rows.put('failures', failures)
		const retryInMs = backoff(failures)
		rows.put('retryAt', effects.now() + retryInMs)
		console.error({
			message: 'revalidation failed',
			failures,
			tags: plan.batch.length,
			error: String(error),
			retryInMs,
		})
		return
	}

	rows.delete('failures')
	rows.delete('retryAt')
	// The rest of a backlog does not wait
	if (changed.length && !plan.changesLeft) {
		rows.put('lastFlushAt', startedAt)
	}
	const early: { tag: string; changedAt: number }[] = []
	for (const { tag } of plan.batch) {
		const changedAt = rows.tag.get(tag)?.changedAt
		// Too soon after its latest change, or before it: it has to go out again
		if (changedAt !== undefined && changedAt > startedAt - JOIN_MIN_MS) {
			early.push({ tag, changedAt })
		} else {
			rows.tag.delete(tag)
		}
	}
	// Together, as each flush costs calls
	const due = early.reduce((max, row) => Math.max(max, row.changedAt), 0) + FLUSH_DELAY_MS
	for (const row of early) {
		rows.tag.put(row.tag, { ...row, due })
	}
}
