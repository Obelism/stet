import { checkNumber } from './check-number.ts'
import { IMAGE_PATH, IMAGE_WIDTHS } from './image-shared.ts'

export type ImageFormat = 'avif' | 'webp' | 'other'

type LoaderResult = string | { url: string; init?: RequestInit }

/** One of `images.sources`: a host, and how to ask it for a size. */
export type ImageSource = {
	/** Exact host name, always over https. */
	host: string
	/** Only paths that start with this. @default '/' */
	pathPrefix?: string
	/** Search params of a source URL that are kept. All others are dropped. @default [] */
	params?: string[]
	/**
	 * A search param that names a version of the file. It is kept, and a URL with it
	 * is cached for a year.
	 */
	versionParam?: string
	/**
	 * The URL of `load` holds no key or signature, so a browser may be sent to it
	 * when the source fails. Without, it is sent to the source URL.
	 */
	publicUrl?: boolean
	/**
	 * The request for a resized image. `url` is checked and only has the kept params.
	 * `Accept` is set for the `format`, unless `init` has one. A source that picks
	 * the format by it needs a URL that differs per `format`.
	 */
	load: (request: {
		url: URL
		width: number
		quality?: number
		format: ImageFormat
	}) => LoaderResult
}

/** `images` of `defineStet`. */
export type ImageOptions = {
	/** Where images may come from. Any other URL is refused. */
	sources: ImageSource[]
	/** The qualities that can be asked for. @default [75] */
	qualities?: number[]
	/**
	 * Part of the cache key. Change it when a `load` or a source's answer changes:
	 * entries live up to a year, and across deployments. None by default.
	 */
	revision?: string
	/**
	 * Whether an image that is not cached may be made. `false` answers `429`. The
	 * request has the client's `CF-Connecting-IP` and no other headers. No limit by
	 * default.
	 */
	limit?: (request: Request) => boolean | Promise<boolean>
	/** Bytes a source may answer with. @default 4000000, 4 MB */
	maxBytes?: number
	/** Milliseconds a source may take, body included. @default 8000 */
	timeout?: number
}

export type ImageRequest = {
	source: ImageSource
	url: URL
	width: number
	quality?: number
	/** The same for every way of writing the same image: the cache key. */
	search: string
}

const TYPES = new Set(['image/avif', 'image/webp', 'image/jpeg', 'image/png', 'image/gif'])
/** Escapes a source may decode into another path than the one that was checked. */
const HIDDEN_PATH = /%(?:2e|2f|5c|25)/i
const YEAR = 31_536_000

/** For the log. A query can hold a signature or token. */
export const withoutQuery = (url: URL) => url.origin + url.pathname

