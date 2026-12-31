import { createElement, Suspense } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { collector } from '../src/context.ts'
import { defineData } from '../src/define-data.ts'
import { cacheFor, noStore } from '../src/index.ts'
import { createWorker } from '../src/worker.ts'
import { entrypoints } from '../src/env.ts'
import { env } from './cloudflare-workers.ts'
import { files } from './virtual-pages.ts'

const runtime = vi.hoisted(() => ({ uncached: true }))
vi.mock(import('../src/env.ts'), async (original) => ({
	...(await original()),
	isUncachedRuntime: () => runtime.uncached,
}))

files.push('./pages/a.tsx')
const pages = { '/a': { maxAge: 300, swr: 600 } }

const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
const informed = vi.spyOn(console, 'info').mockImplementation(() => {})

let render: () => Response | Promise<Response>
const waku = { fetch: async () => render() }
const { App, handler } = createWorker({ waku, pages })

const call = (headers: Record<string, string> = {}) => {
	const app = new App(undefined as never, undefined as never)
	Object.assign(app, { ctx: { props: { version: 'v', host: 'h' } }, env: {} })
	return app.fetch(new Request('https://h/a', { headers }))
}

const inLoad = defineData({
	name: 'calls-in-load',
	maxAge: 1,
	tags: () => [],
	load: async (which: 'noStore' | 'cacheFor') => {
		await Promise.resolve()
		if (which === 'noStore') {
			noStore()
		} else {
			cacheFor(5)
		}
		return 1
	},
})

/** As a nested server component would: after an await, and tagged. */
const component =
	(during: () => void, status = 200) =>
	async () => {
		const nested = async () => {
			await new Promise((resolve) => setTimeout(resolve, 1))
			during()
		}
		collector.getStore()!.tags.add('product:tee')
		await nested()
		return new Response('fallback', { status })
	}

const edge = (response: Response) => response.headers.get('Cloudflare-CDN-Cache-Control')
const FULL = 'public, max-age=300, stale-while-revalidate=600, stale-if-error=86400'

beforeAll(() => {
	env.VERSION = { id: 'v' }
})

const asked = vi.fn<(tags: string[]) => Promise<object | undefined>>()
beforeEach(() => {
	asked.mockReset().mockResolvedValue(undefined)
	env.REVALIDATOR = { getByName: () => ({ changes: asked }) }
	logged.mockClear()
	warned.mockClear()
	informed.mockClear()
})

describe('noStore', () => {
	it('keeps a first render out of the cache', async () => {
		render = component(noStore)
		const response = await call()
		expect(response.status).toBe(200)
		expect(await response.text()).toBe('fallback')
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(edge(response)).toBeNull()
		expect(response.headers.get('ETag')).toBeNull()
	})

	it('says so in the log, not as a warning', async () => {
		render = component(noStore)
		await call()
		expect(informed).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'page not cached', reason: 'noStore()', path: '/a' }),
		)
		expect(warned).not.toHaveBeenCalled()
		expect(logged).not.toHaveBeenCalled()
	})

	it('still warns when the render would not be cached anyway', async () => {
		render = component(noStore, 500)
		await call()
		expect(warned).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'page not cached',
				reason: 'status 500, noStore()',
				status: 500,
			}),
		)
	})

	it.each([200, 404])('fails a refresh that renders a %s, so the good page is kept', async (s) => {
		render = component(noStore, s)
		const response = await call({ 'If-None-Match': '"old"' })
		expect(response.status).toBe(503)
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(informed).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'page refresh refused by noStore()' }),
		)
	})

	it.each([
		['before', [noStore, () => cacheFor(5)]],
		['after', [() => cacheFor(5), noStore]],
	])('wins over cacheFor, called %s it', async (_, calls) => {
		render = component(() => calls.forEach((one) => one()))
		expect((await call()).headers.get('Cache-Control')).toBe('private, no-store')
		expect((await call({ 'If-None-Match': '"old"' })).status).toBe(503)
	})
})

