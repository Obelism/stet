import { AsyncLocalStorage } from 'node:async_hooks'
import type { Priority } from './budget.ts'

export type Collector = {
	tags: Set<string>
	degraded: boolean
	settling: boolean
	removed: boolean
	renderError: boolean
	noStore: boolean
	/** The shortest `cacheFor()` of the render. */
	cacheFor?: number
	/** What each data read of the render answered. */
	reads: string[]
	/** Status of a `notFound` or redirect in a payload, `none` while there is none. */
	intent?: number | 'unresolved' | 'none'
}

export const createCollector = (): Collector => ({
	tags: new Set(),
	degraded: false,
	settling: false,
	removed: false,
	renderError: false,
	noStore: false,
	reads: [],
})

export const collector = new AsyncLocalStorage<Collector>()

export const loadContext = new AsyncLocalStorage<{ priority: Priority }>()