// workerd's error for an address it can't fetch quotes all of it
const withoutSecrets = (error: unknown) =>
	String(error)
		.replace(/[?#][^\s'"]+/g, '?…')
		.replace(/\/\/[^/\s'"]*@/g, '//')

export function checkImageOptions({ maxBytes, timeout, qualities }: ImageOptions) {
	if (maxBytes !== undefined) {
		checkNumber('`images.maxBytes`', maxBytes, (n) => n >= 1, 'a number of bytes, at least 1')
	}
	if (timeout !== undefined) {
		checkNumber('`images.timeout`', timeout, (n) => n >= 1, 'a number of milliseconds, at least 1')
	}
	if (qualities === undefined) {
		return
	}
	if (!Array.isArray(qualities)) {
		throw new Error('`images.qualities` has to be an array of numbers')
	}
	// 0 would be left out of the cache key, and reach no `load`
	for (const quality of qualities) {
		checkNumber(
			'Each of `images.qualities`',
			quality,
			(n) => Number.isFinite(n) && n > 0,
			'a number above 0',
		)
	}
}

/** `undefined` for anything that is not exactly what the component asks for. */
export function parseImageRequest(
	{ searchParams }: URL,
	{ sources, qualities = [75] }: ImageOptions,
): ImageRequest | undefined {
	const names = [...searchParams.keys()]
	if (new Set(names).size !== names.length || names.some((n) => !['url', 'w', 'q'].includes(n))) {
		return
	}
	const raw = searchParams.get('url')
	const width = IMAGE_WIDTHS.find((w) => String(w) === searchParams.get('w'))
	const q = searchParams.get('q')
	const quality = q === null ? undefined : qualities.find((allowed) => String(allowed) === q)
	if (!raw || raw.length > 2048 || !width || (q !== null && quality === undefined)) {
		return
	}
	let url: URL
	try {
		url = new URL(raw)
	} catch {
		return
	}
	const source = sources.find(
		(candidate) =>
			url.hostname === candidate.host && url.pathname.startsWith(candidate.pathPrefix ?? '/'),
	)
	if (
		!source ||
		url.protocol !== 'https:' ||
		url.port ||
		url.username ||
		url.password ||
		HIDDEN_PATH.test(url.pathname)
	) {
		return
	}
	const kept = new URLSearchParams()
	for (const name of [...(source.params ?? []), source.versionParam ?? '']) {
		const value = url.searchParams.get(name)
		if (value !== null) {
			kept.set(name, value)
		}
	}
	url.search = kept.toString()
	url.hash = ''
	const search = new URLSearchParams({ url: url.href, w: String(width) })
	if (quality) {
		search.set('q', String(quality))
	}
	return { source, url, width, quality, search: `?${search}` }
}

export function acceptedFormat(accept: string | null): ImageFormat {
	const accepted = new Set(
		(accept ?? '')
			.toLowerCase()
			.split(',')
			.map((part) => part.split(';').map((piece) => piece.trim()))
			.filter((pieces) => !pieces.some((piece) => /^q=0(\.0*)?$/.test(piece)))
			.map((pieces) => pieces[0]),
	)
	if (!accepted.has('image/webp')) {
		return 'other'
	}
	return accepted.has('image/avif') ? 'avif' : 'webp'
}

// What a client of the format takes: `avif` is only chosen with WebP accepted too
const ACCEPT: Record<ImageFormat, string> = {
	avif: 'image/avif,image/webp,*/*',
	webp: 'image/webp,*/*',
	other: '*/*',
}

const SECURITY = {
	'X-Content-Type-Options': 'nosniff',
	'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'; sandbox",
}

export function refuse(status: number, maxAge = 0, extra?: Record<string, string>) {
	return new Response(null, {
		status,
		headers: {
			...SECURITY,
			'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'private, no-store',
			...extra,
		},
	})
}

async function readUpTo(response: Response, maxBytes: number) {
	if (Number(response.headers.get('Content-Length')) > maxBytes || !response.body) {
		await response.body?.cancel()
		return
	}
	const chunks: Uint8Array[] = []
	let size = 0
	const reader = response.body.getReader()
	for (;;) {
		const { done, value } = await reader.read()
		if (done) {
			break
		}
		size += value.byteLength
		if (size > maxBytes) {
			await reader.cancel()
			return
		}
		chunks.push(value)
	}
	const body = new Uint8Array(size)
	let at = 0
	for (const chunk of chunks) {
		body.set(chunk, at)
		at += chunk.byteLength
	}
	return body
}

export async function fetchImage(
	{ source, url, width, quality }: ImageRequest,
	format: ImageFormat,
	{ maxBytes = 4_000_000, timeout = 8000 }: ImageOptions,
) {
	// The browser can still try the source itself. The URL has passed the allowlist
	let fallback = url.href
	const sendToSource = (reason: string) => {
		console.warn({ message: 'image not served', reason, url: withoutQuery(url) })
		return refuse(302, 0, { Location: fallback })
	}

	let response: Response
	let body: Uint8Array<ArrayBuffer> | undefined
	try {
		const loaded = source.load({ url: new URL(url), width, quality, format })
		const target = typeof loaded === 'string' ? { url: loaded } : loaded
		if (source.publicUrl) {
			fallback = target.url
		}
		const headers = new Headers(target.init?.headers)
		if (!headers.has('Accept')) {
			headers.set('Accept', ACCEPT[format])
		}
		response = await fetch(target.url, {
			...target.init,
			headers,
			redirect: 'manual',
			signal: AbortSignal.timeout(timeout),
		})
		if (!response.ok) {
			await response.body?.cancel()
			if (response.status === 429 || response.status === 408 || response.status >= 500) {
				return sendToSource(`status ${response.status}`)
			}
			console.warn({ message: 'image refused', status: response.status, url: withoutQuery(url) })
			// Redirects end here too: they could leave the allowlist
			return response.status >= 400 ? refuse(404, 60) : refuse(502)
		}
		const type = response.headers.get('Content-Type')?.split(';')[0]!.trim().toLowerCase()
		if (!type || !TYPES.has(type)) {
			await response.body?.cancel()
			console.warn({ message: 'not an image', type, url: withoutQuery(url) })
			return refuse(502)
		}
		if (type === 'image/avif' && format !== 'avif') {
			await response.body?.cancel()
			return sendToSource('AVIF for a client without it')
		}
		body = await readUpTo(response, maxBytes)
		if (!body) {
			return sendToSource('too large')
		}

		// A versioned URL never changes its content
		const immutable =
			(!!source.versionParam && url.searchParams.has(source.versionParam)) ||
			/\bimmutable\b/i.test(response.headers.get('Cache-Control') ?? '')
		const answer = new Headers({
			...SECURITY,
			'Content-Type': type,
			'Content-Length': String(body.byteLength),
			'Cache-Control': immutable
				? `public, max-age=${YEAR}, immutable`
				: 'public, max-age=3600, stale-while-revalidate=86400',
			Vary: 'Accept',
		})
		const etag = response.headers.get('ETag')
		if (etag) {
			answer.set('ETag', etag)
		}
		return new Response(body, { headers: answer })
	} catch (error) {
		return sendToSource(withoutSecrets(error))
	}
}

/** `429` when the limit says so. A limit that fails lets the image through. */
export async function overLimit(url: string, ip: string | null, { limit }: ImageOptions) {
	if (!limit) {
		return
	}
	const request = new Request(url, { headers: ip ? { 'CF-Connecting-IP': ip } : {} })
	try {
		if (!(await limit(request))) {
			return refuse(429, 0, { 'Retry-After': '60' })
		}
	} catch (error) {
		console.warn({ message: 'image limit failed', error: withoutSecrets(error) })
	}
}

export const isImageRequest = (request: Request) => new URL(request.url).pathname === IMAGE_PATH
