import { DurableObject } from 'cloudflare:workers'
import { env, type Changes } from './env.ts'
import { appCache, dataCache } from './purge.ts'
import { accept, heldUntil, peek, type Proposal } from './hold.ts'
import {
	changes,
	enqueueAgain,
	enqueueTags,
	flushTags,
	lastRemoval,
	markPurged,
	notBefore,
	purging,
	SHORT_MAX_AGE,
} from './revalidation.ts'
import { Rows, type Store } from './rows.ts'
import {
	CALLS_PER_FLUSH,
	DEFAULT_PURGE_BUDGET,
	firstDue,
	nextAlarm,
	refill,
	waitsForTokens,
	type Bucket,
	type PurgeBudget,
} from './schedule.ts'

let budget = DEFAULT_PURGE_BUDGET

/** Lower it when other Workers in the account purge too. */
export const setPurgeBudget = (value: PurgeBudget) => {
	if (!(Number.isFinite(value.capacity) && value.capacity >= CALLS_PER_FLUSH)) {
		throw new Error(
			'`purgeBudget.capacity` has to be a finite number, at least 2: one flush takes 2 calls, so pages would never be purged',
		)
	}
	if (!(Number.isFinite(value.refillPerMinute) && value.refillPerMinute > 0)) {
		throw new Error(
			'`purgeBudget.refillPerMinute` has to be a finite number above 0: an empty budget would never refill, so pages would stop being purged',
		)
	}
	budget = value
}

// Shorter, and a render in flight during a purge could be cached for its full life
const MIN_SETTLE_S = 10

// How long changes, flushes and removals are told when the source is consistent
const CONSISTENT_WINDOW_S = 30

let settleMs = 30_000
let consistent = false

// The object times changes and removals, the Worker loads and renders
const CLOCK_SKEW_MS = 1000

/**
 * Seconds after a change in which the source may still answer with the old value,
 * `false` when it never does.
 */
export const setSettle = (seconds: number | false) => {
	if (seconds !== false && !(Number.isFinite(seconds) && seconds >= 0)) {
		throw new Error('`settle` has to be a finite number of seconds, 0 or more, or `false`')
	}
	consistent = seconds === false
	settleMs = (seconds === false ? CONSISTENT_WINDOW_S : Math.max(seconds, MIN_SETTLE_S)) * 1000
}

export const settleSeconds = () => settleMs / 1000

export const consistentSource = () => consistent

/**
 * One object takes the tags to purge. Others, one per data key, hold what was
 * accepted for that key while its source settles.
 */
/** The Durable Object that queues and purges revalidated tags. Export it from your Worker. */
export class Revalidator extends DurableObject {
	private store = this.ctx.storage.kv as Store
	private loaded: Rows | undefined
	private flushing = false

	/** Not for an object that holds an answer: it has the whole answer in its rows. */
	private get rows() {
		return (this.loaded ??= new Rows(this.store))
	}

	private change(run: () => void) {
		try {
			this.ctx.storage.transactionSync(run)
		} catch (error) {
			try {
				this.rows.load()
			} catch {
				// Starts over from storage, as memory has what was rolled back
				this.ctx.abort()
			}
			throw error
		}
	}

	async enqueue(tags: string[]) {
		this.change(() => enqueueTags(this.rows, tags, Date.now(), settleMs))
		await this.schedule()
	}

	/** For a removal that is purged without going through the queue. */
	mark(tags: string[]) {
		this.change(() => markPurged(this.rows, tags, Date.now(), settleMs))
	}

	/** `settled`: nothing changed lately, only a removal from longer ago is there to tell. */
	changes(tags: string[]) {
		const now = Date.now()
		const recent = changes(this.rows, tags, now, settleMs)
		const removedAt = lastRemoval(this.rows, tags)
		// Lists what is pending, which only a consistent source needs
		const purge = consistent ? purging(this.rows, tags, now, settleMs) : undefined
		return recent || removedAt || purge?.pending
			? { resetAt: 0, ...recent, ...purge, removedAt, settled: !recent }
			: undefined
	}

	/** Whether a change made then has been purged and has settled. `null`: of any tag. */
	purged(tags: string[] | null, changedAt: number) {
		const now = Date.now()
		const { pending, purgedBy } = purging(this.rows, tags, now, settleMs)
		// An old answer from the end of the window is still cached for its short lifetime
		const settledBy = changedAt + (consistent ? 0 : settleMs + SHORT_MAX_AGE * 1000)
		return !pending && now > Math.max(purgedBy, settledBy) + CLOCK_SKEW_MS
	}

