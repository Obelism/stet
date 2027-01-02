// Purge and invalidate calls are limited per account, on every plan: 5 a minute,
// 25 at once
export type PurgeBudget = { capacity: number; refillPerMinute: number }

export const DEFAULT_PURGE_BUDGET: PurgeBudget = { capacity: 12, refillPerMinute: 2.5 }

export type Bucket = { tokens: number; at: number }
/** `again` purges a tag a second time, which is not a change. */
export type Pending = { tag: string; due: number; changedAt?: number; again?: boolean }

export const FLUSH_DELAY_MS = 1000
/** A flush that is about to start is not joined: the change needs its delay. */
export const JOIN_MIN_MS = 500
export const CALLS_PER_FLUSH = 2
/** From the start of a flush with a change to the next, so that a burst shares one. */
export const FLUSH_GAP_MS = 10_000
export const EVERYTHING_ABOVE = 500
const MAX_BACKOFF_MS = 300_000

export function refill(bucket: Bucket | undefined, budget: PurgeBudget, now: number): Bucket {
	const gained = bucket ? ((now - bucket.at) / 60_000) * budget.refillPerMinute : 0
	return {
		tokens: Math.min(budget.capacity, (bucket?.tokens ?? budget.capacity) + gained),
		at: now,
	}
}

/** No flush starts before this, whatever the budget. */
export const earliestStart = (retryAt: number, lastFlushAt: number | undefined) =>
	Math.max(retryAt, lastFlushAt === undefined ? 0 : lastFlushAt + FLUSH_GAP_MS)

export function planFlush(rows: Pending[], tokens: number, notBefore: number, now: number) {
	if (!rows.some((row) => row.due <= now) || now < notBefore || tokens < CALLS_PER_FLUSH) {
		return
	}
	// A change that had its delay goes along, or it would wait for this flush to end
	const due = rows
		.filter((row) => row.due <= now || (row.changedAt ?? Infinity) <= now - JOIN_MIN_MS)
		.sort((a, b) => a.due - b.due)
	const everything = due.length > EVERYTHING_ABOVE
	const batch = everything ? due : due.slice(0, 100)
	return { everything, batch, changesLeft: due.slice(batch.length).some((row) => !row.again) }
}

/** When the first of them is due, `Infinity` for none. */
export function firstDue(rows: Iterable<Pending>) {
	let first = Infinity
	for (const { due } of rows) {
		first = Math.min(first, due)
	}
	return first
}

/** @param due Of the first tag that waits. */
export function nextAlarm(
	due: number,
	bucket: Bucket,
	budget: PurgeBudget,
	notBefore: number,
	now: number,
) {
	if (due === Infinity) {
		return
	}
	const missing = Math.max(0, CALLS_PER_FLUSH - bucket.tokens)
	const tokensAt = now + Math.ceil((missing / budget.refillPerMinute) * 60_000)
	return Math.max(due, notBefore, tokensAt)
}

/** Whether `at`, from `nextAlarm`, is this late only because tokens are missing. */
export const waitsForTokens = (due: number, at: number, notBefore: number, now: number) =>
	at > now && at > notBefore && due < at

export const backoff = (failures: number) => Math.min(MAX_BACKOFF_MS, 5000 * 2 ** (failures - 1))
