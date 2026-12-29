import { env } from 'cloudflare:workers'
import { createWebhook } from '@obelism/stet'

export const POST = createWebhook({
	secret: () => env.WEBHOOK_SECRET,
	header: 'X-Shopify-Hmac-Sha256',
	tags: (payload) => {
		const { handle } = Object(payload) as { handle?: unknown }
		if (typeof handle !== 'string') {
			throw new Error('Missing handle')
		}
		return [`product:${handle}`]
	},
})
