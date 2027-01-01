import type { ImageOptions } from './image-route.ts'
import type { PagePolicies } from './routes.ts'
import type { PurgeBudget } from './schedule.ts'

/** A response answers the request. Headers are added to the response, after the cache. */
export type GatewayResult = Response | { responseHeaders?: Headers } | undefined | void

/** What the Worker does at run time. The default export of `src/stet.ts`. */
export type StetOptions = {
	/**
	 * Cache policies by path, for the pages that don't export a `pageCache` of
	 * their own.
	 */
	pages?: PagePolicies
	/**
	 * Which requests skip the cache: draft mode, previews, signed-in visitors. The
	 * request reaches the app as it came and the answer is not stored.
	 *
	 * A function, or lists: a request skips the cache when it has a cookie with
	 * one of these names, or its `Accept` names one of these media types with a q
	 * above 0. Names match exactly, wildcards never do. Types that browsers ask every
	 * page with, such as `text/html`, are refused. For both lists and code, write the
	 * function.
	 */
	bypass?: ((request: Request) => boolean) | { cookies?: string[]; accept?: string[] }
	/**
	 * Runs for every request that reaches the Worker, before the cache. Read the
	 * body only when answering.
	 */
	onRequest?: (request: Request, ctx: ExecutionContext) => GatewayResult | Promise<GatewayResult>
	/**
	 * How many purge and invalidate calls this app may make: `capacity` at once,
	 * then `refillPerMinute`. Cloudflare allows 5 a minute with a burst of 25 for
	 * the whole account, so when more apps or other Workers purge, divide it: all
	 * capacities together at most 25, all refills at most 5. Two apps with the
	 * default fit. A flush takes 2 calls, so `capacity` is at least 2.
	 *
	 * @default { capacity: 12, refillPerMinute: 2.5 }
	 */
	purgeBudget?: PurgeBudget
	/**
	 * Seconds after a change in which the source may still answer with the old
	 * value. What is read then is only cached briefly. At least 10. `false` when
	 * the source never answers old after a change.
	 *
	 * @default 30
	 */
	settle?: number | false
	/** Says in an `X-Data-Reads` header what a page that may be old was built from. @default false */
	debugDataReads?: boolean
	/** Serves `/_image` for the `Image` component, from these sources only. */
	images?: ImageOptions
}

/** Types the options in `src/stet.ts`. */
export const defineStet = (options: StetOptions): StetOptions => options
