import { requestRedirect } from 'waku/router/server'

const STATIC_RENDER = /requestRedirect\(\) ran while rendering a static element \((.*?)\)\. /

/**
 * The id of the static element being rendered, such as `slot/layout:/`. Waku
 * only tells in the warning of this call, which an invalid location ends before
 * it can redirect.
 */
export function staticElementId(): string | undefined {
	const warn = console.warn
	let id: string | undefined
	console.warn = (...args: unknown[]) => {
		const found = STATIC_RENDER.exec(String(args[0]))
		if (found) {
			id = found[1]
		} else {
			warn(...args)
		}
	}
	try {
		// Not a location, on purpose
		requestRedirect('invalid' as Parameters<typeof requestRedirect>[0])
	} catch {
		// Throws outside a request too
	} finally {
		console.warn = warn
	}
	return id
}

/** Such an element is rendered once, so later renders would not see the call. */
export function refuseStaticElement(caller: string) {
	const element = staticElementId()
	if (element && !element.startsWith('slot/page:')) {
		throw new Error(
			`${caller} cannot be called in the static element "${element}". Declare it with render: 'dynamic'`,
		)
	}
}
