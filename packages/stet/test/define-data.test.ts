import { describe, expect, it, vi } from 'vitest'
import { defineData } from '../src/define-data.ts'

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
		await expect(read(undefined)).rejects.toThrow(/function/i)
	})
})
