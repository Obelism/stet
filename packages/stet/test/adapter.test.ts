import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import adapter from '../src/adapter.ts'
import { collector, createCollector } from '../src/context.ts'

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
