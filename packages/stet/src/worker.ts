import { WorkerEntrypoint } from 'cloudflare:workers'
import { declared, files, srcDir, isStatic } from 'virtual:stet/pages'
import { bypassMatcher } from './bypass.ts'
import { collector, createCollector, requestState } from './context.ts'
import type { StetOptions } from './define-stet.ts'
import { markStarted, setStatic } from './define-data.ts'
import {
	entrypoints,
	env,
	isDev,
	isUncachedRuntime,
	neverRan,
	RAN_HEADER,
	REFUSED_HEADER,
	type AppProps,
	type ImageProps,
} from './env.ts'
import { withResponseHeaders } from './gateway.ts'
import {
	acceptedFormat,
	checkImageOptions,
	fetchImage,
	isImageRequest,
	overLimit,
	parseImageRequest,
	refuse,
	withoutQuery,
	type ImageOptions,
} from './image-route.ts'
import { IMAGE_PATH } from './image-shared.ts'
import {
	decidePageHeaders,
	isMarkedPrivate,
	whyNotCached,
	withoutVaryOnEtags,
} from './page-headers.ts'
import { PurgeableEntrypoint } from './purge.ts'
import { setPurgeBudget, settling as settlingOf, setSettle, suspectPage } from './revalidator.ts'
import { watchRenderErrors } from './render-errors.ts'
import {
	catchAllWarnings,
	hasPolicy,
	overlapWarnings,
	pageRoutes,
	toPageRequest,
} from './routes.ts'
import { matchesEtag, sha256 } from './serialize.ts'
import { withFreshness } from './update-tags.ts'

export { Data } from './data-entrypoint.ts'
export type { GatewayResult, StetOptions } from './define-stet.ts'
export type { ImageOptions, ImageSource } from './image-route.ts'
export { RateLimiter } from './rate-limiter.ts'
export { Revalidator } from './revalidator.ts'

type Page = NonNullable<ReturnType<typeof toPageRequest>>

const isPayloadRequest = (request: Request) => new URL(request.url).pathname.startsWith('/RSC/')

/** What a log line says of a page: never its query. */
const logFields = ({ path, request }: Page) => ({
	path,
	...(isPayloadRequest(request) && { payload: true }),
})

type Waku = { fetch: (request: Request, env?: unknown) => Response | Promise<Response> }

/** Bump when a cached image response of this package would now be different. */
const IMAGE_REVISION = 2
/** On the way to `Images` only. Not part of its cache key. */
const CLIENT_HEADER = 'X-Image-Client'

/** A declared type: the classes' own has the protected members of their base. */
type Entrypoint<Class, Props> = new (ctx: ExecutionContext<Props>, env: unknown) => Class

