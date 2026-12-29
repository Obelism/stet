import { describe, expect, it, vi } from 'vitest'
import { reportBudget, takeFromBudget, type BudgetState } from '../src/budget.ts'
import { createSourceFetch, SourceBudgetError } from '../src/rate-limiter.ts'
import { deserialize, serialize, serializeArgs } from '../src/serialize.ts'
import { verifySignature } from '../src/signature.ts'
import { chunkTags } from '../src/tags.ts'
import { env } from './cloudflare-workers.ts'

describe('serialization', () => {
	it('gives equal arguments equal strings', () => {
		expect(serializeArgs({ a: 1, b: { c: 2, d: 3 }, e: undefined })).toBe(
			serializeArgs({ b: { d: 3, c: 2 }, a: 1 }),
		)
		expect(serializeArgs(new Set([2, 1]))).toBe(serializeArgs(new Set([1, 2])))
		expect(
			serializeArgs(
				new Map([
					['b', 1],
					['a', 2],
				]),
			),
		).toBe(
			serializeArgs(
				new Map([
					['a', 2],
					['b', 1],
				]),
			),
		)
		expect(serializeArgs({ a: 1 })).not.toBe(serializeArgs({ a: '1' }))
	})
	it('keeps dates, maps and sets', () => {
		const value = { at: new Date(0), map: new Map([['a', 1]]), set: new Set([1]) }
		expect(deserialize(serialize(value))).toEqual(value)
	})
	it('refuses functions and class instances', () => {
		class Money {}
		expect(() => serialize({ go: () => 1 })).toThrow(/function/i)
		expect(() => serialize(new Money())).toThrow(/POJO/)
		expect(() => serializeArgs({ price: new Money() })).toThrow('instance of Money')
	})
})

describe('budget', () => {
	const state: BudgetState = { limit: 10, remaining: 5, resetAt: 1000 }

	it.each([
		['refresh', true],
		['miss', true],
		['direct', true],
	] as const)('with half left, allows %s: %s', (priority, allowed) => {
		expect(takeFromBudget(state, priority, 0).allowed).toBe(allowed)
	})
	it('keeps the last fifth from a refresh', () => {
		const low = { ...state, remaining: 2 }
		expect(takeFromBudget(low, 'refresh', 0).allowed).toBe(false)
		expect(takeFromBudget(low, 'miss', 0).allowed).toBe(true)
	})
	it('only lets a direct call use the last tenth', () => {
		const last = { ...state, remaining: 1 }
		expect(takeFromBudget(last, 'miss', 0).allowed).toBe(false)
		expect(takeFromBudget(last, 'direct', 0).state?.remaining).toBe(0)
		expect(takeFromBudget({ ...state, remaining: 0 }, 'direct', 0).allowed).toBe(false)
	})
	it('refills at the reset', () => {
		expect(takeFromBudget({ ...state, remaining: 0 }, 'refresh', 1000).state?.remaining).toBe(9)
	})
	it('allows everything before the source has reported', () => {
		expect(takeFromBudget(undefined, 'refresh', 0).allowed).toBe(true)
	})
	it('takes the lowest count within a window and replaces an old one', () => {
		expect(reportBudget(state, { ...state, remaining: 8 }).remaining).toBe(5)
		expect(reportBudget(state, { ...state, remaining: 2 }).remaining).toBe(2)
		expect(reportBudget(state, { ...state, remaining: 8, resetAt: 90_000 }).remaining).toBe(8)
		expect(reportBudget(state, { ...state, limit: 20, remaining: 20 }).remaining).toBe(20)
	})
})

describe('createSourceFetch', () => {
	const source = vi.fn(async () => new Response('ok'))
	const sourceFetch = createSourceFetch({ name: 'x', fetch: source, readBudget: () => null })
	const limiter = (acquire: () => Promise<unknown>) => {
		env.RATE_LIMITER = { getByName: () => ({ acquire, report: async () => {} }) }
	}

	it('fails open when the limiter is down', async () => {
		limiter(async () => {
			throw new Error('down')
		})
		await expect(sourceFetch('https://x')).resolves.toBeInstanceOf(Response)
	})
	it('retries a visitor miss once, a refresh never', async () => {
		source.mockClear()
		const denied = vi.fn(async () => ({ allowed: false, retryAt: 0 }))
		limiter(denied)
		await expect(sourceFetch('https://x', {}, { priority: 'refresh' })).rejects.toThrow(
			SourceBudgetError,
		)
		expect(denied).toHaveBeenCalledTimes(1)
		await expect(sourceFetch('https://x', {}, { priority: 'miss' })).rejects.toThrow(
			SourceBudgetError,
		)
		expect(denied).toHaveBeenCalledTimes(3)
		expect(source).not.toHaveBeenCalled()
	})
})

describe('createSourceFetch timeout', () => {
	const quick = (fetch: () => Promise<Response>) => {
		env.RATE_LIMITER = {
			getByName: () => ({ acquire: async () => ({ allowed: true }), report: async () => {} }),
		}
		return createSourceFetch({ name: 'x', fetch, readBudget: () => null, timeout: 20 })
	}

	it('gives up on a source that does not answer', async () => {
		const sourceFetch = quick(() => new Promise<Response>(() => {}))
		await expect(sourceFetch('https://x')).rejects.toThrow(/timeout/i)
	})
	it('gives up on a body that never ends', async () => {
		const sourceFetch = quick(async () => new Response(new ReadableStream()))
		await expect(sourceFetch('https://x')).rejects.toThrow(/timeout/i)
	})
	it('hands over the whole body in time', async () => {
		const sourceFetch = quick(async () => new Response('ok', { status: 201 }))
		const response = await sourceFetch('https://x')
		expect([response.status, await response.text()]).toEqual([201, 'ok'])
	})
})

describe('verifySignature', () => {
	const body = new TextEncoder().encode('{"handle":"tee"}').buffer
	const sign = async (secret: string) => {
		const key = await crypto.subtle.importKey(
			'raw',
			new TextEncoder().encode(secret),
			{ name: 'HMAC', hash: 'SHA-256' },
			false,
			['sign'],
		)
		const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, body))
		return btoa(String.fromCharCode(...signature))
	}

	it('accepts only the right secret over the same body', async () => {
		const signature = await sign('secret')
		expect(await verifySignature('secret', body, signature)).toBe(true)
		expect(await verifySignature('other', body, signature)).toBe(false)
		expect(await verifySignature('secret', new ArrayBuffer(1), signature)).toBe(false)
		expect(await verifySignature('secret', body, null)).toBe(false)
		expect(await verifySignature('secret', body, '%%%')).toBe(false)
		expect(await verifySignature('', body, signature)).toBe(false)
	})
})

describe('chunkTags', () => {
	it('splits to the most a purge accepts', () => {
		const chunks = chunkTags(Array.from({ length: 201 }, (_, i) => `t${i}`))
		expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 1])
	})
})
