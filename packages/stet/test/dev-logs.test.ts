import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorker } from '../src/worker.ts'
import { files } from './virtual-pages.ts'

// Vitest sets DEV, as `waku dev` does
files.push('./pages/a.tsx', './pages/b.tsx', './pages/c.tsx')
const policy = { maxAge: 10, swr: 20 }
const pages = { '/a': policy, '/b': policy, '/c': policy }

const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
let headers: Record<string, string> = {}
const waku = { fetch: async () => new Response('page', { headers }) }
const { handler } = createWorker({ waku, pages })
const get = (path: string) =>
	handler.fetch(new Request(`https://h${path}`), {}, {} as ExecutionContext)

beforeEach(() => {
	warned.mockClear()
	headers = {}
})
describe('a page in waku dev', () => {
	it.each<[string, string, Record<string, string>]>([
		['/a', 'Set-Cookie', { 'Set-Cookie': 'session=secret' }],
		['/b', 'private or no-store set by the app', { 'Cache-Control': 'private' }],
	])('%s, which would not be cached, is warned about once', async (path, reason, set) => {
		headers = set
		const response = await get(`${path}?token=secret`)
		await get(path)
		expect(warned.mock.calls).toEqual([
			[{ message: 'page would not be cached when deployed', path, reason }],
		])
		expect(response.headers.get('Cache-Control')).toBe(set['Cache-Control'] ?? 'private, no-store')
	})

	it('that would be cached is not warned about', async () => {
		const response = await get('/c')
		expect(await response.text()).toBe('page')
		expect(warned).not.toHaveBeenCalled()
	})
})
