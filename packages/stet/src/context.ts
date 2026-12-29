import { AsyncLocalStorage } from 'node:async_hooks'
import type { Priority } from './budget.ts'

export type Collector = {
	tags: Set<string>
	degraded: boolean
	settling: boolean
	removed: boolean
	renderError: boolean
	/** What each data read of the render answered. */
	reads: string[]
}

export const createCollector = (): Collector => ({
	tags: new Set(),
	degraded: false,
	settling: false,
	removed: false,
	renderError: false,
	reads: [],
})

export const collector = new AsyncLocalStorage<Collector>()

export const loadContext = new AsyncLocalStorage<{ priority: Priority }>()
