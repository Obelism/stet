// At this path, as Content allows no other on a site of Obelism itself
// Content tells what was published. `createWebhook` of Stet does not fit: Content
// signs as Standard Webhooks does, which its SDK verifies.
import { createWebhookHandler } from '@obelism/content/webhooks'
import { hardPurge, revalidateTags } from '@obelism/stet'
import { env } from 'cloudflare:workers'
import { eventTags } from '../../../../cms/events.ts'

const MAX_BODY_BYTES = 1024 * 1024

/** The body, or nothing if it is too large. `Content-Length` alone can lie. */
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

export async function POST(request: Request) {
	const secret = env.CONTENT_WEBHOOK_SECRET
	if (!secret) {
		return new Response('No webhook secret is set', { status: 401 })
	}
	// The handler of the SDK reads any length
	const body = await readBody(request)
	if (!body) {
		return new Response('Payload too large', { status: 413 })
	}
	return createWebhookHandler({
		secret,
		onEvent: async (event) => {
			const { tags, gone } = eventTags(event)
			if (gone.length) {
				await hardPurge(gone)
			}
			if (tags.length) {
				await revalidateTags(tags)
			}
		},
	})(new Request(request.url, { method: 'POST', headers: request.headers, body }))
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
