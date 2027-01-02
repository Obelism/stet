import { describe, expect, it } from 'vitest'
import worker from '../src/worker.ts'

const ORIGIN = 'https://stet.obelism.studio'
const SITE = 'https://www.obelism.studio'
const request = (path: string, method = 'GET') =>
	worker.fetch(new Request(ORIGIN + path, { method }))

describe('the old site', () => {
	it.each([
		['/', '/open-source/stet'],
		['/home', '/open-source/stet'],
		['/home/', '/open-source/stet'],
		['/docs', '/docs/stet'],
		['/docs/', '/docs/stet'],
		['/docs/pages', '/docs/stet/pages'],
		['/docs/pages/', '/docs/stet/pages'],
		['/docs/pages.md', '/docs/stet/pages.md'],
		['/llms.txt', '/docs/stet/llms.txt'],
		['/llms-full.txt', '/docs/stet/llms-full.txt'],
		['/docs/api?a=1&b=%20', '/docs/stet/api?a=1&b=%20'],
		['/docs/api?cms_token=cms_p_secret', '/docs/stet/api'],
		['/?cms_token=cms_p_secret&utm_source=x', '/open-source/stet?utm_source=x'],
	])('moves %s', (path, to) => {
		const response = request(path)
		expect(response.status).toBe(301)
		expect(response.headers.get('location')).toBe(SITE + to)
		expect(response.headers.get('cache-control')).toBe('public, max-age=300')
		expect(request(path, 'HEAD').headers.get('location')).toBe(SITE + to)
	})

	it.each([
		'//evil.com',
		'/\\evil.com',
		'/docs//evil.com',
		'/docs/\\\\evil.com',
		'/docs/%2f%2fevil.com',
		'/docs/%5c%5cevil.com',
		'/docs/../../evil.com',
		'/docs/%2e%2e/%2e%2e/evil.com',
		'/docs/@evil.com',
		'/docs/?next=//evil.com',
	])('does not lead away with %s', (path) => {
		const location = request(path).headers.get('location')
		if (location) {
			expect(new URL(location).origin).toBe(SITE)
		}
	})

	it('answers the rest itself', async () => {
		const robots = request('/robots.txt')
		expect(robots.status).toBe(200)
		expect(await robots.text()).toContain('Allow: /')
		for (const path of ['/sitemap.xml', '/docsx', '/favicon.ico']) {
			expect(request(path).status, path).toBe(404)
		}
		const post = request('/docs/api', 'POST')
		expect(post.status).toBe(405)
		expect(post.headers.get('allow')).toBe('GET, HEAD')
	})
})
