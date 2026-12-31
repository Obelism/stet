import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import adapter from '../src/adapter.ts'
import { collector, createCollector, type Collector } from '../src/context.ts'

type Elements = Record<string, unknown>

/** As Waku's: a thenable that answers at once, or never. */
function fakeIntent() {
	let listener: ((value: string) => void) | undefined
	return {
		promise: { then: (next: (value: string) => void) => void (listener = next) },
		resolve: (value: string) => listener?.(value),
	}
}

/** The wrapped handlers of a render that makes these elements. */
function wrapped(handleRequest: (renderRsc: (elements: Elements) => unknown) => unknown) {
	const renderRsc = vi.fn((elements: Elements, options?: object) => ({ elements, options }))
	const { handlers } = adapter({
		handleRequest: (_input: unknown, utils: { renderRsc: typeof renderRsc }) =>
			handleRequest(utils.renderRsc),
	} as never) as unknown as { handlers: { handleRequest: (...args: unknown[]) => unknown } }
	return () => handlers.handleRequest({}, { renderRsc })
}

/** What the collector holds after a render, resolving `value` during it. */
async function intentOf(value?: string, elements?: Elements) {
	const current = createCollector()
	const intent = fakeIntent()
	await collector.run(
		current,
		wrapped((renderRsc) => {
			renderRsc(elements ?? { INTENT: intent.promise })
			if (value !== undefined) {
				intent.resolve(value)
			}
		}),
	)
	return current.intent
}

describe('the adapter', () => {
	it.each<[string, string, number]>([
		['a missing page', '{"status":404}', 404],
		['a redirect', '{"status":307,"location":"/b"}', 307],
	])('notes %s', async (_, value, status) => {
		expect(await intentOf(value)).toBe(status)
	})

	it('notes none while the promise is pending', async () => {
		expect(await intentOf()).toBe('none')
	})

	it.each(['not json', '{"status":"404"}', 'null', '{}'])('can not tell from %s', async (value) => {
		expect(await intentOf(value)).toBe('unresolved')
	})

	it.each<[string, Elements]>([
		['missing', {}],
		['no promise', { INTENT: '{"status":404}' }],
	])('can not tell when the intent is %s', async (_, elements) => {
		expect(await intentOf(undefined, elements)).toBe('unresolved')
	})

	it('notes it the moment it is resolved', async () => {
		const current = createCollector()
		const intent = fakeIntent()
		collector.run(
			current,
			wrapped((renderRsc) => renderRsc({ INTENT: intent.promise })),
		)
		intent.resolve('{"status":404}')
		expect(current.intent).toBe(404)
	})

	it('keeps concurrent renders apart', async () => {
		const render = async (status?: number) => {
			const current = createCollector()
			const intent = fakeIntent()
			await collector.run(
				current,
				wrapped(async (renderRsc) => {
					await Promise.resolve()
					renderRsc({ INTENT: intent.promise })
					await Promise.resolve()
					if (status) {
						intent.resolve(JSON.stringify({ status }))
					}
				}),
			)
			return current.intent
		}
		expect(await Promise.all([render(404), render(), render(307)])).toEqual([404, 'none', 307])
	})

	it('hands everything on as it is, also without a collector', () => {
		const elements = { INTENT: fakeIntent().promise }
		const options = { etags: {} }
		const render = wrapped((renderRsc) =>
			(renderRsc as (elements: Elements, options: object) => unknown)(elements, options),
		)
		expect(render()).toEqual({ elements, options })

		const handleBuild = () => {}
		const handlers = { handleRequest: () => {}, handleBuild, unknown: 1 }
		const adapterOptions = { static: false }
		const entry = adapter(handlers as never, adapterOptions) as unknown as {
			handlers: object
			options: object
		}
		expect(entry.handlers).toMatchObject({ handleBuild, unknown: 1 })
		expect(entry.options).toBe(adapterOptions)
	})

	describe('the Cache-Control Waku sets itself', () => {
		const waku = (status = 200) =>
			new Response('page', { status, headers: { 'Cache-Control': 'private, no-store' } })
		const utils = {
			renderRsc: (_elements: Elements) => new ReadableStream(),
			renderHtml: async () => waku(),
			renderHtmlFallback: async () => waku(),
		}
		const answer = async (
			handle: (given: typeof utils) => unknown,
			current: Collector | null = createCollector(),
		) => {
			const { handlers } = adapter({
				handleRequest: (_input: unknown, given: typeof utils) => handle(given),
			} as never) as unknown as { handlers: { handleRequest: (...args: unknown[]) => unknown } }
			const run = () => handlers.handleRequest({}, utils)
			return (await (current ? collector.run(current, run) : run())) as Response
		}
		const cacheControl = async (...args: Parameters<typeof answer>) =>
			(await answer(...args)).headers.get('Cache-Control')

		it.each(['renderHtml', 'renderHtmlFallback'] as const)('is taken off %s', async (name) => {
			expect(await cacheControl((given) => given[name]())).toBeNull()
		})

		it('is not put back by the router, which only adds a missing one', async () => {
			const handle = async (given: typeof utils) => {
				const response = await given.renderHtml()
				if (!response.headers.has('Cache-Control')) {
					response.headers.set('Cache-Control', 'private, no-store')
				}
				return response
			}
			expect(await cacheControl(handle)).toBeNull()
		})

		it.each(['set', 'append'] as const)('gives way to what the app has %s', async (method) => {
			const handle = async (given: typeof utils) => {
				const response = await given.renderHtml()
				response.headers[method]('Cache-Control', 'private, no-store')
				return response
			}
			expect(await cacheControl(handle)).toContain('private, no-store')
		})

		it('is not added to a payload', async () => {
			const response = await answer((given) => given.renderRsc({}))
			expect(response).toBeInstanceOf(Response)
			expect(response.headers.get('Cache-Control')).toBeNull()
		})

		it('is taken off the 404 of the router, which it does not render', async () => {
			const current = { ...createCollector(), intent: 404 }
			expect(await cacheControl(() => waku(404), current)).toBeNull()
		})

		it.each<[string, number, Collector['intent']]>([
			['an answer of the app', 200, undefined],
			['a 404 of the app', 404, undefined],
			['a 404 after a render without one', 404, 'none'],
			['another status of a missing page', 410, 404],
		])('stays on %s', async (_, status, intent) => {
			const current = { ...createCollector(), intent }
			expect(await cacheControl(() => waku(status), current)).toBe('private, no-store')
		})

		it('stays without a collector', async () => {
			expect(await cacheControl((given) => given.renderHtml(), null)).toBe('private, no-store')
		})
	})

	// The only signal there is: check it after every Waku upgrade
	it('is still how Waku passes the intent', () => {
		const read = (file: string) =>
			readFileSync(
				new URL('../../../node_modules/waku/dist/router/' + file, import.meta.url),
				'utf8',
			)
		expect(read('isomorphic-utils/router-protocol.js')).toContain("INTENT_ID = 'INTENT'")
		const handler = read('define-router-utils/request-handler.js')
		// Every render: with the intent of the request
		const renders = handler.match(/\brenderRsc\(\{/g)
		const intents = handler.match(/\[INTENT_ID\]: intent\.promise/g)
		expect(intents).toHaveLength(renders!.length)
	})
})
