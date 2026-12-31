// Waku's Cloudflare adapter, plus two things for a page render: it notes a
// `notFound` or redirect, which Waku answers with a 200 on a client navigation,
// and removes Waku's own `Cache-Control`, so that only the app's is left.
import buildEnhancers from 'virtual:stet/build-enhancers'
import cloudflare from 'virtual:stet/waku-adapter'
import { collector, type Collector } from './context.ts'

// `waku/router/client-core` exports it, but that is a client module
const INTENT_ID = 'INTENT'

function observe(current: Collector, elements: Record<string, unknown>) {
	const intent = elements[INTENT_ID] as PromiseLike<unknown> | undefined
	if (typeof intent?.then !== 'function') {
		current.intent = 'unresolved'
		return
	}
	current.intent ??= 'none'
	// Never settles without a `notFound` or redirect, so don't await it
	void intent.then((value) => {
		try {
			const { status } = JSON.parse(value as string) as { status?: unknown }
			current.intent = typeof status === 'number' ? status : 'unresolved'
		} catch {
			current.intent = 'unresolved'
		}
	})
}

type Handle = Parameters<typeof import('waku/adapters/cloudflare').default>[0]['handleRequest']

// Replaces the `private, no-store` Waku puts on every render, so that the same
// header set later is known to be the app's. Not left out: the router adds it to
// a 404 without one
const FROM_WAKU = 'stet-from-waku'

async function mark(rendering: Promise<Response>) {
	const response = await rendering
	response.headers.set('Cache-Control', FROM_WAKU)
	return response
}

async function renderPage(
	current: Collector,
	handle: Handle,
	...[input, utils]: Parameters<Handle>
) {
	const result = await handle(input, {
		...utils,
		renderRsc: (elements, options) => {
			observe(current, elements)
			return utils.renderRsc(elements, options)
		},
		renderHtml: (...args) => mark(utils.renderHtml(...args)),
		renderHtmlFallback: (...args) => mark(utils.renderHtmlFallback(...args)),
	})
	// Waku would wrap it with the header
	if (result instanceof ReadableStream) {
		return new Response(result)
	}
	if (
		result instanceof Response &&
		(result.headers.get('Cache-Control') === FROM_WAKU ||
			// The router's 404 for an app without a `/404` page isn't a render
			(result.status === 404 &&
				current.intent === 404 &&
				result.headers.get('Cache-Control') === 'private, no-store'))
	) {
		result.headers.delete('Cache-Control')
	}
	return result
}

const adapter: typeof import('waku/adapters/cloudflare').default = (handlers, options) => {
	const entry = cloudflare(
		{
			...handlers,
			handleRequest: (input, utils) => {
				const current = collector.getStore()
				return current
					? renderPage(current, handlers.handleRequest, input, utils)
					: handlers.handleRequest(input, utils)
			},
		},
		options,
	)
	return buildEnhancers ? { ...entry, buildEnhancers } : entry
}

export default adapter
