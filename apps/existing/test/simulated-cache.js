// A simulation of Workers Cache, which does not run locally, by the rules
// measured in docs/platform-findings.md. The main module of the tests' Worker:
// the built app, with `App` and `Data` behind the simulated cache.
import { WorkerEntrypoint } from 'cloudflare:workers'
import * as built from './worker.js'

export * from './worker.js'

const stored = new Map()
const ever = []
const calls = { invalidate: 0, purge: 0 }
const refreshing = new Set()

function lifetime(headers) {
	const value =
		headers.get('Cloudflare-CDN-Cache-Control') ?? headers.get('Cache-Control') ?? undefined
	const seconds = (name) => {
		const found = new RegExp(`(?:^|,)\\s*${name}=(\\d+)`).exec(value ?? '')
		return found ? Number(found[1]) : undefined
	}
	return {
		maxAge: /private|no-store|no-cache/.test(value) ? undefined : seconds('max-age'),
		swr: seconds('stale-while-revalidate') ?? 0,
		// Left out, a stale answer is served on errors without limit
		staleIfError: seconds('stale-if-error') ?? Infinity,
	}
}

const storable = (response) =>
	(response.status === 200 || response.status === 404) &&
	!response.headers.has('Set-Cookie') &&
	lifetime(response.headers).maxAge !== undefined

function answer(status, headers, body, cacheStatus) {
	const visible = new Headers(headers)
	visible.delete('Cache-Tag')
	visible.delete('Cloudflare-CDN-Cache-Control')
	visible.set('Cf-Cache-Status', cacheStatus)
	return new Response(body, { status, headers: visible })
}

const deliver = (entry, cacheStatus) => answer(entry.status, entry.headers, entry.body, cacheStatus)

async function keep(key, about, response, cacheStatus) {
	const body = await response.arrayBuffer()
	if (storable(response)) {
		const headers = [...response.headers]
		stored.set(key, { ...about, status: response.status, headers, body, storedAt: Date.now() })
		ever.push({ ...about, body: new TextDecoder().decode(body) })
	} else {
		stored.delete(key)
		cacheStatus = 'BYPASS'
	}
	return answer(response.status, response.headers, body, cacheStatus)
}

/** `past` is how long the entry has been stale. */
async function revalidate(key, entry, about, request, run, past) {
	const { swr, staleIfError } = lifetime(new Headers(entry.headers))
	const headers = new Headers(request.headers)
	const etag = new Headers(entry.headers).get('ETag')
	if (etag) {
		headers.set('If-None-Match', etag)
	}
	let response
	let failure
	try {
		response = await run(new Request(request, { headers }))
	} catch (error) {
		failure = error
	}
	if (!response || response.status >= 500) {
		if (past < swr + staleIfError) {
			return deliver(entry, 'STALE')
		}
		if (!response) {
			throw failure
		}
		return answer(response.status, response.headers, response.body, 'EXPIRED')
	}
	if (response.status === 304) {
		// It updates `Cache-Control` and nothing else
		const updated = new Headers(entry.headers)
		updated.set('Cache-Control', response.headers.get('Cache-Control'))
		Object.assign(entry, { headers: [...updated], storedAt: Date.now(), invalid: false })
		return deliver(entry, 'REVALIDATED')
	}
	return keep(key, about, response, 'EXPIRED')
}

async function serve(entrypoint, request, ctx, run) {
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return run(request)
	}
	const about = { entrypoint, props: ctx.props, url: request.url }
	const key = JSON.stringify([entrypoint, ctx.props, request.method, request.url])
	const entry = stored.get(key)
	if (!entry) {
		return keep(key, about, await run(request), 'MISS')
	}
	const { maxAge, swr } = lifetime(new Headers(entry.headers))
	const age = (Date.now() - entry.storedAt) / 1000
	if (!entry.invalid && age < maxAge) {
		return deliver(entry, 'HIT')
	}
	const past = Math.max(age - maxAge, 0)
	if (past < swr) {
		if (!refreshing.has(key)) {
			refreshing.add(key)
			ctx.waitUntil(
				revalidate(key, entry, about, request, run, past)
					.catch((error) => console.error(error))
					.finally(() => refreshing.delete(key)),
			)
		}
		return deliver(entry, 'UPDATING')
	}
	return revalidate(key, entry, about, request, run, past)
}

/** One call of the platform takes 100 tags. */
function drop(entrypoint, mode, target) {
	calls[mode] += target === 'everything' ? 1 : Math.ceil(target.length / 100)
	const tags = target === 'everything' ? undefined : target.map((tag) => tag.toLowerCase())
	for (const [key, entry] of stored) {
		const own = new Headers(entry.headers).get('Cache-Tag')?.toLowerCase().split(',')
		if (entry.entrypoint === entrypoint && (!tags || own?.some((tag) => tags.includes(tag)))) {
			if (mode === 'purge') {
				stored.delete(key)
			} else {
				entry.invalid = true
			}
		}
	}
}

const cached = (entrypoint, Entrypoint) =>
	class extends WorkerEntrypoint {
		fetch(request) {
			return serve(entrypoint, request, this.ctx, (inner) =>
				new Entrypoint(this.ctx, this.env).fetch(inner),
			)
		}
		invalidate(target) {
			drop(entrypoint, 'invalidate', target)
		}
		purge(target) {
			drop(entrypoint, 'purge', target)
		}
	}

export const App = cached('App', built.App)
export const Data = cached('Data', built.Data)

function control({ pathname, searchParams }) {
	const entrypoint = searchParams.get('entrypoint')
	if (pathname === '/__simulation/state') {
		const decoder = new TextDecoder()
		return Response.json({
			stored: [...stored.values()].map(({ entrypoint, url, body }) => ({
				entrypoint,
				url,
				body: decoder.decode(body),
			})),
			ever,
			calls,
			refreshing: refreshing.size,
		})
	}
	for (const [key, entry] of stored) {
		if (entry.entrypoint !== entrypoint) {
			continue
		}
		if (pathname === '/__simulation/evict') {
			stored.delete(key)
		} else {
			entry.storedAt -= Number(searchParams.get('seconds')) * 1000
		}
	}
	return new Response(null, { status: 204 })
}

export default {
	fetch(request, env, ctx) {
		const url = new URL(request.url)
		return url.pathname.startsWith('/__simulation/')
			? control(url)
			: built.default.fetch(request, env, ctx)
	},
}
