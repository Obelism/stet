import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorker } from '../src/worker.ts'
import { files } from './virtual-pages.ts'

// Vitest sets DEV, as `waku dev` does
files.push('./pages/a.tsx', './pages/b.tsx')
const policy = { maxAge: 10, swr: 20 }
const pages = { '/a': policy, '/b': policy }

const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
let rendered: Response
const { handler } = createWorker({ waku: { fetch: async () => rendered }, pages })
const get = (path: string) =>
	handler.fetch(new Request(`https://h${path}`), {}, {} as ExecutionContext)

beforeEach(() => void warned.mockClear())

describe('a page in waku dev', () => {
	it('that sets a cookie is warned about once, and answered as it is', async () => {
		rendered = new Response('page', { headers: { 'Set-Cookie': 'session=secret' } })
		expect(await get('/a?token=secret')).toBe(rendered)
		await get('/a')
		expect(warned.mock.calls).toEqual([
			[
				{
					message: 'page would not be cached when deployed',
					path: '/a',
					reason: 'Set-Cookie',
				},
			],
		])
	})

	it.each([
		['would be cached', 200, {}],
		// As Waku marks everything it renders
		['is marked private', 200, { 'Cache-Control': 'private, no-store' }],
		['redirects with a cookie', 307, { 'Set-Cookie': 'a=b' }],
	])('that %s is not warned about', async (_, status, headers: Record<string, string>) => {
		rendered = new Response(null, { status, headers })
		expect(await get('/b')).toBe(rendered)
		expect(warned).not.toHaveBeenCalled()
	})
})
