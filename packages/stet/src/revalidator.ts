import { DurableObject } from 'cloudflare:workers'
import { env } from './env.ts'
import { appCache, dataCache } from './purge.ts'
import { accept, heldUntil, peek, type Proposal } from './hold.ts'
import {
	changes,
	enqueueAgain,
	enqueueTags,
	flushTags,
	lastRemoval,
	markPurged,
	pendingRows,
	type Store,
} from './revalidation.ts'
import {
	CALLS_PER_FLUSH,
	DEFAULT_PURGE_BUDGET,
	nextAlarm,
	refill,
	waitsForTokens,
	type Bucket,
	type PurgeBudget,
} from './schedule.ts'

let budget = DEFAULT_PURGE_BUDGET

/** Lower it when other Workers in the account purge too. */
export const setPurgeBudget = (value: PurgeBudget) => {
	if (!(value.capacity >= CALLS_PER_FLUSH)) {
		throw new Error(
			'`purgeBudget.capacity` has to be at least 2: one flush takes 2 calls, so pages would never be purged',
		)
	}
	if (!(value.refillPerMinute > 0)) {
		throw new Error(
			'`purgeBudget.refillPerMinute` has to be above 0: an empty budget would never refill, so pages would stop being purged',
		)
	}
	budget = value
}

// Shorter, and a render in flight during a purge could be cached for its full life
const MIN_SETTLE_S = 10

let settleMs = 30_000

// A removal is timed by the object, a load by the Worker that did it
const CLOCK_SKEW_MS = 1000

/** Seconds after a change in which the source may still answer with the old value. */
export const setSettle = (seconds: number) => {
	settleMs = Math.max(seconds, MIN_SETTLE_S) * 1000
}

export const settleSeconds = () => settleMs / 1000

/**
 * One object takes the tags to purge. Others, one per data key, hold what was
 * accepted for that key while its source settles.
 */
export class Revalidator extends DurableObject {
	private store = this.ctx.storage.kv as Store
	private flushing = false

	async enqueue(tags: string[]) {
		this.ctx.storage.transactionSync(() => enqueueTags(this.store, tags, Date.now(), settleMs))
		await this.schedule()
	}

	/** For a removal that is purged without going through the queue. */
	mark(tags: string[]) {
		this.ctx.storage.transactionSync(() => markPurged(this.store, tags, Date.now(), settleMs))
	}

	/** `settled`: nothing changed lately, only a removal from longer ago is there to tell. */
	changes(tags: string[]) {
		const recent = changes(this.store, tags, Date.now(), settleMs)
		const removedAt = lastRemoval(this.store, tags)
		return removedAt ? { resetAt: 0, ...recent, removedAt, settled: !recent } : recent
	}

	async repurge(tags: string[]) {
		// Only with budget to spare: a change itself matters more
		if (refill(this.store.get<Bucket>('bucket'), budget, Date.now()).tokens < budget.capacity / 2) {
			return
		}
		this.ctx.storage.transactionSync(() => enqueueAgain(this.store, tags, Date.now(), settleMs))
		await this.schedule()
	}

	async accept(proposal: Proposal) {
		const outcome = this.ctx.storage.transactionSync(() => accept(this.store, proposal, Date.now()))
		if (!outcome.missing) {
			await this.ctx.storage.setAlarm(heldUntil(this.store)!)
		}
		return outcome
	}

	held(resetAt: number) {
		return peek(this.store, resetAt, Date.now())
	}

	override async alarm() {
		const until = heldUntil(this.store)
		if (until !== undefined) {
			if (until <= Date.now()) {
				await this.ctx.storage.deleteAll()
			} else {
				await this.ctx.storage.setAlarm(until)
			}
			return
		}
		this.flushing = true
		try {
			await flushTags(this.store, {
				budget,
				now: Date.now,
				windowMs: settleMs,
				sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
				invalidate: (target) => dataCache().invalidate(target),
				purge: (target) => appCache().purge(target),
			})
		} finally {
			this.flushing = false
		}
		await this.schedule()
	}

	stats() {
		return {
			calls: this.store.get<number>('calls') ?? 0,
			pending: pendingRows(this.store).length,
		}
	}

	private async schedule() {
		const now = Date.now()
		const rows = pendingRows(this.store)
		const retryAt = this.store.get<number>('retryAt') ?? 0
		const at = nextAlarm(
			rows,
			refill(this.store.get<Bucket>('bucket'), budget, now),
			budget,
			retryAt,
			now,
		)
		if (at === undefined) {
			return
		}
		const waitsUntil = this.store.get<number>('waitsUntil') ?? 0
		// During a flush its own tags are still pending. The alarm asks again after it
		if (!this.flushing && waitsUntil <= now && waitsForTokens(rows, at, retryAt, now)) {
			this.store.put('waitsUntil', at)
			console.warn({
				message: 'revalidation waits for the purge budget',
				tags: rows.length,
				delayMs: at - now,
			})
		}
		const current = await this.ctx.storage.getAlarm()
		if (current === null || at < current) {
			await this.ctx.storage.setAlarm(at)
		}
	}
}

const revalidator = () => env.REVALIDATOR.getByName('revalidator')

export const enqueueRevalidation = (tags: string[]) => revalidator().enqueue(tags)

export const revalidationStats = () => revalidator().stats()

type Window = { changedAt?: number; resetAt: number; unavailable?: boolean }

/**
 * `window` is set while any of the tags changed recently. When that can not be
 * told, it did, without saying when. Nothing from before `removedAt` may be served.
 */
export async function settling(tags: string[]): Promise<{ window?: Window; removedAt: number }> {
	if (!tags.length) {
		return { removedAt: 0 }
	}
	try {
		const known = await revalidator().changes(tags)
		const removedAt = known?.removedAt ?? known?.resetAt ?? 0
		return {
			window: known?.settled ? undefined : known,
			removedAt: removedAt && removedAt + CLOCK_SKEW_MS,
		}
	} catch (error) {
		console.error({ message: 'revalidator unavailable, treated as settling', error: String(error) })
		return { window: { resetAt: 0, unavailable: true }, removedAt: 0 }
	}
}

const holding = (key: string) => env.REVALIDATOR.getByName(`held:${key}`)

/** When the object can not be reached, the answer at hand is served. */
export async function holdAnswer(key: string, { before, ...proposal }: Proposal) {
	try {
		const object = holding(key)
		// As large as an answer: only sent to an object that holds nothing
		const outcome = await object.accept({ ...proposal, withheld: !!before })
		return outcome.missing ? await object.accept({ ...proposal, before }) : outcome
	} catch (error) {
		console.error({ message: 'answer not held, served as it is', error: String(error) })
	}
}

export async function heldAnswer(key: string, resetAt: number) {
	try {
		return await holding(key).held(resetAt)
	} catch (error) {
		console.error({ message: 'held answer unavailable', error: String(error) })
	}
}

export async function repurge(tags: string[]) {
	try {
		await revalidator().repurge(tags)
	} catch (error) {
		console.error({ message: 'second purge not queued', error: String(error) })
	}
}
