import { AsyncLocalStorage } from 'node:async_hooks'
import { requestState, type Fresh, type RequestState } from './context.ts'
import { env, isUncachedRuntime } from './env.ts'
import { withResponseHeaders } from './gateway.ts'
import { encodeTags } from './revalidate-tags.ts'
import { enqueueRevalidation, isPurged, signingKey } from './revalidator.ts'

// Each save has its own name: tabs that save at once don't overwrite each other,
// and a slow response that clears an old cookie leaves a newer one
const PREFIX = '__Host-stet-fresh-'
const MAX_COOKIES = 8
const ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax'
const HELD_S = 600
// The browser keeps it this much longer, so that a purge that never came is logged
const LATE_S = 300
// With the name and attributes well under the 4 KB a browser takes
const MAX_PAYLOAD = 3000
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * `revalidateTags` for a change the visitor saves: until it is purged for
 * everyone, their requests read data with these tags from the source and render
 * cached pages live. Says so with a cookie on the response, so it is only for a
 * POST, PUT, PATCH or DELETE request, before its response is sent.
 */
export async function updateTags(tags: string[]) {
	const state = requestState.getStore()
	if (!state || state.answered || !UNSAFE.has(state.method)) {
		throw new Error(
			'updateTags can only be called while a POST, PUT, PATCH or DELETE request is handled, before its response is sent. Use revalidateTags elsewhere, such as in a queue or cron',
		)
	}
	const encoded = encodeTags(tags)
	// The build has no object, and `waku dev` no cache to get past
	const uncached = isUncachedRuntime()
	if (!uncached || env.REVALIDATOR) {
		await enqueueRevalidation(encoded)
	}
	if (uncached || !encoded.length) {
		return
	}
	const before = state.fresh
	state.fresh = {
		changedAt: Date.now(),
		tags:
			before && !before.tags
				? null
				: new Set([...(before?.tags ?? []), ...encoded.map((tag) => tag.toLowerCase())]),
	}
	state.saved = true
	state.revision++
}

let imported: CryptoKey | undefined

async function cookieKey() {
	imported ??= await crypto.subtle.importKey(
		'raw',
		await signingKey(),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign', 'verify'],
	)
	return imported
}

const toBase64 = (text: string) =>
	btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const fromBase64 = (text: string) => atob(text.replaceAll('-', '+').replaceAll('_', '/'))
const bytes = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0))

/** `undefined` when it can't be signed: the change is queued all the same. */
async function toCookie({ changedAt, tags }: Fresh) {
	const encode = (list: string[] | null) => toBase64(JSON.stringify([changedAt, list]))
	let payload = encode(tags && [...tags])
	if (payload.length > MAX_PAYLOAD) {
		payload = encode(null)
	}
	try {
		const signature = await crypto.subtle.sign('HMAC', await cookieKey(), bytes(payload))
		return `${PREFIX}${crypto.randomUUID().slice(0, 8)}=${payload}.${toBase64(String.fromCharCode(...new Uint8Array(signature)))}; Max-Age=${HELD_S + LATE_S}; ${ATTRIBUTES}`
	} catch (error) {
		console.error({
			message: 'updateTags without a cookie: the visitor may see the old data',
			error: String(error),
		})
	}
}

type Mark = { name: string; fresh: Fresh }

/** `undefined` for what this app didn't sign. Not logged: a stranger could fill the log. */
async function toMark(pair: string): Promise<Mark | undefined> {
	const [name = '', value = ''] = pair.split('=')
	const [payload = '', signature = ''] = value.split('.')
	try {
		const given = bytes(fromBase64(signature))
		if (
			given.length === 32 &&
			(await crypto.subtle.verify('HMAC', await cookieKey(), given, bytes(payload)))
		) {
			const [changedAt, tags] = JSON.parse(fromBase64(payload)) as [number, string[] | null]
			return { name, fresh: { changedAt, tags: tags && new Set(tags) } }
		}
	} catch {
		// Not ours, or the key can't be had
	}
}

async function readMarks(request: Request) {
	const header = request.headers.get('Cookie')
	if (!header?.includes(PREFIX) || !env.REVALIDATOR || isUncachedRuntime()) {
		return []
	}
	const pairs = header
		.split(/[;,]/)
		.map((pair) => pair.trim())
		.filter((pair) => pair.startsWith(PREFIX))
	const marks = await Promise.all(pairs.slice(-MAX_COOKIES).map(toMark))
	return marks.filter((mark) => mark !== undefined)
}

const merge = (marks: Mark[]): Fresh => ({
	changedAt: Math.max(...marks.map(({ fresh }) => fresh.changedAt)),
	tags: marks.some(({ fresh }) => !fresh.tags)
		? null
		: new Set(marks.flatMap(({ fresh }) => [...fresh.tags!])),
})

const arePurged = ({ tags, changedAt }: Fresh) => isPurged(tags && [...tags], changedAt)

/** Takes up what the cookies say. Returns those that have ended, and those that have not. */
async function readCookies(state: RequestState, request: Request) {
	const marks = await readMarks(request)
	const age = ({ fresh }: Mark) => (Date.now() - fresh.changedAt) / 1000
	const late = marks.filter((mark) => age(mark) >= HELD_S && age(mark) < HELD_S + LATE_S)
	const held = marks.filter((mark) => age(mark) < HELD_S)
	if (late.length) {
		const fresh = merge(late)
		if (!(await arePurged(fresh))) {
			console.warn({
				message: 'a change made with updateTags is still not purged after 10 minutes',
				tags: fresh.tags?.size ?? 'all',
			})
		}
	}
	if (held.length) {
		const fresh = merge(held)
		if (await arePurged(fresh)) {
			return { ended: marks, held: [] }
		}
		state.fresh = fresh
	}
	return { ended: late, held }
}

/** Runs `respond` with what the request's cookies say, and gives its response the new one. */
export function withFreshness(request: Request, respond: () => Promise<Response>) {
	const state: RequestState = {
		method: request.method,
		outside: AsyncLocalStorage.snapshot(),
		revision: 0,
	}
	return requestState.run(state, async () => {
		const { ended, held } = await readCookies(state, request)
		const response = await respond()
		state.answered = true
		const cookie = state.saved && (await toCookie(state.fresh!))
		const headers = new Headers()
		// The new cookie has what the held ones say
		for (const { name } of cookie ? [...ended, ...held] : ended) {
			headers.append('Set-Cookie', `${name}=; Max-Age=0; ${ATTRIBUTES}`)
		}
		if (cookie) {
			headers.append('Set-Cookie', cookie)
		}
		return headers.has('Set-Cookie') ? withResponseHeaders(response, headers) : response
	})
}
