import { describe, expect, it } from 'vitest'
import { decidePageHeaders, withoutVaryOnEtags, type RenderOutcome } from '../src/page-headers.ts'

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
	it('gives degraded data a short life without stale-while-revalidate', () => {
		expect(edge({ degraded: true })).toBe('public, max-age=15, stale-if-error=86400')
	})
	it.each<[string, Partial<RenderOutcome>]>([
		['a 500', { status: 500 }],
		['a redirect', { status: 307 }],
		['a cookie', { hasSetCookie: true }],
		['a render error', { renderError: true }],
		['another version', { versionMatches: false }],
		['an invalid tag', { tags: ['has space'] }],
		['too many tags', { tags: Array.from({ length: 1001 }, (_, i) => `t${i}`) }],
	])('does not cache %s', (_, patch) => {
		expect(decidePageHeaders({ ...good, ...patch }, policy)).toEqual({
			'Cache-Control': 'private, no-store',
		})
	})
	it('removes only the etags from Vary', () => {
		expect(withoutVaryOnEtags('X-Waku-Etags')).toBe('')
		expect(withoutVaryOnEtags('Accept-Encoding, x-waku-etags')).toBe('Accept-Encoding')
	})
})
