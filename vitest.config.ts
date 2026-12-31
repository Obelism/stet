import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		// A busy machine stalls a test of milliseconds for longer than the defaults
		testTimeout: 60_000,
		hookTimeout: 60_000,
		include: [
			'packages/*/test/**/*.test.ts',
			'apps/shop/test/**/*.test.ts',
			'apps/docs/test/**/*.test.ts',
		],
		alias: {
			'@obelism/stet/worker': fileURLToPath(
				new URL('./packages/stet/src/worker.ts', import.meta.url),
			),
			'@obelism/stet/image': fileURLToPath(
				new URL('./packages/stet/src/image.tsx', import.meta.url),
			),
			'@obelism/stet': fileURLToPath(new URL('./packages/stet/src/index.ts', import.meta.url)),
			'@': fileURLToPath(new URL('./apps/shop/src', import.meta.url)),
			'virtual:stet/pages': fileURLToPath(
				new URL('./packages/stet/test/virtual-pages.ts', import.meta.url),
			),
			'virtual:stet/build-enhancers': fileURLToPath(
				new URL('./packages/stet/test/build-enhancers.ts', import.meta.url),
			),
			'virtual:stet/waku-adapter': fileURLToPath(
				new URL('./packages/stet/test/waku-adapter.ts', import.meta.url),
			),
			'waku/router/server': fileURLToPath(
				new URL('./packages/stet/test/waku-router-server.ts', import.meta.url),
			),
			'cloudflare:workers': fileURLToPath(
				new URL('./packages/stet/test/cloudflare-workers.ts', import.meta.url),
			),
		},
	},
})
