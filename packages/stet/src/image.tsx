import type { ComponentProps, CSSProperties } from 'react'
import { preload } from 'react-dom'
import { IMAGE_PATH, IMAGE_WIDTHS } from './image-shared.ts'

/** The URL of `src` at a width in pixels, for a service other than `/_image`. */
export type ImageLoader = (params: { src: string; width: number; quality?: number }) => string

/** What `<img>` takes, and how the image is sized and loaded. */
export interface ImageProps extends Omit<
	ComponentProps<'img'>,
	'alt' | 'height' | 'src' | 'srcSet' | 'width'
> {
	/** An `https://` URL is resized by `/_image`. Others, and SVG, are used as they are. */
	src: string
	/** `''` for an image that only decorates. */
	alt: string
	/** Pixels it is shown at. Needed, with `height`, unless `fill`. */
	width?: number
	/** Pixels. Only keeps the room for the image: it is not cropped to it. */
	height?: number
	/** Covers its positioned parent. @default false */
	fill?: boolean
	/** The one image that is the LCP: loaded eagerly, first, and preloaded. @default false */
	priority?: boolean
	/** Has to be one of the route's `qualities`. The source's own default without. */
	quality?: number
	/** Makes the URLs in place of `/_image`, for any `src`. */
	loader?: ImageLoader
	/** Uses `src` as it is. @default false */
	unoptimized?: boolean
}

/** Smallest width of a responsive `srcset`: below it a phone's screen is sharper. */
const RESPONSIVE_MIN = 384
const MAX = IMAGE_WIDTHS.at(-1)!

const FILL: CSSProperties = {
	position: 'absolute',
	inset: 0,
	width: '100%',
	height: '100%',
	color: 'transparent',
}

const warned = new Set<string>()

// Called under `import.meta.env.DEV`, written out so that a build drops the call
function warn(message: string) {
	if (!warned.has(message)) {
		warned.add(message)
		console.warn(`[Image] ${message}`)
	}
}

type ViteMeta = ImportMeta & { env: { DEV: boolean } }

const routeLoader: ImageLoader = ({ src, width, quality }) =>
	`${IMAGE_PATH}?url=${encodeURIComponent(src)}&w=${width}${quality ? `&q=${quality}` : ''}`

/** Widths for `sizes`: without those too small for its smallest share of the screen. */
function widthsFor(sizes: string) {
	const shares = [...sizes.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)vw/g)].map((match) => +match[1]!)
	if (!shares.length) {
		return IMAGE_WIDTHS
	}
	const smallest = (RESPONSIVE_MIN * Math.min(...shares)) / 100
	return IMAGE_WIDTHS.filter((width) => width >= smallest)
}

const atLeast = (width: number) => IMAGE_WIDTHS.find((candidate) => candidate >= width) ?? MAX

/** The `<img>` attributes, for preloading or art direction. */
export function getImageProps({
	src,
	width,
	height,
	fill,
	priority,
	quality,
	loader,
	unoptimized,
	sizes,
	style,
	alt,
	...rest
}: ImageProps) {
	if ((import.meta as ViteMeta).env.DEV && !fill && !(width && height)) {
		warn(`${src} needs width and height, or fill, to not shift the layout`)
	}
	// The route serves no SVG, which has nothing to resize either
	const routed = src.startsWith('https://') && !/\.svg($|[?#])/i.test(src)
	const load = loader ?? (routed ? routeLoader : undefined)
	const props: ComponentProps<'img'> = {
		decoding: 'async',
		loading: priority ? 'eager' : 'lazy',
		fetchPriority: priority ? 'high' : undefined,
		...rest,
		alt,
		width: fill ? undefined : width,
		height: fill ? undefined : height,
		style: fill ? { ...FILL, ...style } : style,
		src,
	}
	if (!load || unoptimized) {
		return { props }
	}
	const url = (w: number) => load({ src, width: w, quality })

	if (!sizes && !fill && width) {
		if ((import.meta as ViteMeta).env.DEV && width > MAX / 2) {
			warn(`${src} is wide: give it sizes, or it loads ${atLeast(width)}px on every screen`)
		}
		const [single, double] = [atLeast(width), atLeast(width * 2)]
		props.src = url(double)
		props.srcSet = single === double ? undefined : `${url(single)} 1x, ${url(double)} 2x`
		return { props }
	}

	if ((import.meta as ViteMeta).env.DEV && !sizes) {
		warn(`${src} has no sizes: 100vw is assumed`)
	}
	const widths = widthsFor(sizes ?? '100vw')
	props.sizes = sizes ?? '100vw'
	props.src = url(widths.at(-1)!)
	props.srcSet = widths.map((w) => `${url(w)} ${w}w`).join(', ')
	return { props }
}

/** An `<img>` with a `srcset` of the sizes `/_image` serves. */
export default function Image(image: ImageProps) {
	const { props } = getImageProps(image)
	if (image.priority) {
		// Keyed by React on srcset and sizes, so the <img> does not add a second one
		preload(props.src as string, {
			as: 'image',
			fetchPriority: 'high',
			imageSrcSet: props.srcSet,
			imageSizes: props.sizes,
			crossOrigin: props.crossOrigin ?? undefined,
			referrerPolicy: props.referrerPolicy,
		})
	}
	return <img {...props} alt={image.alt} />
}
