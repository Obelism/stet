import { cache, WorkerEntrypoint } from 'cloudflare:workers'
import { entrypoints, env, isUncachedRuntime } from './env.ts'
import type { PurgeTarget } from './revalidation.ts'
import { chunkTags, encodeTag } from './tags.ts'

/** Acts on the cache of the entrypoint it is called from. */
export async function purgeOwnCache(mode: 'purge' | 'invalidate', target: PurgeTarget) {
	// Local or deployed can't be told apart here, so this fails in both
	if (typeof cache?.[mode] !== 'function') {
		throw new Error(
			'[stet] No Workers Cache here, nothing to purge. Under `wrangler dev` that is expected. Deployed, check the "cache" block of the Wrangler config: `npx @obelism/stet config` shows what Stet adds.',
		)
	}
	const calls =
		target === 'everything'
			? [{ purgeEverything: true }]
			: chunkTags(target).map((tags) => ({ tags }))
	for (const options of calls) {
		const result = await cache[mode](options)
		if (!result.success) {
			throw new Error(`Cache ${mode} refused: ${JSON.stringify(result.errors)}`)
		}
	}
}

/** Purges are scoped to an entrypoint, so each cached one offers them over RPC. */
export class PurgeableEntrypoint<Props> extends WorkerEntrypoint<unknown, Props> {
	invalidate(target: PurgeTarget) {
		return purgeOwnCache('invalidate', target)
	}

	purge(target: PurgeTarget) {
		return purgeOwnCache('purge', target)
	}
}

// `waku dev` has no cache and no cache API
const nothingCached = { invalidate: async () => {}, purge: async () => {} }

export const dataCache = () =>
	isUncachedRuntime()
		? nothingCached
		: entrypoints.Data({ props: { name: '', version: 0, args: '' } })
export const appCache = () =>
	isUncachedRuntime() ? nothingCached : entrypoints.App({ props: { version: '', host: '' } })

/**
 * Removes at once, so nothing stale is left to fall back on. Skips the purge
 * budget. Throws after purging when the removal could not be recorded, as a
 * fallback copy could then still be served: call it again.
 */
export async function hardPurge(given: string[]) {
	const tags = given.map(encodeTag)
	let unrecorded: unknown
	// First, so that a failing source finds it once the cache is empty
	if (!isUncachedRuntime()) {
		try {
			await env.REVALIDATOR.getByName('revalidator').mark(tags)
		} catch (error) {
			unrecorded = error
		}
	}
	await dataCache().purge(tags)
	await appCache().purge(tags)
	if (unrecorded) {
		throw unrecorded
	}
}
