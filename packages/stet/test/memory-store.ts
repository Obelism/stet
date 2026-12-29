import type { Store } from '../src/revalidation.ts'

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
