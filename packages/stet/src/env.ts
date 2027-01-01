import { env as rawEnv, exports as rawExports } from 'cloudflare:workers'
import type { Budget, Priority } from './budget.ts'
import type { Answer, Proposal } from './hold.ts'
import type { PurgeTarget } from './revalidation.ts'

export type DataProps = { name: string; version: number; args: string; build?: string }
export type AppProps = { version: string; host: string }
export type ImageProps = { format: 'avif' | 'webp' | 'other'; revision: string }

export const DATA_STATE_HEADER = 'X-Data-State'
export const DATA_TAGS_HEADER = 'X-Data-Tags'
/** Something of this data was removed within the settle window. */
export const DATA_REMOVED_HEADER = 'X-Data-Removed'
/** The revalidator could not say whether the data may be old. */
export const DATA_UNKNOWN_HEADER = 'X-Data-Unknown'
/** On every answer of App and Data. A 5xx without it: the entrypoint never ran. */
export const RAN_HEADER = 'X-Entrypoint-Ran'

/** On a refresh that `noStore()` refused. */
export const REFUSED_HEADER = 'X-Refresh-Refused'

export const neverRan = (response: Response) =>
	response.status >= 500 && !response.headers.has(RAN_HEADER)

type Purgeable = {
	fetch(input: Request | string, init?: RequestInit): Promise<Response>
	invalidate(target: PurgeTarget): Promise<void>
	purge(target: PurgeTarget): Promise<void>
}

export type Changes = {
	changedAt?: number
	resetAt: number
	removedAt?: number
	/** Both only for a consistent source, and not from an object of an older version. */
	pending?: boolean
	purgedBy?: number
}

type PackageEnv = {
	VERSION: { id: string }
	DATA_FALLBACK: {
		get(key: string): Promise<string | null>
		put(key: string, value: string, options: { expirationTtl: number }): Promise<void>
		delete(key: string): Promise<void>
	}
	REVALIDATOR: {
		getByName(name: string): {
			enqueue(tags: string[]): Promise<void>
			mark(tags: string[]): Promise<void>
			changes(tags: string[]): Promise<(Changes & { settled?: boolean }) | undefined>
			repurge(tags: string[]): Promise<void>
			purged(tags: string[] | null, changedAt: number): Promise<boolean>
			signingKey(): Promise<Uint8Array<ArrayBuffer>>
			accept(proposal: Proposal): Promise<{ refused?: Answer; changed: boolean; missing?: boolean }>
			held(resetAt: number): Promise<Answer | undefined>
			stats(): Promise<{ calls: number; pending: number }>
		}
	}
	RATE_LIMITER: {
		getByName(name: string): {
			acquire(priority: Priority): Promise<{ allowed: boolean; retryAt: number }>
			report(budget: Budget): Promise<void>
		}
	}
	ASSETS?: { fetch(request: Request): Promise<Response> }
	WAKU_INTERNAL_BUILD_TOKEN?: string
}

type Entrypoints = {
	App(options: { props: AppProps }): Purgeable
	Data(options: { props: DataProps }): Purgeable
	// Only an app that configures images exports it
	Images?(options: { props: ImageProps }): Pick<Purgeable, 'fetch'>
}

// Added to what the app declares, not replacing it, so the compiler checks the step
export const env: PackageEnv = rawEnv as typeof rawEnv & PackageEnv
export const entrypoints: Entrypoints = rawExports as typeof rawExports & Entrypoints

export const isDev = () => !!(import.meta as { env?: { DEV?: boolean } }).env?.DEV

// The build prerender runs in workerd too, without a source or a cache to use
export const isUncachedRuntime = () => isDev() || !!env.WAKU_INTERNAL_BUILD_TOKEN
