// The vars and secrets of `wrangler.jsonc`
declare namespace Cloudflare {
	interface Env {
		PREVIEW_LIMIT: RateLimit
		/** `wrangler deploy --var`, for a preview that counts its visits. */
		NUMBERS_PREVIEW_HOSTNAME?: string
		CONTENT_SPACE_ID: string
		CONTENT_ENVIRONMENT: string
		CONTENT_DELIVERY_TOKEN?: string
		CONTENT_WEBHOOK_SECRET?: string
	}
}
