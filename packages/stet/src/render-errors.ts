import { collector } from './context.ts'

// Waku reports render errors in no other way than this log line
const RENDER_ERROR = 'Error during rendering:'

let watching = false

export function watchRenderErrors() {
	if (watching) {
		return
	}
	watching = true
	const log = console.error
	console.error = (...args: unknown[]) => {
		const current = collector.getStore()
		if (current && args[0] === RENDER_ERROR) {
			current.renderError = true
		}
		log.apply(console, args)
	}
}
