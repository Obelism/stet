import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Image, { getImageProps, type ImageProps } from '../src/image.tsx'

const src = 'https://images.example.com/files/a.jpg?v=1'
const props = (extra: Partial<ImageProps>) => getImageProps({ src, alt: '', ...extra }).props
const widths = (srcSet = '') => srcSet.split(', ').map((part) => part.split(' ')[1])
const route = (w: number) => `/_image?url=${encodeURIComponent(src)}&w=${w}`

afterEach(() => void vi.restoreAllMocks())

describe('getImageProps', () => {
	it('is lazy, decodes async and keeps its shape', () => {
		expect(props({ width: 600, height: 400, sizes: '50vw' })).toMatchObject({
			loading: 'lazy',
			decoding: 'async',
			width: 600,
			height: 400,
		})
	})

	it('leaves out the widths that are too small for sizes', () => {
		const half = props({ fill: true, sizes: '(min-width: 64rem) 50vw, 100vw' })
		expect(widths(half.srcSet)).toEqual(
			[256, 384, 640, 750, 828, 1080, 1320, 1920].map((w) => `${w}w`),
		)
		expect(half.src).toBe(route(1920))
	})

	it('offers every width when sizes are fixed', () => {
		expect(widths(props({ fill: true, sizes: '4.5rem' }).srcSet)[0]).toBe('48w')
	})

	it('gives a fixed width image 1x and 2x', () => {
		expect(props({ width: 100, height: 100 }).srcSet).toBe(`${route(128)} 1x, ${route(256)} 2x`)
	})

	it('assumes 100vw, and warns, without sizes', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		expect(props({ fill: true }).sizes).toBe('100vw')
		expect(widths(props({ fill: true }).srcSet)[0]).toBe('384w')
		expect(warn).toHaveBeenCalledOnce()
	})

	it('covers its parent with fill', () => {
		const filled = props({ fill: true, sizes: '10vw', width: 10, height: 10 })
		expect(filled.style).toMatchObject({ position: 'absolute', width: '100%' })
		expect(filled.width).toBeUndefined()
	})

	it('asks for a quality only when given one', () => {
		expect(props({ fill: true, sizes: '10vw', quality: 75 }).src).toMatch(/&q=75$/)
	})

	it('uses relative, SVG and unoptimized sources as they are', () => {
		for (const extra of [
			{ src: '/a.png' },
			{ src: 'https://images.example.com/files/logo.svg?v=1' },
			{ src: 'https://example.com/Logo.SVG' },
			{ unoptimized: true },
		]) {
			const result = props({ width: 10, height: 10, ...extra })
			expect(result.srcSet).toBeUndefined()
			expect(result.src).toBe(extra.src ?? src)
		}
	})
})

describe('Image', () => {
	const render = (extra: Partial<ImageProps>) =>
		renderToString(
			createElement(
				'div',
				null,
				createElement(Image, { src, alt: 'a', width: 600, height: 400, sizes: '50vw', ...extra }),
			),
		)

	it('loads a priority image eagerly and first, with one preload', () => {
		const html = render({ priority: true })
		expect(html.match(/rel="preload"/g)).toHaveLength(1)
		expect(html).toContain('loading="eager"')
		expect(html).toMatch(/<img[^>]+fetchPriority="high"/)
		expect(html).toMatch(/<link[^>]+fetchPriority="high"/)
	})

	it('preloads what the <img> picks from, so it loads once', () => {
		const html = render({ priority: true })
		const attribute = (tag: string, name: string) =>
			new RegExp(`<${tag}[^>]*? ${name}="([^"]*)"`, 'i').exec(html)![1]
		expect(attribute('link', 'imagesrcset')).toBe(attribute('img', 'srcset'))
		expect(attribute('link', 'imagesizes')).toBe(attribute('img', 'sizes'))
	})

	it('preloads with an empty crossorigin, as the <img> has', () => {
		expect(render({ priority: true, crossOrigin: '' })).toMatch(/<link[^>]+crossorigin=""/i)
	})

	it('does not preload other images', () => {
		expect(render({})).not.toContain('preload')
	})
})
