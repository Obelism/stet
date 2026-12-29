import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import stet from '../src/stet.ts'

const TOKEN = `cms_v_${'a1'.repeat(20)}`

const limit = vi.fn(async () => ({ success: true }))
beforeEach(() => {
	limit.mockClear().mockResolvedValue({ success: true })
	env.PREVIEW_LIMIT = { limit }
})

const bypass = stet.bypass as (request: Request) => boolean

const ask = async (url: string) => stet.onRequest!(new Request(url), {} as ExecutionContext)

const headers = async (url: string) => {
	const result = await ask(url)
	return result && !(result instanceof Response) ? result.responseHeaders : undefined
}

describe('the gateway', () => {
	it('keeps the preview out of search engines', async () => {
		expect((await headers('https://x.y.workers.dev/docs/pages'))?.get('X-Robots-Tag')).toBe(
			'noindex',
		)
	})

	it('keeps a preview out of every cache and index', async () => {
		const url = `https://stet.obelism.studio/docs/pages?cms_token=${TOKEN}`
		expect(bypass(new Request(url))).toBe(true)
		expect((await headers(url))?.get('Cache-Control')).toBe('private, no-store')
		expect((await headers(url))?.get('X-Robots-Tag')).toBe('noindex')
	})

	it.each(['x', 'cms_v_x', `cms_d_${'a'.repeat(40)}`, `${TOKEN}%0Ax`, 'a'.repeat(5000)])(
		'takes made up token %# for no preview at all',
		async (token) => {
			const url = `https://stet.obelism.studio/docs/pages?cms_token=${token}`
			expect(bypass(new Request(url))).toBe(false)
			expect(await headers(url)).toBeUndefined()
			expect(limit).not.toHaveBeenCalled()
		},
	)

	it('limits how often a token skips the cache', async () => {
		limit.mockResolvedValue({ success: false })
		const result = await ask(`https://stet.obelism.studio/?cms_token=${TOKEN}`)
		expect((result as Response).status).toBe(429)
	})

	it('sends the canvas from the path of the landing page', async () => {
		const result = await ask('https://stet.obelism.studio/home?cms_token=x')
		expect((result as Response).headers.get('Location')).toBe(
			'https://stet.obelism.studio/?cms_token=x',
		)
	})

	it.each([
		['/docs/pages/', '/docs/pages'],
		['/docs/pages//?a=1', '/docs/pages?a=1'],
		['///', '/'],
		['//evil.example/', '//evil.example'],
		['/\\evil.example/', '//evil.example'],
	])('sends %s on to %s, on the site itself', async (from, to) => {
		const result = (await ask(`https://stet.obelism.studio${from}`)) as Response
		expect(result.status).toBe(308)
		expect(result.headers.get('Location')).toBe(`https://stet.obelism.studio${to}`)
	})

	it('leaves the slash of RSC payloads and the API alone', async () => {
		for (const path of ['/', '/RSC/R/docs/pages/', '/api/content/webhook/']) {
			expect(await ask(`https://stet.obelism.studio${path}`)).not.toBeInstanceOf(Response)
		}
	})

	it('leaves the site itself in them', async () => {
		expect(await headers('https://stet.obelism.studio/docs/pages')).toBeUndefined()
	})
})
