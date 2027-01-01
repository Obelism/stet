import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	enqueueRevalidation,
	heldAnswer,
	isPurged,
	repurge,
	settling,
	signingKey,
} from '../src/revalidator.ts'
import { withFreshness } from '../src/update-tags.ts'
import { env } from './cloudflare-workers.ts'

vi.mock(import('../src/env.ts'), async (original) => ({
	...(await original()),
	isUncachedRuntime: () => false,
}))

let answers: Promise<unknown>
let lose: (error: Error) => void
const ask = () => answers

const late = 'Error: Revalidator did not answer within 3000 ms'

beforeEach(() => {
	vi.useFakeTimers()
	answers = new Promise((_, reject) => (lose = reject))
	const object = {
		changes: ask,
		purged: ask,
		held: ask,
		signingKey: ask,
		enqueue: ask,
		repurge: ask,
	}
	env.REVALIDATOR = { getByName: () => object }
	vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
})

/** What it answers, once it does. */
function watch(answer: Promise<unknown>) {
	const seen: { value?: unknown; error?: string; done: boolean } = { done: false }
	answer.then(
		(value) => Object.assign(seen, { value, done: true }),
		(error) => Object.assign(seen, { error: String(error), done: true }),
	)
	return seen
}

describe('a revalidator that does not answer', () => {
	it.each([
		[
			'settling',
			() => settling(['t']),
			{ window: { resetAt: 0, unavailable: true }, removedAt: 0 },
			'revalidator unavailable, treated as settling',
		],
		['isPurged', () => isPurged(['t'], 0), false, 'revalidator unavailable, reads stay fresh'],
		['heldAnswer', () => heldAnswer('k', 0), undefined, 'held answer unavailable'],
	])('%s gives up after 3 seconds', async (_, read, expected, message) => {
		const seen = watch(read())
		await vi.advanceTimersByTimeAsync(2999)
		expect(seen.done).toBe(false)
		await vi.advanceTimersByTimeAsync(1)
		expect(seen).toEqual({ done: true, value: expected })
		expect(console.error).toHaveBeenCalledWith({ message, error: late })
		expect(vi.getTimerCount()).toBe(0)
		// Nothing is left unhandled when the abandoned call fails after all
		lose(new Error('lost'))
		await vi.advanceTimersByTimeAsync(0)
	})

	it('signingKey gives up after 3 seconds', async () => {
		const seen = watch(signingKey())
		await vi.advanceTimersByTimeAsync(3000)
		expect(seen).toEqual({ done: true, error: late })
	})

	it('does not hold up a request with a cookie of updateTags', async () => {
		const request = new Request('https://h/a', {
			headers: { Cookie: '__Host-stet-fresh-1=e30.AAAA' + 'A'.repeat(39) + '=' },
		})
		const seen = watch(withFreshness(request, async () => new Response('page')))
		await vi.advanceTimersByTimeAsync(3000)
		expect(seen.done).toBe(true)
		expect(await (seen.value as Response).text()).toBe('page')
		expect(vi.getTimerCount()).toBe(0)
	})

	it('clears the timer of an answer in time', async () => {
		answers = Promise.resolve(true)
		expect(await isPurged(['t'], 0)).toBe(true)
		expect(vi.getTimerCount()).toBe(0)
	})

	it.each([
		['enqueue', () => enqueueRevalidation(['t'])],
		['repurge', () => repurge(['t'])],
	])('is waited for by %s, which may have happened', async (_, write) => {
		const seen = watch(write())
		await vi.advanceTimersByTimeAsync(60_000)
		expect(seen.done).toBe(false)
		expect(console.error).not.toHaveBeenCalled()
	})
})
