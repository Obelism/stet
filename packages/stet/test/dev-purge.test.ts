import { describe, expect, it } from 'vitest'
import { appCache, dataCache, hardPurge } from '../src/purge.ts'

// Vitest sets DEV, as `waku dev` does: there is no cache and no cache API
describe('purging under waku dev', () => {
	it('does nothing, so revalidations do not fail and retry', async () => {
		await expect(dataCache().invalidate(['a'])).resolves.toBeUndefined()
		await expect(appCache().purge('everything')).resolves.toBeUndefined()
		await expect(hardPurge(['a'])).resolves.toBeUndefined()
	})
})
