import { createWorker } from '@obelism/stet/worker'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProductMedia } from '@/components/product-detail/product-media'
import { leadImage } from '@/lib/cms'
import { images as options } from '@/lib/images'

import { env } from '../../../packages/stet/test/cloudflare-workers.ts'

const images = [1, 2, 3, 4, 5].map((n) => ({
	url: `https://cdn.shopify.com/s/files/${n}.jpg`,
	altText: `${n}`,
	width: n % 2 ? 6000 : 4000,
	height: n % 2 ? 4000 : 6000,
}))

/** The attributes of every tag of this name, lower cased. */
const tags = (html: string, name: string) =>
	[...html.matchAll(new RegExp(`<${name} [^>]*>`, 'g'))].map(([tag]) =>
		Object.fromEntries(
			[...tag.matchAll(/ ([a-zA-Z-]+)="([^"]*)"/g)].map((m) => [m[1]!.toLowerCase(), m[2]!]),
		),
	)

describe('the media of a product', () => {
	const html = renderToString(
		createElement(ProductMedia, { otherImages: images, videos: [], title: 'Print' }),
	)
	const imgs = tags(html, 'img')
	const preloads = tags(html, 'link').filter((link) => link.as === 'image')

	it('has one eager, high priority image', () => {
		expect(imgs.filter((img) => img.fetchpriority === 'high')).toHaveLength(1)
		expect(imgs.filter((img) => img.loading === 'eager')).toHaveLength(1)
	})

	it('preloads the four tiles of the desktop grid, three only there', () => {
		expect(preloads).toHaveLength(4)
		expect(preloads.filter((link) => link.media === '(min-width: 1024px)')).toHaveLength(3)
		expect(preloads.filter((link) => link.fetchpriority === 'high')).toHaveLength(1)
	})

	it('preloads what the tiles pick from, so each loads once', () => {
		for (const [index, link] of preloads.entries()) {
			const tiles = imgs.filter((img) => img.alt === `${index + 1}`)
			// The carousel's and the grid's
			expect(tiles).toHaveLength(2)
			for (const tile of tiles) {
				expect([tile.srcset, tile.sizes]).toEqual([link.imagesrcset, link.imagesizes])
			}
		}
	})
})

it('takes an image at the top of the story as the lead', () => {
	const image = { _uid: '1', _type: 'image', image: { width: 1, height: 1 } }
	const text = { _uid: '2', _type: 'text' }
	expect(leadImage([image, text])).toBe(image)
	expect(leadImage([text, image])).toBe(image)
	expect(leadImage([text, text, image])).toBeUndefined()
	expect(leadImage([{ ...image, image: null }])).toBeUndefined()
})

// Vitest counts as dev, so there is no cache in front of the source
describe('the sources of the route', () => {
	const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
	const limit = vi.fn(async (_: { key: string }) => ({ success: true }))
	const { handler } = createWorker({
		waku: { fetch: async () => new Response() },
		images: options,
	})
	const ask = (source: string, accept = '*/*', rest = '') =>
		handler.fetch(
			new Request(`https://h/_image?url=${encodeURIComponent(source)}&w=640${rest}`, {
				headers: { accept, 'CF-Connecting-IP': '1.2.3.4' },
			}),
			{},
			{} as ExecutionContext,
		)
	const upstream = () => {
		const [url, init] = fetched.mock.calls.at(-1)!
		return [url, Object.fromEntries(new Headers(init.headers))]
	}

	const formats = [
		['avif', 'image/avif,image/webp,*/*', 'image/avif,image/webp,*/*'],
		['webp', 'image/webp', 'image/webp,*/*'],
		['other', '*/*', '*/*'],
	]
	const store = 'https://cdn.shopify.com/s/files/1/0985/3285/1785/files/a%20b.jpg'
	const asset = 'https://content.obelism.studio/assets/asset_1/a.jpg'

	beforeEach(() => {
		env.IMAGE_LIMIT = { limit }
		limit.mockClear()
		fetched
			.mockReset()
			.mockImplementation(
				async () => new Response('x', { headers: { 'Content-Type': 'image/jpeg' } }),
			)
		vi.stubGlobal('fetch', fetched)
		vi.spyOn(console, 'warn').mockImplementation(() => {})
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	it.each(formats)('asks Shopify for %s', async (format, accept, asked) => {
		await ask(`${store}?v=17&width=9#h`, accept)
		expect(upstream()).toEqual([`${store}?v=17&accept=${format}&width=640`, { accept: asked }])
		await ask(store, accept, '&q=75')
		expect(upstream()).toEqual([
			`${store}?accept=${format}&width=640&quality=75`,
			{ accept: asked },
		])
	})

	it.each(formats)('asks Content for %s', async (format, accept, asked) => {
		const resized = `${asset}?w=640&format=auto&q=75&accept=${format}`
		for (const source of [asset, `${asset}?w=3840&q=80`]) {
			await ask(source, accept)
			expect(upstream()).toEqual([resized, { accept: asked }])
		}
	})

	it('keeps a Shopify file with a version for a year', async () => {
		const cache = async (url: string) => (await ask(url)).headers.get('cache-control')
		expect(await cache(`${store}?v=17`)).toBe('public, max-age=31536000, immutable')
		expect(await cache(store)).not.toContain('immutable')
		expect(await cache(`${asset}?v=17`)).not.toContain('immutable')
	})

	it('serves no other store', async () => {
		expect((await ask('https://cdn.shopify.com/s/files/1/0000/0001/files/a.jpg')).status).toBe(400)
		expect(fetched).not.toHaveBeenCalled()
	})

	it.each([
		[`${store}?v=17`, `${store}?v=17&accept=other&width=640`],
		[asset, `${asset}?w=640&format=auto&q=75&accept=other`],
	])('sends the browser to the resized %s when the source fails', async (source, resized) => {
		fetched.mockImplementation(async () => new Response(null, { status: 503 }))
		expect((await ask(source)).headers.get('location')).toBe(resized)
	})

	it('limits per client', async () => {
		limit.mockResolvedValueOnce({ success: false })
		expect((await ask(store)).status).toBe(429)
		expect(limit).toHaveBeenCalledWith({ key: '1.2.3.4' })
	})
})