	/** For the cookie of `updateTags`. */
	signingKey() {
		let key = this.rows.get<Uint8Array<ArrayBuffer>>('cookie-key')
		if (!key) {
			key = crypto.getRandomValues(new Uint8Array(32))
			this.rows.put('cookie-key', key)
		}
		return key
	}

	async repurge(tags: string[]) {
		// Only with budget to spare: a change itself matters more
		if (refill(this.rows.get<Bucket>('bucket'), budget, Date.now()).tokens < budget.capacity / 2) {
			return
		}
		this.change(() => enqueueAgain(this.rows, tags, Date.now(), settleMs))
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
			await flushTags(this.rows, {
				budget,
				now: Date.now,
				windowMs: settleMs,
				consistent,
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
			calls: this.rows.get<number>('calls') ?? 0,
			pending: this.rows.tag.size,
		}
	}

	private async schedule() {
		const now = Date.now()
		const due = firstDue(this.rows.tag.values())
		const earliest = notBefore(this.rows)
		const at = nextAlarm(
			due,
			refill(this.rows.get<Bucket>('bucket'), budget, now),
			budget,
			earliest,
			now,
		)
		if (at === undefined) {
			return
		}
		const waitsUntil = this.rows.get<number>('waitsUntil') ?? 0
		// During a flush its own tags are still pending. The alarm asks again after it
		if (!this.flushing && waitsUntil <= now && waitsForTokens(due, at, earliest, now)) {
			this.rows.put('waitsUntil', at)
			console.warn({
				message: 'revalidation waits for the purge budget',
				tags: this.rows.tag.size,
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

const READ_LIMIT_MS = 3000

/**
 * For reads only: a write given up on may still happen. An object that hangs would
 * otherwise hold up pages and data without end.
 */
async function withinLimit<T>(answer: Promise<T>) {
	let timer: ReturnType<typeof setTimeout> | undefined
	const expired = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`Revalidator did not answer within ${READ_LIMIT_MS} ms`)),
			READ_LIMIT_MS,
		)
	})
	try {
		return await Promise.race([answer, expired])
	} finally {
		clearTimeout(timer)
	}
}

export const enqueueRevalidation = (tags: string[]) => revalidator().enqueue(tags)

/** `calls`: purge and invalidate calls made so far. `pending`: tags still waiting. */
export const revalidationStats = () => revalidator().stats()

export const signingKey = () => withinLimit(revalidator().signingKey())

/** When that can't be told, it is not. */
export async function isPurged(tags: string[] | null, changedAt: number) {
	try {
		return await withinLimit(revalidator().purged(tags, changedAt))
	} catch (error) {
		console.error({ message: 'revalidator unavailable, reads stay fresh', error: String(error) })
		return false
	}
}

type Window = Changes & { unavailable?: boolean }

/** Whether the answer of a load that started then may be the old one. */
export const suspectData = (window: Window | undefined, startedAt: number) =>
	!!window &&
	(!consistent ||
		!!window.unavailable ||
		window.pending === undefined ||
		(window.changedAt !== undefined && startedAt <= window.changedAt + CLOCK_SKEW_MS))

/** Whether a render that started then may show what is about to be, or was just, purged. */
export const suspectPage = (window: Window | undefined, startedAt: number) =>
	!!window &&
	(!consistent ||
		!!window.unavailable ||
		window.pending !== false ||
		// A removal is purged outside the queue, so nothing says when that ended
		window.resetAt > 0 ||
		startedAt <= (window.purgedBy ?? 0) + CLOCK_SKEW_MS)

/**
 * `window` is set while any of the tags changed recently, or for a consistent
 * source waits for its purge. When that can not be told, it did, without saying
 * when. Nothing from before `removedAt` may be served.
 */
export async function settling(tags: string[]): Promise<{ window?: Window; removedAt: number }> {
	if (!tags.length) {
		return { removedAt: 0 }
	}
	try {
		const known = await withinLimit(revalidator().changes(tags))
		const removedAt = known?.removedAt ?? known?.resetAt ?? 0
		return {
			window: known?.settled && !(consistent && known.pending) ? undefined : known,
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
	// Nothing is ever held for a consistent source
	if (consistent) {
		return
	}
	try {
		return await withinLimit(holding(key).held(resetAt))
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
