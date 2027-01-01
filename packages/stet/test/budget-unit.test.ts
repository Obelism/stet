import { describe, expect, it, vi } from 'vitest'
import { createSourceFetch } from '../src/rate-limiter.ts'
import { env } from './cloudflare-workers.ts'

const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
const report = vi.fn(async () => {})
env.RATE_LIMITER = {
	getByName: () => ({ acquire: async () => ({ allowed: true, retryAt: 0 }), report }),
}

const call = (name: string, resetAt: number) =>
	createSourceFetch({
		name,
		fetch: async () => new Response('ok'),
		readBudget: () => ({ limit: 10, remaining: 5, resetAt }),
	})('https://source.example')

describe('the unit of resetAt', () => {
	it.each([
		['seconds since 1970', 1_800_000_000],
		['seconds until the reset', 30],
	])('is warned about once per source when it is %s', async (name, resetAt) => {
		warned.mockClear()
		await call(name, resetAt)
		await call(name, resetAt)
		expect(warned.mock.calls).toEqual([
			[{ message: expect.stringContaining('milliseconds'), source: name, resetAt }],
		])
		expect(report).toHaveBeenCalledWith({ limit: 10, remaining: 5, resetAt })
	})
	it.each([
		['milliseconds', Date.now()],
		['not a number', Number.NaN],
	])('is not warned about for %s', async (name, resetAt) => {
		warned.mockClear()
		await call(name, resetAt)
		expect(warned).not.toHaveBeenCalled()
	})
})
