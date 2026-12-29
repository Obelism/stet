import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({ dev: true }))
vi.mock('../src/env.ts', async (load) => ({
	...(await load<typeof import('../src/env.ts')>()),
	isDev: () => runtime.dev,
	isUncachedRuntime: () => runtime.dev,
}))

let data: typeof import('../src/define-data.ts')

/** What the Vite plugin puts at the top of a module. */
const mark = (name: string, value: object) => {
	;(globalThis as Record<symbol, unknown>)[Symbol.for(name)] = value
}
const runs = (file: string) => mark('stet.module', { file })
const changed = (...files: string[]) => mark('stet.changes', { files })

const define = (name: string) =>
	data.defineData({ name, maxAge: 1, tags: () => [], load: async () => 1 })

beforeEach(async () => {
	runtime.dev = true
	vi.resetModules()
	data = await import('../src/define-data.ts')
})
afterEach(() => {
	for (const name of ['stet.module', 'stet.changes']) {
		delete (globalThis as Record<symbol, unknown>)[Symbol.for(name)]
	}
})

describe('a name that is defined again', () => {
	it('is a reload under waku dev, when its file runs again', () => {
		runs('src/a.ts')
		define('a')
		runs('src/a.ts')
		expect(() => define('a')).not.toThrow()
	})

	it('is refused from the same file in one run', () => {
		runs('src/a.ts')
		define('a')
		expect(() => define('a')).toThrow('defined twice')
	})

	it('is refused from another file, naming both', () => {
		runs('src/a.ts')
		define('a')
		runs('src/b.ts')
		expect(() => define('a')).toThrow(
			'"a" is defined twice, in src/a.ts and in src/b.ts. Names have to be unique',
		)
	})

	it.each([['renamed or deleted'], ['edited, as the definition moved']])(
		'is fine from another file once the first was %s',
		() => {
			runs('src/a.ts')
			define('a')
			changed('src/a.ts', 'src/b.ts')
			runs('src/b.ts')
			expect(() => define('a')).not.toThrow()
		},
	)

	it('is refused from a new file while the first did not change', () => {
		runs('src/a.ts')
		define('a')
		changed('src/b.ts')
		runs('src/b.ts')
		expect(() => define('a')).toThrow('defined twice')
	})

	it('is refused in the built Worker', () => {
		runtime.dev = false
		runs('src/a.ts')
		define('a')
		runs('src/a.ts')
		expect(() => define('a')).toThrow('defined twice')
	})

	it('is told apart by the stack without the plugin', () => {
		define('a')
		expect(() => define('a')).toThrow(/defined twice, in .*define-data-reload\.test\.ts/)
	})
})

describe('a definition after the Worker started', () => {
	it('throws, with its name, file and what to do', () => {
		data.markStarted()
		runs('src/lib/late.ts')
		expect(() => define('late')).toThrow(
			/"late" in src\/lib\/late\.ts was defined after.*add `import '\.\/lib\/late'` to src\/stet\.ts/,
		)
		expect(data.registry.has('late')).toBe(false)
	})

	it('is fine for a known name that waku dev runs again', () => {
		runs('src/a.ts')
		define('a')
		data.markStarted()
		runs('src/a.ts')
		expect(() => define('a')).not.toThrow()
	})

	it('throws for a page that is first run for the request after a change', () => {
		runs('src/a.ts')
		define('a')
		data.markStarted()
		changed('src/pages/added.tsx')
		data.markStarted()
		runs('src/lib/late.ts')
		expect(() => define('late')).toThrow('then save that file again')
	})

	it('is fine once files changed under waku dev, until the next request', () => {
		data.markStarted()
		changed('src/b.ts')
		runs('src/b.ts')
		expect(() => define('b')).not.toThrow()
		data.markStarted()
		expect(() => define('c')).toThrow('after the Worker started')
	})
})

describe('a static app', () => {
	it('refuses a read at request time, before the source is asked', async () => {
		runtime.dev = false
		runs('src/lib/a.ts')
		const load = vi.fn(async () => 1)
		const get = data.defineData({ name: 'a', maxAge: 1, tags: () => [], load })
		data.setStatic(true)
		await expect(get({})).rejects.toThrow(
			/Data "a" of src\/lib\/a\.ts is read while a request is handled.*Remove static: true.*[^]*"RateLimiter": \{ "type": "durable-object"/,
		)
		expect(load).not.toHaveBeenCalled()
	})
})
