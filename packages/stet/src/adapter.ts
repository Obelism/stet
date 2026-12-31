// Waku's Cloudflare adapter, told apart from it only in that it notes the
// `notFound` or redirect of a render, which Waku answers with a 200.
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
	// Stays pending without one, so never awaited. Otherwise it answers at once
	void intent.then((value) => {
		try {
			const { status } = JSON.parse(value as string) as { status?: unknown }
			current.intent = typeof status === 'number' ? status : 'unresolved'
		} catch {
			current.intent = 'unresolved'
		}
	})
}

const adapter: typeof import('waku/adapters/cloudflare').default = (handlers, options) =>
	cloudflare(
		{
			...handlers,
			handleRequest: (input, utils) =>
				handlers.handleRequest(input, {
					...utils,
					renderRsc: (elements, renderOptions) => {
						const current = collector.getStore()
						if (current) {
							observe(current, elements)
						}
						return utils.renderRsc(elements, renderOptions)
					},
				}),
		},
		options,
	)

export default adapter
