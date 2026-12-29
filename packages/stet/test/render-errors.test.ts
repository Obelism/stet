import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { collector, createCollector } from '../src/context.ts'
import { watchRenderErrors } from '../src/render-errors.ts'

describe('watchRenderErrors', () => {
	it('marks the render that logged the error, and still logs', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		watchRenderErrors()
		const broken = createCollector()
		const fine = createCollector()
		await Promise.all([
			collector.run(broken, async () => {
				await Promise.resolve()
				console.error('Error during rendering:', new Error('x'))
			}),
			collector.run(fine, async () => console.error('something else')),
		])
		expect(broken.renderError).toBe(true)
		expect(fine.renderError).toBe(false)
		expect(log).toHaveBeenCalledTimes(2)
	})

	// The only signal there is: check it after every Waku upgrade
	it('is still how Waku reports a render error', () => {
		const handler = readFileSync(
			new URL('../../../node_modules/waku/dist/lib/vite-rsc/handler.js', import.meta.url),
			'utf8',
		)
		expect(handler).toMatch(
			/onError: \(e\)=>\{\s*console\.error\('Error during rendering:', sanitizeLog\(e\)\);/,
		)
	})
})
