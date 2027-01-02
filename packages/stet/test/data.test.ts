import { describe, expect, it, vi } from 'vitest'
import { DevalueError } from 'devalue'
import { reportBudget, takeFromBudget, type BudgetState } from '../src/budget.ts'
import { createSourceFetch, SourceBudgetError } from '../src/rate-limiter.ts'
import { deserialize, serialize, serializeArgs } from '../src/serialize.ts'
import { chunkTags } from '../src/tags.ts'
import { env } from './cloudflare-workers.ts'

describe('serialization', () => {
	it('gives equal arguments equal strings', () => {
		expect(serializeArgs({ a: 1, b: { c: 2, d: 3 }, e: undefined }, 'test')).toBe(
			serializeArgs({ b: { d: 3, c: 2 }, a: 1 }, 'test'),
		)
		expect(serializeArgs(new Set([2, 1]), 'test')).toBe(serializeArgs(new Set([1, 2]), 'test'))
		expect(
			serializeArgs(
				new Map([
					['b', 1],
					['a', 2],
				]),
				'test',
			),
		).toBe(
			serializeArgs(
				new Map([
					['a', 2],
					['b', 1],
				]),
				'test',
			),
		)
		expect(serializeArgs({ a: 1 }, 'test')).not.toBe(serializeArgs({ a: '1' }, 'test'))
	})
	it('keeps dates, maps and sets', () => {
		const value = { at: new Date(0), map: new Map([['a', 1]]), set: new Set([1]) }
		expect(deserialize(serialize(value, 'kept'))).toEqual(value)
	})
	class Money {}

	it.each<[string, unknown, string]>([
		['a function', { price: { format: () => 1 } }, 'holds a function at .price.format'],
		['a class', { list: [new Money()] }, 'holds an instance of Money at .list[0]'],
		['a promise', { price: Promise.resolve(1) }, 'holds a promise at .price'],
		['a symbol', { 'a b': Symbol('hidden') }, 'holds a symbol at […]'],
		['symbol keys', { a: { [Symbol()]: 1 } }, 'holds an object with symbol keys at .a'],
		['a function alone', () => 1, 'is a function'],
	])('refuses %s in a result, saying where', (_, value, said) => {
		expect(() => serialize(value, 'price')).toThrow(
			`Data "price": its result ${said}. Only plain objects, arrays, primitives, Date, Map, Set, RegExp and URL can be stored`,
		)
	})
	it('keeps the error of devalue, without the value it would log', () => {
		let thrown: DevalueError | undefined
		try {
			serialize({ secret: new Money() }, 'price')
		} catch (error) {
			thrown = error as DevalueError
		}
		expect(thrown).toBeInstanceOf(DevalueError)
		expect(thrown!.path).toBe('')
		expect([thrown!.value, thrown!.root]).toEqual([undefined, undefined])
	})
	it.each<[string, unknown, string]>([
		['a function', { filter: { go: () => 1 } }, 'holds a function at .filter.go'],
		['a class', [1, { price: new Money() }], 'holds an instance of Money at [1].price'],
		['a map value', new Map([['k', new Money()]]), 'holds an instance of Money at .get(…)'],
		['a class alone', new Money(), 'is an instance of Money'],
	])('refuses %s in arguments, saying where', (_, value, said) => {
		expect(() => serializeArgs(value, 'price')).toThrow(
			`Data "price": its argument ${said}. Only plain objects, arrays, primitives, Date, Map and Set can be stored`,
		)
	})
	it('refuses circular arguments, saying where', () => {
		const args: Record<string, unknown> = {}
		args.self = args
		expect(() => serializeArgs({ args }, 'loop')).toThrow('a circular reference at .args.self')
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
	it('does not hold up the answer for its report of the budget', async () => {
		const report = vi.fn(() => new Promise<void>(() => {}))
		env.RATE_LIMITER = { getByName: () => ({ acquire: async () => ({ allowed: true }), report }) }
		const budget = { limit: 10, remaining: 9, resetAt: Date.now() }
		const reporting = createSourceFetch({ name: 'x', fetch: source, readBudget: () => budget })
		expect(await (await reporting('https://x')).text()).toBe('ok')
		expect(report).toHaveBeenCalledExactlyOnceWith(budget)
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

describe('chunkTags', () => {
	it('splits to the most a purge accepts', () => {
		const chunks = chunkTags(Array.from({ length: 201 }, (_, i) => `t${i}`))
		expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 1])
	})
})
