import { DurableObject, waitUntil } from 'cloudflare:workers'
import {
	reportBudget,
	takeFromBudget,
	type Budget,
	type BudgetState,
	type Priority,
} from './budget.ts'
import { checkNumber } from './check-number.ts'
import { loadContext } from './context.ts'
import { env } from './env.ts'

const MAX_WAIT = 2000

/** The Durable Object that keeps the budgets of `createSourceFetch`. Export it from your Worker. */
export class RateLimiter extends DurableObject {
	acquire(priority: Priority) {
		const { state, allowed, retryAt } = takeFromBudget(
			this.ctx.storage.kv.get<BudgetState>('budget'),
			priority,
			Date.now(),
		)
		if (state) {
			this.ctx.storage.kv.put('budget', state)
		}
		return { allowed, retryAt }
	}

	report(budget: Budget) {
		this.ctx.storage.kv.put(
			'budget',
			reportBudget(this.ctx.storage.kv.get<BudgetState>('budget'), budget),
		)
	}
}

/** A call was not made, as the source's budget had no room for its priority. */
export class SourceBudgetError extends Error {
	override name = 'SourceBudgetError'
}

const failOpen = (name: string, error: unknown) =>
	console.warn({ message: 'rate limiter unavailable', source: name, error: String(error) })

const wrongUnit = new Set<string>()

/** 2001 in milliseconds: less is seconds, since 1970 or until the reset. */
function warnUnit(source: string, resetAt: number) {
	if (Number.isFinite(resetAt) && resetAt < 1e12 && !wrongUnit.has(source)) {
		wrongUnit.add(source)
		console.warn({
			message:
				'resetAt of readBudget has to be milliseconds since 1970: as it is, calls are allowed without budget',
			source,
			resetAt,
		})
	}
}

/** What `createSourceFetch` takes. */
export type SourceFetchOptions = {
	/** Calls under one name share one budget, across the whole app. */
	name: string
	/** Makes the request. Pass `init` on: the timeout aborts through its `signal`. */
	fetch: (input: string, init?: RequestInit) => Promise<Response>
	/** What a response says is left of the budget, or `null` when it says nothing. */
	readBudget: (headers: Headers) => Budget | null
	/** Milliseconds for the whole response, body included. @default 8000 */
	timeout?: number
}

/**
 * A `fetch` that keeps within the source's rate limit. It throws
 * `SourceBudgetError` rather than call without budget.
 *
 * @example
 * const shopFetch = createSourceFetch({
 * 	name: 'shop',
 * 	fetch,
 * 	readBudget: (headers) => {
 * 		const reset = headers.get('X-RateLimit-Reset') // here: seconds since 1970
 * 		return reset === null ? null : {
 * 			limit: Number(headers.get('X-RateLimit-Limit')),
 * 			remaining: Number(headers.get('X-RateLimit-Remaining')),
 * 			resetAt: Number(reset) * 1000,
 * 		}
 * 	},
 * })
 */
export function createSourceFetch(options: SourceFetchOptions) {
	const { timeout = 8000 } = options
	checkNumber(
		`\`timeout\` of createSourceFetch "${options.name}"`,
		timeout,
		(n) => n >= 1,
		'a number of milliseconds, at least 1',
	)
	const limiter = () => env.RATE_LIMITER.getByName(options.name)
	const acquire = async (priority: Priority) => {
		try {
			return await limiter().acquire(priority)
		} catch (error) {
			failOpen(options.name, error)
			return { allowed: true, retryAt: 0 }
		}
	}

	const report = async (budget: Budget) => {
		try {
			await limiter().report(budget)
		} catch (error) {
			failOpen(options.name, error)
		}
	}

	return async (
		input: string,
		init?: RequestInit,
		{ priority = loadContext.getStore()?.priority ?? 'direct' }: { priority?: Priority } = {},
	) => {
		let decision = await acquire(priority)
		if (!decision.allowed && priority === 'miss') {
			const wait = Math.min(MAX_WAIT, Math.max(100, decision.retryAt - Date.now()))
			await new Promise((resolve) => setTimeout(resolve, wait))
			decision = await acquire(priority)
		}
		if (!decision.allowed) {
			console.warn({ message: 'source budget exhausted', source: options.name, priority })
			throw new SourceBudgetError(`No budget left for a ${priority} call to ${options.name}`)
		}
		const deadline = AbortSignal.timeout(timeout)
		// Raced too: not every fetch or body gives up when its signal aborts
		const expired = new Promise<never>((_, reject) =>
			deadline.addEventListener('abort', () => reject(deadline.reason)),
		)
		expired.catch(() => {})
		const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
		const response = await Promise.race([options.fetch(input, { ...init, signal }), expired])
		const budget = options.readBudget(response.headers)
		if (budget) {
			warnUnit(options.name, budget.resetAt)
			// The caller has nothing to wait for: `acquire` has counted this call already
			waitUntil(report(budget))
		}
		if (response.body) {
			await Promise.race([response.clone().arrayBuffer(), expired])
		}
		return response
	}
}
