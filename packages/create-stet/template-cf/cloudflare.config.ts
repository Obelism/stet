import { defineConfig } from 'cf/config'

export default defineConfig({
	worker: {
		name: '{{name}}',
		compatibilityDate: '2026-12-26',
		observability: { enabled: true },
		// `stet()` adds the cache, KV namespace and bindings when it builds:
		// `.cloudflare/output/v1/workers/default/worker.config.json` shows them

		// Creates the Durable Objects Stet uses. Removing a line does not delete one
		exports: {
			RateLimiter: { type: 'durable-object', storage: 'sqlite' },
			Revalidator: { type: 'durable-object', storage: 'sqlite' },
		},
	},
})
