import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Revalidator } from '../src/revalidator.ts'
import { Rows, type Store } from '../src/rows.ts'
import { memoryStore } from './memory-store.ts'

describe('the rows of the Revalidator', () => {
	it('are those of an earlier life of the object', () => {
		const { store } = memoryStore()
		const before = new Rows(store)
		before.tag.put('Product:tee', { tag: 'Product:tee', due: 5 })
		before.changed.put('product:tee', 20)
		before.changed.put('product:cap', 10)
		before.put('calls', 3)

		const after = new Rows(store)
		expect([...after.tag.values()]).toEqual([{ tag: 'Product:tee', due: 5 }])
		expect([...after.changed.entries()]).toEqual([
			['product:cap', 10],
			['product:tee', 20],
		])
		expect(after.changed.latest).toBe(20)
		expect(after.get('calls')).toBe(3)
	})

	it('are forgotten oldest first, also in storage', () => {
		const { store, entries } = memoryStore()
		const { changed } = new Rows(store)
		changed.put('a', 1)
		changed.put('b', 2)
		changed.put('a', 3)
		changed.forgetUntil(2)
		expect([...changed.entries()]).toEqual([['a', 3]])
		expect([...entries]).toEqual([['changed:a', 3]])
	})
})

describe('storage that fails halfway', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: 0 })
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('leaves nothing in memory that it does not have', async () => {
		const { store, entries } = memoryStore()
		let full = false
		const kv: Store = {
			...store,
			put(key, value) {
				if (full && key === 'tag:b') {
					throw new Error('full')
				}
				store.put(key, value)
			},
		}
		const transactionSync = (run: () => void) => {
			const saved = [...entries]
			try {
				run()
			} catch (error) {
				entries.clear()
				for (const [key, value] of saved) {
					entries.set(key, value)
				}
				throw error
			}
		}
		const storage = { kv, transactionSync, getAlarm: async () => null, setAlarm: async () => {} }
		const object = new Revalidator({ storage } as never, undefined as never)
		await object.enqueue(['before'])

		full = true
		await expect(object.enqueue(['a', 'b'])).rejects.toThrow('full')
		expect(object.stats().pending).toBe(1)
		expect(object.changes(['a'])).toBeUndefined()
		expect(object.changes(['before'])).toMatchObject({ changedAt: 0 })

		full = false
		await object.enqueue(['a', 'b'])
		expect(object.stats().pending).toBe(3)
	})

	it('restarts the object when its rows can not be read again', async () => {
		const { store } = memoryStore()
		let broken = false
		const kv: Store = {
			...store,
			list(options) {
				if (broken) {
					throw new Error('unreadable')
				}
				return store.list(options)
			},
		}
		const transactionSync = (run: () => void) => {
			run()
			if (broken) {
				throw new Error('full')
			}
		}
		const abort = vi.fn()
		const storage = { kv, transactionSync, getAlarm: async () => null, setAlarm: async () => {} }
		const object = new Revalidator({ storage, abort } as never, undefined as never)
		await object.enqueue(['before'])
		broken = true
		await expect(object.enqueue(['a'])).rejects.toThrow('full')
		expect(abort).toHaveBeenCalledOnce()
	})
})