/** For a Worker entry of your own: export its `handler` and entrypoints. */
export function createWorker(options: StetOptions & { waku: Waku }) {
	setStatic(isStatic)
	const { waku } = options
	const pages = pageRoutes(files, declared, options.pages)
	const shouldBypass = bypassMatcher(options.bypass)
	// In `waku dev` and the build, not in production's logs
	if (isUncachedRuntime()) {
		for (const warning of [
			...overlapWarnings(srcDir, declared, options.pages),
			...catchAllWarnings(srcDir, pages),
		]) {
			console.warn(warning)
		}
	}
	watchRenderErrors()
	if (options.purgeBudget) {
		setPurgeBudget(options.purgeBudget)
	}
	setSettle(options.settle ?? 30)
	if (options.images) {
		checkImageOptions(options.images)
	}

	class App extends PurgeableEntrypoint<AppProps> {
		override async fetch(request: Request) {
			markStarted()
			const page = toPageRequest(request, pages)
			if (!page) {
				return new Response('Not a cached page', {
					status: 500,
					headers: { 'Cache-Control': 'private, no-store', [RAN_HEADER]: '1' },
				})
			}
			// Only the cache sends this here, to refresh what it has
			const ifNoneMatch = request.headers.get('If-None-Match')
			// A 5xx makes the cache keep serving the good page
			const keepCached = (extra?: Record<string, string>) =>
				new Response('Refresh failed', {
					status: 503,
					headers: { 'Cache-Control': 'private, no-store', [RAN_HEADER]: '1', ...extra },
				})

			const current = createCollector()
			let response: Response
			let body: ArrayBuffer | null
			const startedAt = Date.now()
			try {
				// Buffered: only a finished render can be judged cacheable
				;[response, body] = await collector.run(current, async () => {
					const rendered = await waku.fetch(request, this.env)
					return [rendered, rendered.body && (await rendered.arrayBuffer())] as const
				})
			} catch (error) {
				if (!ifNoneMatch) {
					throw error
				}
				console.error({
					message: 'page refresh failed',
					...logFields(page),
					reason: 'render threw',
					error: String(error),
				})
				return keepCached()
			}
			if (ifNoneMatch && (current.renderError || response.status >= 500)) {
				// Without the error: Waku has logged what it caught
				console.error({
					message: 'page refresh failed',
					...logFields(page),
					reason: current.renderError ? 'render error' : `status ${response.status}`,
				})
				return keepCached()
			}
			if (ifNoneMatch && current.noStore) {
				console.info({ message: 'page refresh refused by noStore()', ...logFields(page) })
				return keepCached({ [REFUSED_HEADER]: '1' })
			}

			const headers = new Headers(response.headers)
			headers.delete('Cache-Tag')
			headers.delete('Cloudflare-CDN-Cache-Control')
			headers.delete('ETag')
			headers.set(RAN_HEADER, '1')
			// A 200 that the adapter saw nothing of may hide a `notFound`
			const intent = current.intent ?? (response.status === 200 ? 'unresolved' : 'none')
			const isPayload = isPayloadRequest(request)
			const tags = [...current.tags]
			// Asked after the render, so a change during it is seen
			// Also asked for a degraded render, which may be built from what was just removed
			const asked = current.settling ? undefined : (await settlingOf(tags)).window
			const unknown = current.unknown || !!asked?.unavailable
			const settling =
				current.settling ||
				(!current.degraded && !asked?.unavailable && suspectPage(asked, startedAt))
			const removed = current.removed || !!asked?.resetAt
			const outcome = {
				status: isPayload && intent !== 'none' ? intent : response.status,
				hasSetCookie: headers.has('Set-Cookie'),
				markedPrivate: isMarkedPrivate(response.headers),
				renderError: current.renderError,
				versionMatches: this.ctx.props.version === env.VERSION.id,
				tags,
				degraded: current.degraded,
				settling,
				unknown,
				removed,
				noStore: current.noStore,
				cacheFor: current.cacheFor,
			}
			const decided = decidePageHeaders(outcome, page.policy)
			const why = whyNotCached(outcome)
			if (why) {
				const log = why.expected ? console.info : console.warn
				log({
					message: 'page not cached',
					...logFields(page),
					reason: why.reason,
					status: outcome.status,
					tags: tags.length,
					degraded: current.degraded,
					settling,
					unknown,
					removed,
					cacheFor: current.cacheFor,
				})
			}
			for (const [name, value] of Object.entries(decided)) {
				headers.set(name, value)
			}
			const vary = withoutVaryOnEtags(headers.get('Vary'))
			if (vary) {
				headers.set('Vary', vary)
			} else {
				headers.delete('Vary')
			}
			// Cached with the page, so an old one says what it was built from
			if (
				options.debugDataReads &&
				(settling || unknown || current.degraded) &&
				current.reads.length
			) {
				headers.set('X-Data-Reads', current.reads.join(', '))
			}
			if (!why) {
				// A 304 only updates `Cache-Control`: another lifetime or other tags
				// need an ETag of their own
				const stored = [decided['Cloudflare-CDN-Cache-Control'], ...[...tags].sort()].join()
				const etag = `"${await sha256(body ?? '')}-${(await sha256(stored)).slice(0, 8)}"`
				headers.set('ETag', etag)
				if (matchesEtag(ifNoneMatch, etag)) {
					// Every header again: a 304 can only overwrite them
					return new Response(null, { status: 304, headers })
				}
			}
			return new Response(body, { status: response.status, headers })
		}
	}

	/** `undefined` when the App entrypoint did not run or broke. */
	async function cached(page: Page, original: Request) {
		const { request } = page
		const props = { version: env.VERSION.id, host: new URL(request.url).host }
		try {
			const response = await entrypoints.App({ props }).fetch(request)
			if (neverRan(response)) {
				console.warn({
					message: 'page entrypoint did not run',
					...logFields(page),
					status: response.status,
				})
				await response.body?.cancel()
				return
			}
			// Here only when the cache has nothing left to serve instead
			if (response.headers.has(REFUSED_HEADER)) {
				await response.body?.cancel()
				const own = await waku.fetch(original, env)
				const uncached = new Response(own.body, own)
				uncached.headers.set('Cache-Control', 'private, no-store')
				return uncached
			}
			const visible = new Response(response.body, response)
			visible.headers.delete(RAN_HEADER)
			// Cloudflare compresses no response without a type
			if (isPayloadRequest(request) && !visible.headers.has('Content-Type')) {
				visible.headers.set('Content-Type', 'text/x-component')
			}
			// Only a page that can be cached has one
			const etag = visible.headers.get('ETag')?.replace(/^W\//, '')
			if (etag) {
				// Weak: Cloudflare may compress what the browser gets
				visible.headers.set('ETag', `W/${etag}`)
				if (visible.status === 200 && matchesEtag(original.headers.get('If-None-Match'), etag)) {
					await visible.body?.cancel()
					for (const name of ['Content-Type', 'Content-Length', 'Content-Encoding']) {
						visible.headers.delete(name)
					}
					return new Response(null, { status: 304, headers: visible.headers })
				}
			}
			return visible
		} catch (error) {
			console.warn({ message: 'page entrypoint failed', ...logFields(page), error: String(error) })
		}
	}

	/** What the cached page would show, apart from the data. Nothing of it is stored. */
	async function renderFresh({ request }: Page) {
		const response = await waku.fetch(request, env)
		const live = new Response(response.body, response)
		for (const name of ['ETag', 'Cache-Tag', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control']) {
			live.headers.delete(name)
		}
		live.headers.set('Cache-Control', 'private, no-store')
		if (isPayloadRequest(request) && !live.headers.has('Content-Type')) {
			live.headers.set('Content-Type', 'text/x-component')
		}
		return live
	}

	/** With `run_worker_first`, what is served as a file arrives here too. */
	async function staticFile(request: Request) {
		if (
			env.ASSETS &&
			(request.method === 'GET' || request.method === 'HEAD') &&
			// A route with a policy renders on request, so it is never a file
			!hasPolicy(request, pages)
		) {
			const asset = await env.ASSETS.fetch(request)
			if (asset.status !== 404) {
				return asset
			}
		}
	}

	/** Under `bypass` pages render live, so only a file that is not one is served. */
	async function liveFile(request: Request) {
		if (new URL(request.url).pathname.startsWith('/RSC/')) {
			return
		}
		// A `304` would not say whether it is a page
		const headers = new Headers(request.headers)
		headers.delete('If-None-Match')
		headers.delete('If-Modified-Since')
		const file = await staticFile(new Request(request.url, { method: request.method, headers }))
		if (file?.ok && !file.headers.get('Content-Type')?.startsWith('text/html')) {
			return file
		}
	}

	const warned = new Set<string>()

	/** `waku dev` has no cache, so it says what would keep a page out of one. */
	async function devRender(page: Page) {
		const response = await waku.fetch(page.request, env)
		const redirect = response.status >= 300 && response.status < 400
		if (response.headers.has('Set-Cookie') && !redirect && !warned.has(page.path)) {
			warned.add(page.path)
			console.warn({
				message: 'page would not be cached when deployed',
				...logFields(page),
				reason: 'Set-Cookie',
			})
		}
		return response
	}

	async function route(request: Request) {
		// The build asks for its static files by a path a catch-all page matches too
		if (env.WAKU_INTERNAL_BUILD_TOKEN) {
			return waku.fetch(request, env)
		}
		const page = toPageRequest(request, pages)
		if (isUncachedRuntime()) {
			// Rebuilt without a cache too, so a page reads what it would when deployed
			if (!page || shouldBypass?.(request)) {
				return waku.fetch(request, env)
			}
			return isDev() ? devRender(page) : waku.fetch(page.request, env)
		}
		if (shouldBypass?.(request)) {
			return (await liveFile(request)) ?? waku.fetch(request, env)
		}
		if (page && requestState.getStore()?.fresh) {
			return renderFresh(page)
		}
		const response = page ? await cached(page, request) : await staticFile(request)
		return response ?? waku.fetch(request, env)
	}

	/** Cached by Workers Cache, per URL and format, across deployments. */
	class Images extends WorkerEntrypoint<unknown, ImageProps> {
		override async fetch(request: Request) {
			const url = new URL(request.url)
			const images = options.images!
			const image =
				url.host === 'images' && url.pathname === IMAGE_PATH
					? parseImageRequest(url, images)
					: undefined
			if (!image) {
				console.warn({ message: 'image entrypoint got another request', url: withoutQuery(url) })
			}
			// Here only what the cache does not have arrives
			const response = image
				? ((await overLimit(request.url, request.headers.get(CLIENT_HEADER), images)) ??
					(await fetchImage(image, this.ctx.props.format, images)))
				: refuse(400)
			response.headers.set(RAN_HEADER, '1')
			return response
		}
	}

	async function serveImage(request: Request, images: ImageOptions) {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return refuse(405, 0, { Allow: 'GET, HEAD' })
		}
		const image = parseImageRequest(new URL(request.url), images)
		if (!image) {
			return refuse(400)
		}
		const format = acceptedFormat(request.headers.get('Accept'))
		let response: Response | undefined
		if (!isUncachedRuntime()) {
			// Only the image and its format make the key: no cookies, no client headers
			const headers = new Headers()
			const ip = request.headers.get('CF-Connecting-IP')
			if (images.limit && ip) {
				headers.set(CLIENT_HEADER, ip)
			}
			const etag = request.headers.get('If-None-Match')
			if (etag) {
				headers.set('If-None-Match', etag)
			}
			const inner = new Request(`https://images${IMAGE_PATH}${image.search}`, { headers })
			try {
				const props = { format, revision: `${IMAGE_REVISION}:${images.revision ?? ''}` }
				response = await entrypoints.Images!({ props }).fetch(inner)
				// A 400 for what was just accepted: it got another request
				if (neverRan(response) || response.status === 400) {
					await response.body?.cancel()
					response = undefined
				}
			} catch (error) {
				console.warn({ message: 'image entrypoint failed', error: String(error) })
			}
		}
		response ??=
			(await overLimit(request.url, request.headers.get('CF-Connecting-IP'), images)) ??
			(await fetchImage(image, format, images))
		const visible = new Response(request.method === 'HEAD' ? null : response.body, response)
		visible.headers.delete(RAN_HEADER)
		if (request.method === 'HEAD') {
			await response.body?.cancel()
		}
		return visible
	}

	const handler = {
		async fetch(request: Request, _env: unknown, ctx: ExecutionContext) {
			markStarted()
			// Before the hook: an image gets no cookies and no other headers
			if (options.images && isImageRequest(request)) {
				return serveImage(request, options.images)
			}
			return withFreshness(request, async () => {
				// The build asks for its static files through here
				const hook = env.WAKU_INTERNAL_BUILD_TOKEN ? undefined : options.onRequest
				const result = await hook?.(request, ctx)
				if (result instanceof Response) {
					return withResponseHeaders(result)
				}
				const response = await route(request)
				return result?.responseHeaders
					? withResponseHeaders(response, result.responseHeaders)
					: response
			})
		},
	}

	return {
		App: App as Entrypoint<PurgeableEntrypoint<AppProps>, AppProps>,
		Images: Images as Entrypoint<WorkerEntrypoint<unknown, ImageProps>, ImageProps>,
		handler,
	}
}
