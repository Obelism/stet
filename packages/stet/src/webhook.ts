import { enqueueRevalidation } from './revalidator.ts'
import { hmacVerifier, type HmacOptions, type WebhookVerify } from './signature.ts'
import type { Issue, StandardSchemaV1 } from './standard-schema.ts'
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

/** The keys can come from the payload too, as in a record: only those like a field name. */
function pathOf({ path = [] }: Issue) {
	const keys = path.map((segment) => {
		const key = typeof segment === 'object' ? segment.key : segment
		return typeof key === 'number' || (typeof key === 'string' && /^[a-z_]\w{0,31}$/i.test(key))
			? key
			: '*'
	})
	return keys.join('.').slice(0, 100) || '(root)'
}

function ownVerifier(verify: WebhookVerify) {
	let warned = false
	return async ({ text, request }: { text: string; request: Request }) => {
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
}

interface PayloadOptions<Payload> {
	/** A Standard Schema, such as of Zod or Valibot. What it refuses is answered with `400`. */
	schema?: StandardSchemaV1<unknown, Payload>
	/** Only says what changed: the payload is never stored. */
	tags: (payload: NoInfer<Payload>, headers: Headers) => string[]
}

// Interfaces, as compiler errors then name them instead of printing every property
interface HmacWebhook<Payload> extends PayloadOptions<Payload>, HmacOptions {
	verify?: never
}

interface VerifyWebhook<Payload>
	extends PayloadOptions<Payload>, Partial<Record<keyof HmacOptions, never>> {
	verify: WebhookVerify
}

export type WebhookOptions<Payload = unknown> = HmacWebhook<Payload> | VerifyWebhook<Payload>

/** An API route that checks a webhook's signature, then queues its tags as `revalidateTags` does. */
export function createWebhook<Payload = unknown>(options: WebhookOptions<Payload>) {
	const verify = options.verify ? ownVerifier(options.verify) : hmacVerifier(options)
	return async (request: Request) => {
		const body = await readBody(request)
		if (!body) {
			return new Response('Payload too large', { status: 413 })
		}
		const text = new TextDecoder().decode(body)
		if (!(await verify({ body, text, request }))) {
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
			if (options.schema) {
				const result = await options.schema['~standard'].validate(payload)
				if (result.issues) {
					// Never the messages, which may quote the payload
					const paths = result.issues.slice(0, 5).map(pathOf)
					return refusePayload(`refused by the schema at ${paths.join(', ')}`)
				}
				payload = result.value
			}
			tags = options.tags(payload as Payload, request.headers).map(encodeTag)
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