describe('a refused refresh with nothing left to serve', () => {
	beforeAll(() => {
		runtime.uncached = false
	})
	afterAll(() => {
		runtime.uncached = true
	})
	const visit = async (refresh: boolean) => {
		Object.assign(entrypoints, {
			App: () => ({ fetch: () => call(refresh ? { 'If-None-Match': '"old"' } : {}) }),
		})
		return handler.fetch(new Request('https://h/a'), {}, {} as ExecutionContext)
	}

	it('is rendered for the visitor, without the cache', async () => {
		render = () =>
			collector.getStore() ? component(noStore)() : new Response('fallback of its own')
		const response = await visit(true)
		expect(response.status).toBe(200)
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		expect(await response.text()).toBe('fallback of its own')
	})

	it('leaves a failed render as it is', async () => {
		render = () => new Response('broken', { status: 500 })
		expect((await visit(true)).status).toBe(503)
	})
})

describe('cacheFor', () => {
	it('shortens the page, without stale-while-revalidate, and keeps its tags', async () => {
		render = component(() => cacheFor(30))
		const response = await call()
		expect(edge(response)).toBe('public, max-age=30, stale-if-error=86400')
		expect(response.headers.get('Cache-Tag')).toBe('product:tee')
		expect(response.headers.get('ETag')).not.toBeNull()
		expect(asked).toHaveBeenCalledWith(['product:tee'])
	})

	it('takes the shortest of several calls, in whole seconds', async () => {
		render = component(() => {
			cacheFor(60)
			cacheFor(20.9)
			cacheFor(40)
		})
		expect(edge(await call())).toBe('public, max-age=20, stale-if-error=86400')
	})

	it('replaces the cached page on a refresh', async () => {
		render = component(() => {})
		const full = await call()
		expect(edge(full)).toBe(FULL)

		render = component(() => cacheFor(30))
		const short = await call({ 'If-None-Match': full.headers.get('ETag')! })
		expect(short.status).toBe(200)
		expect(edge(short)).toBe('public, max-age=30, stale-if-error=86400')
		const etag = short.headers.get('ETag')!
		expect((await call({ 'If-None-Match': etag })).status).toBe(304)

		render = component(() => {})
		const back = await call({ 'If-None-Match': etag })
		expect(back.status).toBe(200)
		expect(edge(back)).toBe(FULL)
	})

	it('keeps nothing of one render in the next', async () => {
		render = component(() => cacheFor(30))
		await call()
		render = component(() => {})
		expect(edge(await call())).toBe(FULL)
	})

	it.each([0, 0.5, -1, Number.NaN, Infinity, '5', undefined])('refuses %s', async (seconds) => {
		expect(() => cacheFor(seconds as number)).toThrow('noStore()')
	})
})

describe('outside a cached render', () => {
	it('does nothing', () => {
		expect(() => {
			noStore()
			cacheFor(5)
		}).not.toThrow()
	})

	it.each(['noStore', 'cacheFor'] as const)('%s throws inside a load', async (which) => {
		env.WAKU_INTERNAL_BUILD_TOKEN = 'build'
		try {
			await expect(inLoad(which)).rejects.toThrow(`${which}() cannot be called inside a load`)
		} finally {
			delete env.WAKU_INTERNAL_BUILD_TOKEN
		}
	})
})

describe('a React render', () => {
	const Nested = async ({ during }: { during: () => void }) => {
		await new Promise((resolve) => setTimeout(resolve, 1))
		during()
		return createElement('p', null, 'fallback')
	}
	const Outer = ({ during }: { during: () => void }) =>
		createElement(
			'main',
			null,
			createElement(Suspense, null, createElement(Nested as never, { during })),
		)
	const react = (during: () => void) => async () =>
		new Response(await renderToReadableStream(createElement(Outer, { during })))

	it('reaches the page from a nested async component', async () => {
		render = react(() => cacheFor(30))
		const short = await call()
		expect(await short.text()).toContain('fallback')
		expect(edge(short)).toBe('public, max-age=30, stale-if-error=86400')

		render = react(noStore)
		expect((await call()).headers.get('Cache-Control')).toBe('private, no-store')
	})

	it('keeps concurrent renders apart', async () => {
		const answers = [react(() => cacheFor(30)), react(noStore), react(() => {})]
		render = () => answers.shift()!()
		const [short, none, full] = await Promise.all([call(), call(), call()])
		expect(edge(short)).toContain('max-age=30,')
		expect(edge(none)).toBeNull()
		expect(edge(full)).toBe(FULL)
	})
})
