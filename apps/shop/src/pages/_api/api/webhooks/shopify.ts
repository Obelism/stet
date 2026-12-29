import { createWebhook } from '@obelism/stet'

import { env } from '@/lib/env'
import { shopifyTags } from '@/lib/webhook'

export const POST = createWebhook({
	secret: () => env.SHOPIFY_WEBHOOK_SECRET,
	header: 'X-Shopify-Hmac-Sha256',
	tags: shopifyTags,
})
