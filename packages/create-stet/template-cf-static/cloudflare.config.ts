import { defineConfig } from 'cf/config'

export default defineConfig({
	worker: {
		name: '{{name}}',
		compatibilityDate: '2026-12-26',
		observability: { enabled: true },
		// `stet()` adds the rest when it builds:
		// `.cloudflare/output/v1/workers/default/worker.config.json` shows it
	},
})
