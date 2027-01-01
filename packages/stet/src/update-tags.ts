import { requestState, type Fresh, type RequestState } from './context.ts'
import { env, isUncachedRuntime } from './env.ts'
import { withResponseHeaders } from './gateway.ts'
import { encodeTags } from './revalidate-tags.ts'
import { enqueueRevalidation, isPurged, signingKey } from './revalidator.ts'
import { isValidTag } from './tags.ts'

const NAME = '__Host-stet-fresh'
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
			'updateTags can only be called while a POST, PUT, PATCH or DELETE request is handled, before its response is sent. Use revalidateTags elsewhere, such as in a webhook, queue or cron',
		)
	}
	const encoded = encodeTags(tags)
	// The build has no object, and `waku dev` no cache to get past
	if (isUncachedRuntime()) {
		if (env.REVALIDATOR) {
			await enqueueRevalidation(encoded)
		}
		return
	}
	await enqueueRevalidation(encoded)
	if (!encoded.length) {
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
		return `${NAME}=${payload}.${toBase64(String.fromCharCode(...new Uint8Array(signature)))}; Max-Age=${HELD_S + LATE_S}; ${ATTRIBUTES}`
	} catch (error) {
		console.error({
			message: 'updateTags without a cookie: the visitor may see the old data',
			error: String(error),
		})
	}
}

function parse(payload: string): Fresh | undefined {
	try {
		const [changedAt, tags] = JSON.parse(fromBase64(payload)) as [unknown, unknown]
		if (typeof changedAt === 'number' && (tags === null || Array.isArray(tags))) {
			if (tags === null || tags.every(isValidTag)) {
				return { changedAt, tags: tags && new Set(tags) }
			}
		}
	} catch {
		// Not ours
	}
}

async function isSigned(payload: string, signature: string) {
	let given: Uint8Array<ArrayBuffer>
	try {
		given = bytes(fromBase64(signature))
	} catch {
		// Not logged: a stranger could fill the log
		return false
	}
	try {
		return await crypto.subtle.verify('HMAC', await cookieKey(), given, bytes(payload))
	} catch (error) {
		console.warn({ message: 'updateTags cookie not verified', error: String(error) })
		return false
	}
}

const cookieValue = (request: Request) => {
	const header = request.headers.get('Cookie')
	if (!header?.includes(NAME)) {
		return
	}
	return header
		.split(/[;,]/)
		.map((pair) => pair.trim())
		.find((pair) => pair.startsWith(`${NAME}=`))
		?.slice(NAME.length + 1)
}

/** Takes up what the cookie says. True when it has ended, and is to be cleared. */
async function readCookie(state: RequestState, value: string) {
	const [payload = '', signature = ''] = value.split('.')
	const fresh = parse(payload)
	if (!fresh) {
		return false
	}
	// All that needs no call to the object comes first
	const age = (Date.now() - fresh.changedAt) / 1000
	if (age >= HELD_S + LATE_S || !(await isSigned(payload, signature))) {
		return false
	}
	const purged = await isPurged(fresh.tags && [...fresh.tags], fresh.changedAt)
	if (age >= HELD_S) {
		if (!purged) {
			console.warn({
				message: 'a change made with updateTags is still not purged after 10 minutes',
				tags: fresh.tags?.size ?? 'all',
			})
		}
		return true
	}
	if (!purged) {
		state.fresh = fresh
	}
	return purged
}

/** Runs `respond` with what the request's cookie says, and gives its response the new one. */
export function withFreshness(request: Request, respond: () => Promise<Response>) {
	const state: RequestState = { method: request.method, revision: 0 }
	return requestState.run(state, async () => {
		const value = isUncachedRuntime() ? undefined : cookieValue(request)
		const ended = value !== undefined && (await readCookie(state, value))
		const response = await respond()
		state.answered = true
		const cookie = state.saved
			? await toCookie(state.fresh!)
			: ended
				? `${NAME}=; Max-Age=0; ${ATTRIBUTES}`
				: undefined
		return cookie ? withResponseHeaders(response, new Headers({ 'Set-Cookie': cookie })) : response
	})
}
