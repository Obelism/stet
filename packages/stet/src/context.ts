import { AsyncLocalStorage } from 'node:async_hooks'
import type { Priority } from './budget.ts'

export type Collector = {
	tags: Set<string>
	degraded: boolean
	settling: boolean
	/** Data was read without the revalidator. */
	unknown: boolean
	removed: boolean
	renderError: boolean
	noStore: boolean
	/** The shortest `cacheFor()` of the render. */
	cacheFor?: number
	/** What each data read of the render answered. */
	reads: string[]
	/** Status of a `notFound` or redirect. `none`: there was none. Unset: no render was seen. */
	intent?: number | 'unresolved' | 'none'
}

export const createCollector = (): Collector => ({
	tags: new Set(),
	degraded: false,
	settling: false,
	unknown: false,
	removed: false,
	renderError: false,
	noStore: false,
	reads: [],
})

export const collector = new AsyncLocalStorage<Collector>()

/** A change the visitor saved, whose tags are lowercase. `null`: all data. */
export type Fresh = { changedAt: number; tags: Set<string> | null }

export type RequestState = {
	method: string
	/** Runs a function as from before the app got the request. */
	outside: <Result>(run: () => Result) => Result
	/** The response is on its way, so no cookie can be added. */
	answered?: boolean
	/** Reads of these tags go to the source. */
	fresh?: Fresh
	saved?: boolean
	/** Raised by `updateTags`: what was read before it is read again. */
	revision: number
	/** A failed fresh read was logged. */
	warned?: boolean
}

export const requestState = new AsyncLocalStorage<RequestState>()

export const loadContext = new AsyncLocalStorage<{ priority: Priority }>()
