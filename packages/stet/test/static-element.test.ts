import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineData } from '../src/define-data.ts'
import { cacheFor, noStore } from '../src/render-cache.ts'
import { staticElementId } from '../src/static-element.ts'
import { env } from './cloudflare-workers.ts'
import { staticElement } from './waku-router-server.ts'

// Runs `load` in this isolate, as during a build
env.WAKU_INTERNAL_BUILD_TOKEN = 'build'

const get = defineData({
	name: 'static',
	maxAge: 1,
	tags: () => [],
	load: async () => 1,
})

afterEach(() => {
	delete staticElement.id
})

describe('a static element', () => {
	it('is named, without a warning', () => {
		const warn = vi.spyOn(console, 'warn')
		expect(staticElementId()).toBeUndefined()
		staticElement.id = 'slot/layout:/'
		expect(staticElementId()).toBe('slot/layout:/')
		expect(warn).not.toHaveBeenCalled()
		warn.mockRestore()
	})

	it('is asked for without a lasting effect on the stacks of errors', () => {
		const { stackTraceLimit } = Error
		staticElementId()
		expect(Error.stackTraceLimit).toBe(stackTraceLimit)
		expect(stackTraceLimit).toBeGreaterThan(0)
	})

	it.each(['slot/layout:/', 'slot/root', 'slot/slice:menu'])(
		'may not load data: %s',
		async (id) => {
			staticElement.id = id
			await expect(get(undefined)).rejects.toThrow(`static element "${id}"`)
		},
	)

	it('may not decide on caching, as later renders would not see it', () => {
		staticElement.id = 'slot/layout:/'
		expect(noStore).toThrow('noStore() cannot be called in the static element "slot/layout:/"')
		expect(() => cacheFor(5)).toThrow('cacheFor() cannot be called in the static element')
		staticElement.id = 'slot/page:/'
		expect(noStore).not.toThrow()
	})

	it('may load data when it is a page', async () => {
		staticElement.id = 'slot/page:/'
		await expect(get(undefined)).resolves.toBe(1)
	})
})
