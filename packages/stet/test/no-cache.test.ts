import { describe, expect, it } from 'vitest'
import { purgeOwnCache } from '../src/purge.ts'

// As under `wrangler dev`: `cache` is there, without its methods
describe('purging without Workers Cache', () => {
	it.each(['purge', 'invalidate'] as const)('says what to check on %s', async (mode) => {
		await expect(purgeOwnCache(mode, ['a'])).rejects.toThrow(
			/^\[stet\] No Workers Cache here.*wrangler dev.*"cache"/s,
		)
	})
})
