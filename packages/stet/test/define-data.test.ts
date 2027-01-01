import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineData } from '../src/define-data.ts'

const runtime = vi.hoisted(() => ({ dev: true }))
vi.mock(import('../src/env.ts'), async (original) => ({
	...(await original()),
	isDev: () => runtime.dev,
}))

const base = { maxAge: 1, tags: () => [] }

// Vitest sets DEV, so these call load directly, as `waku dev` does
describe('defineData', () => {
	it('refuses a second definition with the same name', () => {
		defineData({ ...base, name: 'twice', load: async () => 1 })
		expect(() => defineData({ ...base, name: 'twice', load: async () => 2 })).toThrow('twice')
	})
	it('reads without an argument as with undefined', async () => {
		const load = vi.fn(async (_?: undefined) => 1)
		const read = defineData({ ...base, name: 'bare', load })
		expect(await read()).toBe(1)
		expect(load).toHaveBeenCalledWith(undefined)
	})
	it('refuses to be called inside a load', async () => {
		const inner = defineData({ ...base, name: 'inner', load: async () => 1 })
		const outer = defineData({ ...base, name: 'outer', load: () => inner(undefined) })
		await expect(outer(undefined)).rejects.toThrow('inside a load')
	})
	it('refuses a result that would not survive the cache', async () => {
		const read = defineData({ ...base, name: 'fn', load: async () => ({ go: () => 1 }) })
		await expect(read(undefined)).rejects.toThrow('Data "fn": its result holds a function at .go')
	})
})

describe('a tag with a missing value in waku dev', () => {
	const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
	beforeEach(() => warned.mockClear())
	afterEach(() => {
		runtime.dev = true
	})

	const read = (name: string, tag: string) =>
		defineData<number, number>({ name, maxAge: 300, tags: () => [tag], load: async () => 1 })

	it.each(['undefined', 'product:undefined', 'product-null', 'shop/NaN', 'page:[object Object]'])(
		'warns once about %s, naming the data and the tag',
		async (tag) => {
			const load = read(`broken ${tag}`, tag)
			await load(1)
			await load(2)
			expect(warned).toHaveBeenCalledTimes(1)
			expect(warned.mock.calls[0]![0]).toContain(
				`Data "broken ${tag}" has the tag "${tag.replace(' ', '%20')}"`,
			)
		},
	)

	it.each([
		'undefined-behaviour-guide',
		'null:product',
		'product:nullable',
		'product:annull',
		'blog/NaNo',
		'product:Null',
	])('says nothing about %s', async (tag) => {
		await read(`fine ${tag}`, tag)(1)
		expect(warned).not.toHaveBeenCalled()
	})

	it('says nothing in the build', async () => {
		runtime.dev = false
		await read('broken-in-build', 'product:undefined')(1)
		expect(warned).not.toHaveBeenCalled()
	})
})

describe('data without a tag in waku dev', () => {
	const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
	beforeEach(() => warned.mockClear())
	afterEach(() => {
		runtime.dev = true
	})

	const read = (name: string, result: unknown, options: object = {}) =>
		defineData<{ id: string }, unknown>({
			name,
			maxAge: 300,
			tags: () => [],
			load: async () => result,
			...options,
		})

	it.each<[string, unknown, string]>([
		['missing', null, 'null'],
		['absent', undefined, 'undefined'],
		['nothing', [], 'an empty list'],
	])('warns once for %s, without its arguments', async (name, result, said) => {
		const load = read(name, result)
		await load({ id: 'secret' })
		await load({ id: 'other' })
		expect(warned).toHaveBeenCalledTimes(1)
		expect(warned.mock.calls[0]![0]).toContain(`Data "${name}" answered ${said} with no tags`)
		expect(warned.mock.calls[0]![0]).not.toContain('secret')
	})

	it.each<[string, unknown, object]>([
		['tagged-from-input', null, { tags: (_: unknown, { id }: { id: string }) => [`p:${id}`] }],
		['found', { title: 'x' }, {}],
		['listed', [1], {}],
		['never-cached', null, { maxAge: 0 }],
	])('says nothing for %s', async (name, result, options) => {
		await read(name, result, options)({ id: 'a' })
		expect(warned).not.toHaveBeenCalled()
	})

	it('says nothing in the build', async () => {
		runtime.dev = false
		await read('in-build', null)({ id: 'a' })
		expect(warned).not.toHaveBeenCalled()
	})
})
