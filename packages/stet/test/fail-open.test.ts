import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSourceFetch } from '../src/rate-limiter.ts'
import { env } from './cloudflare-workers.ts'

const fetch = vi.fn(async () => new Response('ok'))
const sourceFetch = createSourceFetch({
	name: 'shop',
	fetch,
	readBudget: () => ({ limit: 10, remaining: 9, resetAt: 0 }),
})

const limiter = (patch: object) => {
	env.RATE_LIMITER = {
		getByName: () => ({
			acquire: async () => ({ allowed: true }),
			report: async () => {},
			...patch,
		}),
	}
}

const lost = () => Promise.reject(new Error('Durable Object is gone'))

describe('createSourceFetch without a rate limiter', () => {
	beforeEach(() => {
		fetch.mockClear()
		vi.spyOn(console, 'warn').mockImplementation(() => {})
	})

	it.each<[string, () => void]>([
		['acquire fails', () => limiter({ acquire: lost })],
		['report fails', () => limiter({ report: lost })],
		['there is no binding', () => (env.RATE_LIMITER = undefined)],
	])('still calls the source when %s', async (_, breakIt) => {
		breakIt()
		const response = await sourceFetch('https://x', undefined, { priority: 'refresh' })
		expect(await response.text()).toBe('ok')
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(console.warn).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'rate limiter unavailable', source: 'shop' }),
		)
	})
})
