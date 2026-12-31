import { describe, expect, it } from 'vitest'
import {
	decidePageHeaders,
	isMarkedPrivate,
	whyNotCached,
	withoutVaryOnEtags,
	type RenderOutcome,
} from '../src/page-headers.ts'

const good: RenderOutcome = {
	status: 200,
	hasSetCookie: false,
	renderError: false,
	versionMatches: true,
	tags: ['product:a'],
	degraded: false,
}
const policy = { maxAge: 300, swr: 600 }
const edge = (patch: Partial<RenderOutcome>) =>
	decidePageHeaders({ ...good, ...patch }, policy)['Cloudflare-CDN-Cache-Control']

describe('decidePageHeaders', () => {
	it('caches a good render at the edge only', () => {
		expect(decidePageHeaders(good, policy)).toEqual({
			'Cloudflare-CDN-Cache-Control':
				'public, max-age=300, stale-while-revalidate=600, stale-if-error=86400',
			'Cache-Control': 'public, max-age=0, must-revalidate',
			'Cache-Tag': 'product:a',
		})
	})
	it('gives a 404 at most a minute', () => {
		expect(edge({ status: 404 })).toBe('public, max-age=60, stale-if-error=0')
	})
	// Without the directive Cloudflare serves the old page on errors without limit
	it.each<[string, Partial<RenderOutcome>, number?]>([
		['a removal', { removed: true }],
		['a policy of 0', {}, 0],
	])('says that nothing is served on errors, after %s', (_, patch, staleIfError) => {
		expect(
			decidePageHeaders({ ...good, ...patch }, { ...policy, staleIfError })[
				'Cloudflare-CDN-Cache-Control'
			],
		).toBe('public, max-age=300, stale-while-revalidate=600, stale-if-error=0')
	})
	it('keeps what the revalidator can not tell about for 5 seconds, or less', () => {
		expect(edge({ unknown: true })).toBe('public, max-age=5, stale-if-error=86400')
		expect(edge({ unknown: true, cacheFor: 3 })).toBe('public, max-age=3, stale-if-error=86400')
		expect(edge({ unknown: true, settling: true })).toBe('public, max-age=1, stale-if-error=86400')
		expect(
			decidePageHeaders({ ...good, unknown: true }, { maxAge: 2, swr: 60 })[
				'Cloudflare-CDN-Cache-Control'
			],
		).toBe('public, max-age=2, stale-if-error=86400')
	})

	it('gives degraded data a short life without stale-while-revalidate', () => {
		expect(edge({ degraded: true })).toBe('public, max-age=15, stale-if-error=86400')
	})
	it.each<[string, Partial<RenderOutcome>]>([
		['a 500', { status: 500 }],
		['a redirect', { status: 307 }],
		['a cookie', { hasSetCookie: true }],
		['an answer the app says is private', { markedPrivate: true }],
		['a render error', { renderError: true }],
		['another version', { versionMatches: false }],
		['an invalid tag', { tags: ['has space'] }],
		['too many tags', { tags: Array.from({ length: 1001 }, (_, i) => `t${i}`) }],
	])('does not cache %s', (_, patch) => {
		expect(decidePageHeaders({ ...good, ...patch }, policy)).toEqual({
			'Cache-Control': 'private, no-store',
		})
	})
	it('does not cache what says noStore()', () => {
		expect(decidePageHeaders({ ...good, noStore: true, cacheFor: 30 }, policy)).toEqual({
			'Cache-Control': 'private, no-store',
		})
	})
	it.each<[string, Partial<RenderOutcome>, string]>([
		['less than the policy', { cacheFor: 30 }, 'max-age=30, stale-if-error=86400'],
		['more than the policy', { cacheFor: 900 }, 'max-age=300, stale-if-error=86400'],
		['more than a 404 gets', { status: 404, cacheFor: 90 }, 'max-age=60, stale-if-error=0'],
		['less than a 404 gets', { status: 404, cacheFor: 5 }, 'max-age=5, stale-if-error=0'],
		[
			'more than degraded gets',
			{ degraded: true, cacheFor: 30 },
			'max-age=15, stale-if-error=86400',
		],
		['less than degraded gets', { degraded: true, cacheFor: 5 }, 'max-age=5, stale-if-error=86400'],
		[
			'more than settling gets',
			{ settling: true, cacheFor: 30 },
			'max-age=1, stale-if-error=86400',
		],
		['after a removal', { removed: true, cacheFor: 30 }, 'max-age=30, stale-if-error=0'],
	])('takes cacheFor() %s', (_, patch, expected) => {
		expect(edge(patch)).toBe(`public, ${expected}`)
	})
	it('removes only the etags from Vary', () => {
		expect(withoutVaryOnEtags('X-Waku-Etags')).toBe('')
		expect(withoutVaryOnEtags('Accept-Encoding, x-waku-etags')).toBe('Accept-Encoding')
	})
})

describe('isMarkedPrivate', () => {
	it.each([
		'private',
		'no-store',
		'PRIVATE',
		'max-age=0, No-Store',
		'private="x-foo"',
		'private="x-foo, x-bar", max-age=60',
		'public,private',
		'private; max-age=0',
	])('sees %s', (value) => {
		expect(isMarkedPrivate(new Headers({ 'Cache-Control': value }))).toBe(true)
	})

	it.each(['CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control'])('reads %s', (name) => {
		const headers = { 'Cache-Control': 'public, max-age=60', [name]: 'no-store' }
		expect(isMarkedPrivate(new Headers(headers))).toBe(true)
	})

	it.each([
		'',
		'public, max-age=60',
		'no-cache',
		'x-no-store',
		'no-store-x',
		'privately',
		'community="private"',
	])('ignores %s', (value) => {
		expect(isMarkedPrivate(new Headers({ 'Cache-Control': value }))).toBe(false)
	})
})

describe('whyNotCached', () => {
	it.each<[Partial<RenderOutcome>, string, boolean]>([
		[{ status: 500 }, 'status 500', false],
		[{ status: 'unresolved' }, 'unknown outcome of a navigation', false],
		[{ status: 307 }, 'status 307', true],
		[{ hasSetCookie: true }, 'Set-Cookie', false],
		[{ markedPrivate: true }, 'private or no-store set by the app', true],
		[{ status: 307, markedPrivate: true }, 'status 307', true],
		[{ renderError: true }, 'render error', false],
		[{ noStore: true }, 'noStore()', true],
		[{ versionMatches: false }, 'another deployment version', true],
		[{ tags: ['a b'] }, 'too many or invalid tags', false],
		[{ noStore: true, hasSetCookie: true }, 'Set-Cookie, noStore()', false],
	])('says why %o is not cached', (patch, reason, expected) => {
		expect(whyNotCached({ ...good, ...patch })).toEqual({ reason, expected })
		expect(edge(patch)).toBeUndefined()
	})

	it.each([200, 404])('has no reason against a good %s', (status) => {
		expect(whyNotCached({ ...good, status })).toBeUndefined()
	})
})
