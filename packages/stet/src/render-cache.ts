import { collector, loadContext } from './context.ts'
import { refuseStaticElement } from './static-element.ts'

/** The render of a cached page, or `undefined` where there is none. */
function cachedRender(caller: string) {
	if (loadContext.getStore()) {
		throw new Error(
			`${caller}() cannot be called inside a load, as it would do nothing there. Call it in the component, or let load throw`,
		)
	}
	refuseStaticElement(`${caller}()`)
	return collector.getStore()
}

/**
 * Keeps this render out of the cache, such as built-in content shown because the
 * source was too slow. On a refresh the page that is cached stays, and visitors
 * get that page, until its `stale-while-revalidate` and `stale-if-error` are over.
 *
 * Does nothing in `waku dev`, in a page without a policy, and in a static page,
 * which keeps what it was built with. Throws inside a `load` and in a static
 * layout, root or slice.
 */
export function noStore() {
	const current = cachedRender('noStore')
	if (current) {
		current.noStore = true
	}
}

/**
 * Caches this page at most this many seconds, without stale-while-revalidate.
 * Never longer than its policy allows. Of several calls the shortest wins, and
 * `noStore()` wins over all. Parts of a second are dropped.
 *
 * On a refresh this render replaces the cached page, so it is for content that
 * is right but short-lived. For content that stands in for the real page, use
 * `noStore()`.
 *
 * `stale-if-error` is not shortened: when a later render fails, this one
 * may be served that long. Where it may never outlive its time, such as a
 * countdown, give the policy `staleIfError: 0`.
 *
 * Does nothing in `waku dev`, in a page without a policy, and in a static page,
 * which keeps what it was built with. Throws inside a `load` and in a static
 * layout, root or slice.
 */
export function cacheFor(seconds: number) {
	const current = cachedRender('cacheFor')
	if (!Number.isFinite(seconds) || seconds < 1) {
		throw new Error(
			`cacheFor() takes a number of seconds, at least 1, not ${String(seconds)}. To not cache at all, call noStore()`,
		)
	}
	if (current) {
		current.cacheFor = Math.min(current.cacheFor ?? Infinity, Math.floor(seconds))
	}
}
