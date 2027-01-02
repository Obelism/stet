import type { Store } from '../src/rows.ts'

export function memoryStore() {
	const entries = new Map<string, unknown>()
	const store: Store = {
		get: (key) => structuredClone(entries.get(key)) as never,
		put: (key, value) => void entries.set(key, structuredClone(value)),
		delete: (key) => void entries.delete(key),
		list: ({ prefix }) =>
			[...entries].filter(([key]) => key.startsWith(prefix)) as [string, never][],
	}
	return { entries, store }
}

/** Writes to the storage of an object that sleeps, so it reads them when it wakes. */
export const asleep = (store: Store, object: object): Store => ({
	...store,
	put(key, value) {
		store.put(key, value)
		Object.assign(object, { loaded: undefined })
	},
	delete(key) {
		store.delete(key)
		Object.assign(object, { loaded: undefined })
	},
})
