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
export function asleep(store: Store, object: object): Store {
	const sleep = () => {
		if (!('loaded' in object)) {
			throw new Error('The object keeps its rows under another name')
		}
		object.loaded = undefined
	}
	return {
		...store,
		put(key, value) {
			store.put(key, value)
			sleep()
		},
		delete(key) {
			store.delete(key)
			sleep()
		},
	}
}
