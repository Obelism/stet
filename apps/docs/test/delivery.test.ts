import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'
import { delivery } from '../src/cms/delivery.ts'

afterEach(() => {
	delete env.CONTENT_DELIVERY_TOKEN
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

it('never shows the fixture in a deployed Worker', () => {
	vi.stubEnv('DEV', false)
	expect(() => delivery()).toThrow('CONTENT_DELIVERY_TOKEN')
})

it('asks where the API sent it the first time, without the redirect again', async () => {
	const scoped = 'https://content.obelism.studio/api/delivery/v1/space_a/develop'
	const asked: string[] = []
	vi.stubGlobal('fetch', async (url: string) => {
		asked.push(url)
		const response = Response.json({ items: [], total: 0 })
		const [, rest = ''] = url.split('/api/delivery/v1')
		// As after a 308, which `fetch` follows
		return Object.defineProperties(response, {
			redirected: { value: !rest.startsWith('/space_a') },
			url: { value: `${scoped}${rest.replace('/space_a/develop', '')}` },
		})
	})
	env.CONTENT_DELIVERY_TOKEN = 't'
	// A binding that `stet()` adds, so the app's types do not have it
	Object.assign(env, {
		RATE_LIMITER: {
			getByName: () => ({ acquire: async () => ({ allowed: true }), report: async () => {} }),
		},
	})
	await delivery().redirects()
	await delivery().redirects()
	// One request a read, the second straight to where the first ended up
	expect(asked).toHaveLength(2)
	expect(asked[1]).toContain('/space_a/develop/redirects')
})
