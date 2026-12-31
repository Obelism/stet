import type { PagePolicy } from './routes.ts'
import { tagsFit } from './tags.ts'

const NOT_FOUND_MAX_AGE = 60
const DEGRADED_MAX_AGE = 15
// Enough for a burst to collapse into one render
const SETTLING_MAX_AGE = 1
// With the 10 seconds of its data, what it shows is at most 15 seconds behind
const UNKNOWN_MAX_AGE = 5
const STALE_IF_ERROR = 86_400

export type RenderOutcome = {
	status: number | 'unresolved'
	hasSetCookie: boolean
	/** The app's own headers say `private` or `no-store`. */
	markedPrivate?: boolean
	renderError: boolean
	versionMatches: boolean
	tags: string[]
	degraded: boolean
	/** Its data changed recently, and is itself cached briefly. */
	settling?: boolean
	/** The revalidator could not say whether it may be old. */
	unknown?: boolean
	/** Something it shows was removed lately. */
	removed?: boolean
	noStore?: boolean
	cacheFor?: number
}

/** Why a render is not cached. `expected`: the app or a rollout means it so. */
export function whyNotCached(outcome: RenderOutcome) {
	const { status, tags } = outcome
	const redirect = typeof status === 'number' && status >= 300 && status < 400
	const checks: [applies: unknown, reason: string, expected: boolean][] = [
		[status === 'unresolved', 'unknown outcome of a navigation', false],
		[typeof status === 'number' && status !== 200 && status !== 404, `status ${status}`, redirect],
		[outcome.hasSetCookie, 'Set-Cookie', false],
		// Waku marks its redirects itself
		[outcome.markedPrivate && !redirect, 'private or no-store set by the app', true],
		[outcome.renderError, 'render error', false],
		[outcome.noStore, 'noStore()', true],
		[!outcome.versionMatches, 'another deployment version', true],
		[!tagsFit(tags), 'too many or invalid tags', false],
	]
	const found = checks.filter(([applies]) => applies)
	if (found.length) {
		return {
			reason: found.map(([, reason]) => reason).join(', '),
			expected: found.every(([, , expected]) => expected),
		}
	}
}

export function decidePageHeaders(
	outcome: RenderOutcome,
	policy: PagePolicy,
): Record<string, string> {
	const { status, tags } = outcome
	if (whyNotCached(outcome)) {
		return { 'Cache-Control': 'private, no-store' }
	}

	let maxAge = policy.maxAge
	let swr = policy.swr
	let staleIfError = policy.staleIfError ?? STALE_IF_ERROR
	if (status === 404) {
		maxAge = Math.min(maxAge, NOT_FOUND_MAX_AGE)
		swr = 0
		staleIfError = 0
	}
	// A degraded render may call the source again, so it stays longer
	const brief = outcome.degraded
		? DEGRADED_MAX_AGE
		: outcome.settling
			? SETTLING_MAX_AGE
			: outcome.unknown && UNKNOWN_MAX_AGE
	if (brief) {
		maxAge = Math.min(maxAge, brief)
		swr = 0
	}
	if (outcome.cacheFor !== undefined) {
		maxAge = Math.min(maxAge, outcome.cacheFor)
		swr = 0
	}

	if (outcome.removed) {
		staleIfError = 0
	}

	const edge = ['public', `max-age=${maxAge}`]
	if (swr) {
		edge.push(`stale-while-revalidate=${swr}`)
	}
	// Always said: without it a stale page is served on errors without limit
	edge.push(`stale-if-error=${staleIfError}`)
	return {
		'Cloudflare-CDN-Cache-Control': edge.join(', '),
		'Cache-Control': 'public, max-age=0, must-revalidate',
		...(tags.length && { 'Cache-Tag': tags.join(',') }),
	}
}

const CACHE_CONTROLS = ['Cache-Control', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control']

export function isMarkedPrivate(headers: Headers) {
	return CACHE_CONTROLS.flatMap((name) => headers.get(name)?.split(/[,;]/) ?? []).some(
		(directive) => /^\s*(?:private|no-store)\s*(?:=|$)/i.test(directive),
	)
}

export function withoutVaryOnEtags(vary: string | null) {
	return (vary ?? '')
		.split(',')
		.map((name) => name.trim())
		.filter((name) => name && name.toLowerCase() !== 'x-waku-etags')
		.join(', ')
}
