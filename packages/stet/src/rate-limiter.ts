import { DurableObject } from 'cloudflare:workers'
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

export class SourceBudgetError extends Error {
	override name = 'SourceBudgetError'
}

const failOpen = (name: string, error: unknown) =>
	console.warn({ message: 'rate limiter unavailable', source: name, error: String(error) })

export function createSourceFetch(options: {
	name: string
	fetch: (input: string, init?: RequestInit) => Promise<Response>
	readBudget: (headers: Headers) => Budget | null
	/** Milliseconds for the whole response, body included. */
	timeout?: number
}) {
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
			try {
				await limiter().report(budget)
			} catch (error) {
				failOpen(options.name, error)
			}
		}
		if (response.body) {
			await Promise.race([response.clone().arrayBuffer(), expired])
		}
		return response
	}
}
