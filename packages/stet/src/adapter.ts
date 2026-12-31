// Waku's Cloudflare adapter, plus two things for a page render: it notes a
// `notFound` or redirect, which Waku answers with a 200 on a client navigation,
// and removes Waku's own `Cache-Control`, so that only the app's is left.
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

/** Waku says `private, no-store` on everything it renders. */
async function renderPage(
	current: Collector,
	handle: Handle,
	...[input, utils]: Parameters<Handle>
) {
	const rendered = new Set<Response>()
	const note = async (rendering: Promise<Response>) => {
		const response = await rendering
		rendered.add(response)
		return response
	}
	const result = await handle(input, {
		...utils,
		renderRsc: (elements, options) => {
			observe(current, elements)
			return utils.renderRsc(elements, options)
		},
		renderHtml: (...args) => note(utils.renderHtml(...args)),
		renderHtmlFallback: (...args) => note(utils.renderHtmlFallback(...args)),
	})
	// Waku would wrap it with the header
	if (result instanceof ReadableStream) {
		return new Response(result)
	}
	if (
		result instanceof Response &&
		// The router's 404 for an app without a `/404` page isn't a render
		(rendered.has(result) || (result.status === 404 && current.intent === 404))
	) {
		// Only now: the router puts it back on a 404
		result.headers.delete('Cache-Control')
	}
	return result
}

const adapter: typeof import('waku/adapters/cloudflare').default = (handlers, options) =>
	cloudflare(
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

export default adapter
