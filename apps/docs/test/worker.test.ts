// The options of `src/stet.ts` in the Worker of Stet, as deployed
import { env, exports } from 'cloudflare:workers'
import { createWorker } from '@obelism/stet/worker'
import { beforeEach, expect, it, vi } from 'vitest'
import { files } from '../../../packages/stet/test/virtual-pages.ts'
import stet from '../src/stet.ts'

// Vitest counts as dev, where there is no cache
vi.mock('../../../packages/stet/src/env.ts', async (original) => ({
	...(await original<typeof import('../../../packages/stet/src/env.ts')>()),
	isUncachedRuntime: () => false,
}))

const TOKEN = `cms_v_${'a1'.repeat(20)}`

files.push('./pages/docs/[slug].tsx')
const cached: Request[] = []
const { handler } = createWorker({
	...stet,
	waku: { fetch: async () => new Response('rendered for this request') },
	pages: { '/docs/[slug]': { maxAge: 300, swr: 60 } },
})
const call = (path: string) =>
	handler.fetch(new Request(`https://stet.obelism.studio${path}`), env, {} as ExecutionContext)

beforeEach(() => {
	cached.length = 0
	Object.assign(env, { VERSION: { id: 'v' } })
	env.PREVIEW_LIMIT = { limit: async () => ({ success: true }) }
	Object.assign(exports, {
		App: () => ({
			fetch: async (request: Request) => {
				cached.push(request)
				return new Response('cached', { headers: { 'X-Entrypoint-Ran': '1' } })
			},
		}),
	})
})

it('renders drafts around the cache', async () => {
	const response = await call(`/docs/pages?cms_token=${TOKEN}`)
	expect(await response.text()).toBe('rendered for this request')
	expect(response.headers.get('Cache-Control')).toBe('private, no-store')
	expect(cached).toEqual([])
})

it('keeps RSC payloads out of search engines', async () => {
	const response = await call('/RSC/R/docs/pages.txt')
	expect(await response.text()).toBe('cached')
	expect(response.headers.get('X-Robots-Tag')).toBe('noindex')
})

it('never hands a token in an RSC payload to the cached render', async () => {
	await call(`/RSC/R/docs/pages.txt?query=cms_token%3D${TOKEN}`)
	expect(cached).toHaveLength(1)
	expect(cached[0]!.url).not.toContain('cms_')
})
