import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { collector } from '../src/context.ts'
import { files } from './virtual-pages.ts'
import { createWorker } from '../src/worker.ts'
import { env } from './cloudflare-workers.ts'

files.push('./pages/a.tsx')
const pages = { '/a': { maxAge: 10, swr: 20 } }

// Before createWorker, which wraps console.error
const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})

let render: () => Response
const waku = { fetch: async () => render() }
const { App } = createWorker({ waku, pages, debugDataReads: true })

const call = (headers: Record<string, string> = {}) => {
	const app = new App(undefined as never, undefined as never)
	Object.assign(app, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
	return app.fetch(new Request('https://h/a', { headers }))
}

const page =
	(body: string, status = 200) =>
	() =>
		new Response(body, { status })
const failing = () => {
	console.error('Error during rendering:', new Error('x'))
	return new Response('half a page')
}

beforeAll(() => {
	env.VERSION = { id: 'v' }
})

const asked = vi.fn<(tags: string[]) => Promise<object | undefined>>()
beforeEach(() => {
	asked.mockReset().mockResolvedValue(undefined)
	env.REVALIDATOR = { getByName: () => ({ changes: asked }) }
})

const tagged =
	(patch: { settling?: boolean; degraded?: boolean } = {}) =>
	() => {
		const current = collector.getStore()!
		current.tags.add('product:tee')
		Object.assign(current, patch)
		return new Response('one')
	}
const BRIEFLY = 'public, max-age=10, stale-while-revalidate=20, stale-if-error=86400'

describe('App', () => {
	it('refuses a definition from a module that is first run for a request', async () => {
		const { defineData } = await import('../src/define-data.ts')
		render = page('one')
		await call()
		expect(() =>
			defineData({ name: 'from-a-page', maxAge: 1, tags: () => [], load: async () => 1 }),
		).toThrow('after the Worker started')
	})

	it('tags a cached page with an ETag of its body', async () => {
		render = page('one')
		const first = await call()
		expect(first.headers.get('ETag')).toMatch(/^"[0-9a-f]{64}-[0-9a-f]{8}"$/)
		render = page('two')
		expect((await call()).headers.get('ETag')).not.toBe(first.headers.get('ETag'))
	})

	it('answers 304 to a refresh of an unchanged page, with the headers again', async () => {
		render = page('one')
		const first = await call()
		const etag = first.headers.get('ETag')!
		for (const value of [etag, `W/${etag}`]) {
			const again = await call({ 'If-None-Match': value })
			expect(again.status).toBe(304)
			expect(await again.text()).toBe('')
			expect(again.headers.get('Cloudflare-CDN-Cache-Control')).toBe(
				first.headers.get('Cloudflare-CDN-Cache-Control'),
			)
		}
	})

	it.each([
		['a render error', failing],
		['a 500', page('oops', 500)],
		[
			'a crash',
			() => {
				throw new Error('boom')
			},
		],
	])('fails a refresh that ends in %s, so the good page is kept', async (_, broken) => {
		render = broken
		const response = await call({ 'If-None-Match': '"old"' })
		expect(response.status).toBe(503)
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
	})

	it.each<[string, Record<string, string>]>([
		['a miss', {}],
		['a refresh', { 'If-None-Match': '*' }],
	])('keeps a cookie set on %s out of the cache', async (_, headers) => {
		render = () => new Response('one', { headers: { 'Set-Cookie': 'session=new' } })
		const response = await call(headers)
		expect([response.status, await response.text()]).toEqual([200, 'one'])
		expect(response.headers.getSetCookie()).toEqual(['session=new'])
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBeNull()
		expect(response.headers.get('ETag')).toBeNull()
	})

	it('still shows a broken first render, uncached', async () => {
		render = failing
		const response = await call()
		expect(response.status).toBe(200)
		expect(await response.text()).toBe('half a page')
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(response.headers.get('ETag')).toBeNull()
	})

	it('caches a page briefly when its tags changed during the render', async () => {
		render = tagged()
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toBe(BRIEFLY)
		expect(asked).toHaveBeenLastCalledWith(['product:tee'])
		asked.mockResolvedValue({ changedAt: 1, resetAt: 0 })
		const settling = await call()
		expect(settling.headers.get('Cloudflare-CDN-Cache-Control')).toBe(
			'public, max-age=1, stale-if-error=86400',
		)
		// And back, whole: a 304 would keep the short lifetime
		const etag = settling.headers.get('ETag')!
		asked.mockResolvedValue(undefined)
		const settled = await call({ 'If-None-Match': etag })
		expect(settled.status).toBe(200)
		expect(settled.headers.get('Cloudflare-CDN-Cache-Control')).toBe(BRIEFLY)
	})

	it.each([
		['settling data', { settling: true }, 'max-age=1,'],
		// Its data may not be cached: every render would call the source
		['degraded data', { degraded: true }, 'max-age=10,'],
		['both', { settling: true, degraded: true }, 'max-age=10,'],
	])('keeps a page from %s as long as that allows', async (_, patch, expected) => {
		render = tagged(patch)
		const decided = (await call()).headers.get('Cloudflare-CDN-Cache-Control')
		expect(decided).toContain(expected)
		expect(decided).not.toContain('stale-while-revalidate')
	})

	// A 304 only updates `Cache-Control`: the stored lifetime and tags would stay
	it.each<[string, { settling?: boolean; degraded?: boolean; tag?: string }]>([
		['settling', { settling: true }],
		['degraded', { degraded: true }],
		['tagged otherwise', { tag: 'product:mug' }],
	])('sends the same body whole again once it is %s', async (_, { tag, ...patch }) => {
		render = tagged()
		const etag = (await call()).headers.get('ETag')!
		expect((await call({ 'If-None-Match': etag })).status).toBe(304)

		render = () => {
			if (tag) {
				collector.getStore()!.tags.add(tag)
			}
			return tagged(patch)()
		}
		const next = await call({ 'If-None-Match': etag })
		expect(next.status).toBe(200)
		// And back again
		render = tagged()
		expect((await call({ 'If-None-Match': next.headers.get('ETag')! })).status).toBe(200)
	})

	it('says what a page was built from, only when it may be old', async () => {
		const read = (patch: { settling?: boolean }) => () => {
			const current = collector.getStore()!
			current.tags.add('product:tee')
			current.reads.push('product fresh "abc HIT')
			Object.assign(current, patch)
			return new Response('one')
		}
		render = read({})
		expect((await call()).headers.get('X-Data-Reads')).toBeNull()
		render = read({ settling: true })
		expect((await call()).headers.get('X-Data-Reads')).toBe('product fresh "abc HIT')

		const { App: Plain } = createWorker({ waku, pages })
		const plain = new Plain(undefined as never, undefined as never)
		Object.assign(plain, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
		const response = await plain.fetch(new Request('https://h/a'))
		expect(response.headers.get('X-Data-Reads')).toBeNull()
	})

	it.each<[string, { settling?: boolean; degraded?: boolean; removed?: boolean }]>([
		['fresh data', {}],
		['a fallback', { degraded: true }],
		['data that says so', { settling: true, removed: true }],
	])('keeps no page for a failing source just after a removal, from %s', async (_, patch) => {
		render = tagged(patch)
		asked.mockResolvedValue({ changedAt: 1, resetAt: 1 })
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).toContain('stale-if-error=0')
	})

	it('does not ask again when the data was settling, nor without tags', async () => {
		render = tagged({ settling: true })
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).not.toContain(
			'stale-while-revalidate',
		)
		render = page('untagged')
		await call()
		expect(asked).not.toHaveBeenCalled()
	})

	it('caches briefly when the revalidator can not be reached', async () => {
		render = tagged()
		asked.mockRejectedValue(new Error('lost'))
		expect((await call()).headers.get('Cloudflare-CDN-Cache-Control')).not.toContain(
			'stale-while-revalidate',
		)
		expect(logged).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'revalidator unavailable, treated as settling' }),
		)
	})
})
