import { enqueueRevalidation } from './revalidator.ts'
import { hmacVerifier, type HmacOptions, type WebhookVerify } from './signature.ts'
import { encodeTag, isValidTag } from './tags.ts'

const MAX_BODY_BYTES = 1024 * 1024

/** The whole body, or nothing if it is too large. Content-Length alone can lie. */
async function readBody(request: Request) {
	if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) {
		return
	}
	const chunks: ArrayBuffer[] = []
	let size = 0
	for await (const chunk of request.body ?? []) {
		size += chunk.byteLength
		if (size > MAX_BODY_BYTES) {
			return
		}
		chunks.push(new Uint8Array(chunk).buffer)
	}
	return new Blob(chunks).arrayBuffer()
}

/** Without the message, which may quote the payload. */
function placeOf(error: unknown) {
	if (!(error instanceof Error)) {
		return `a thrown ${typeof error}`
	}
	return [
		error.name,
		...(error.stack?.replace(error.message, '').match(/^\s+at .*$/gm) ?? []),
	].join('\n')
}

/** Only for a signed request, so a stranger can't fill the log. */
function refusePayload(error: string) {
	console.error({ message: 'webhook payload refused', error })
	return new Response('Invalid payload', { status: 400 })
}

export function createWebhook(
	options: {
		/** Only says what changed: the payload is never stored. */
		tags: (payload: unknown, headers: Headers) => string[]
	} & (
		| (HmacOptions & { verify?: never })
		| ({ verify: WebhookVerify } & { [Key in keyof HmacOptions]?: never })
	),
) {
	const verifyHmac = options.verify ? undefined : hmacVerifier(options)
	let warned = false
	const verifyOwn = async (verify: WebhookVerify, text: string, request: Request) => {
		try {
			// A result object or a string is no yes
			return (await verify(text, request)) === true
		} catch (error) {
			// Once: a stranger can make it throw
			if (!warned) {
				warned = true
				console.error({ message: 'webhook refused: verify threw', error: placeOf(error) })
			}
			return false
		}
	}
	return async (request: Request) => {
		const body = await readBody(request)
		if (!body) {
			return new Response('Payload too large', { status: 413 })
		}
		const text = new TextDecoder().decode(body)
		const verified = options.verify
			? await verifyOwn(options.verify, text, request)
			: await verifyHmac!(body, request.headers)
		if (!verified) {
			return new Response('Invalid signature', { status: 401 })
		}
		let payload: unknown
		try {
			payload = JSON.parse(text)
		} catch {
			// The error itself quotes the payload
			return refusePayload('not JSON')
		}
		let tags: string[]
		try {
			tags = options.tags(payload, request.headers).map(encodeTag)
		} catch (error) {
			return refusePayload(placeOf(error))
		}
		if (!tags.every(isValidTag)) {
			return refusePayload('a tag is empty, too long or not a string')
		}
		if (tags.length) {
			await enqueueRevalidation(tags)
		}
		return new Response('Accepted', { status: 202 })
	}
}
