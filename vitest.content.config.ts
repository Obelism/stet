import { defineConfig } from 'vitest/config'

// Apart from `vitest.config.ts`: these read the published docs, over the network
export default defineConfig({
	test: { include: ['apps/docs/content-test/**/*.test.ts'] },
})
