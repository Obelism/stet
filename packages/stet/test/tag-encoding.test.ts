import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { collector, createCollector } from '../src/context.ts'
import { defineData, registry } from '../src/define-data.ts'
import { hardPurge } from '../src/purge.ts'
import { revalidateTags } from '../src/revalidate-tags.ts'
import { encodeTag, isValidTag } from '../src/tags.ts'
import { createWebhook } from '../src/webhook.ts'
import { env, exports } from './cloudflare-workers.ts'

// Vitest sets DEV, which would skip the cache
const runtime = vi.hoisted(() => ({ uncached: false, dev: true }))
vi.mock('../src/env.ts', async (load) => ({
	...(await load<typeof import('../src/env.ts')>()),
	isUncachedRuntime: () => runtime.uncached,
	isDev: () => runtime.dev,
}))

const RAW = ['product:café', 'a b,c', 'sale:50%']
const ENCODED = ['product:caf%C3%A9', 'a%20b%2Cc', 'sale:50%']

const enqueue = vi.fn<(tags: string[]) => Promise<void>>(async () => {})
const mark = vi.fn<(tags: string[]) => Promise<void>>(async () => {})
const purge = vi.fn<(tags: string[]) => Promise<void>>(async () => {})

beforeEach(() => {
	runtime.uncached = false
	runtime.dev = true
	env.REVALIDATOR = { getByName: () => ({ enqueue, mark }) }
	env.VERSION = { id: 'v' }
	exports.Data = exports.App = () => ({ purge })
	vi.clearAllMocks()
})

describe('encodeTag', () => {
	it('encodes only what a Cache-Tag can not hold', () => {
		expect(RAW.map(encodeTag)).toEqual(ENCODED)
		expect(ENCODED.map(encodeTag)).toEqual(ENCODED)
		expect(encodeTag('tab\there 👕')).toBe('tab%09here%20%F0%9F%91%95')
		expect(ENCODED.every(isValidTag)).toBe(true)
	})
	it('does not throw on half a surrogate pair', () => {
		expect(encodeTag('a\uD800b')).toBe('a%EF%BF%BDb')
	})
	it('leaves what is not a tag invalid', () => {
		expect(isValidTag(encodeTag(''))).toBe(false)
		// @ts-expect-error what untyped code may give
		expect(isValidTag(encodeTag(7))).toBe(false)
		expect(isValidTag(encodeTag('é'.repeat(200)))).toBe(false)
	})
})

describe('tags are encoded wherever they come in', () => {
	it('from defineData', () => {
		defineData({ name: 'encoded', maxAge: 1, tags: () => RAW, load: async () => 1 })
		expect(registry.get('encoded')!.tags(1, undefined)).toEqual(ENCODED)
	})

	it('from a load that the render does itself', async () => {
		const read = defineData({ name: 'own', maxAge: 1, tags: () => RAW, load: async () => 1 })
		exports.Data = () => ({
			fetch: async () => {
				throw new Error('lost')
			},
		})
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		const current = createCollector()
		await collector.run(current, () => read())
		expect([...current.tags]).toEqual(ENCODED)
	})

	it('from revalidateTags', async () => {
		await revalidateTags(RAW)
		expect(enqueue).toHaveBeenCalledWith(ENCODED)
	})

	it('from revalidateTags, naming the tag that can not be used', async () => {
		const long = 'é'.repeat(200)
		await expect(revalidateTags(['a', long])).rejects.toThrow(`Invalid cache tag: ${long}`)
		expect(enqueue).not.toHaveBeenCalled()
	})

	it('from hardPurge', async () => {
		await hardPurge(RAW)
		expect(mark).toHaveBeenCalledWith(ENCODED)
		expect(purge.mock.calls).toEqual([[ENCODED], [ENCODED]])
	})

	it('from a webhook', async () => {
		const webhook = createWebhook({ secret: () => 'secret', header: 'X-Sig', tags: () => RAW })
		const response = await webhook(
			new Request('https://shop.test/webhook', {
				method: 'POST',
				body: '{}',
				headers: { 'X-Sig': createHmac('sha256', 'secret').update('{}').digest('base64') },
			}),
		)
		expect(response.status).toBe(202)
		expect(enqueue).toHaveBeenCalledWith(ENCODED)
	})
})

describe('a load that fails under `waku dev` and in the build', () => {
	beforeEach(() => {
		runtime.uncached = true
	})

	it('throws what production throws, with the error as cause', async () => {
		const cause = new Error('Source answered 500')
		const read = defineData({
			name: 'failing',
			maxAge: 1,
			tags: () => [],
			load: async () => {
				throw cause
			},
		})
		await expect(read()).rejects.toMatchObject({
			name: 'DataUnavailableError',
			message: 'Data "failing" is unavailable: Error: Source answered 500',
			cause,
		})
	})

	it('does not look at tags in the build, where a static page has no use for them', async () => {
		runtime.dev = false
		const tags = vi.fn(() => [''])
		const read = defineData({ name: 'built', maxAge: 1, tags, load: async () => 1 })
		await expect(read()).resolves.toBe(1)
		expect(tags).not.toHaveBeenCalled()
	})

	it('throws the same in the build', async () => {
		runtime.dev = false
		const cause = new Error('down')
		const read = defineData({
			name: 'failing-build',
			maxAge: 1,
			tags: () => [],
			load: async () => {
				throw cause
			},
		})
		await expect(read()).rejects.toMatchObject({ name: 'DataUnavailableError', cause })
	})

	it.each<[string, string[]]>([
		['one too long', ['é'.repeat(200)]],
		['empty', ['']],
		['too many', Array.from({ length: 1001 }, (_, i) => `t${i}`)],
		['too long together', Array.from({ length: 20 }, (_, i) => `${i}${'x'.repeat(1000)}`)],
	])('refuses tags as production does: %s', async (label, tags) => {
		const read = defineData({ name: label, maxAge: 1, tags: () => tags, load: async () => 1 })
		await expect(read()).rejects.toMatchObject({
			name: 'DataUnavailableError',
			message: `Data "${label}" is unavailable: Error: Tags are invalid or exceed the Cache-Tag limits`,
		})
	})
})
