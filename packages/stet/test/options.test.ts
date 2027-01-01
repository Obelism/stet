import { describe, expect, it } from 'vitest'
import { defineData } from '../src/define-data.ts'
import type { ImageOptions } from '../src/image-route.ts'
import { createSourceFetch } from '../src/rate-limiter.ts'
import type { PagePolicy } from '../src/routes.ts'
import { createWorker } from '../src/worker.ts'
import { files } from './virtual-pages.ts'

files.push('./pages/a.tsx')

const waku = { fetch: async () => new Response() }
const withPolicy = (policy: Record<string, unknown> | undefined) => () =>
	createWorker({ waku, pages: { '/a': policy as PagePolicy | undefined } as never })
const withImages = (options: Record<string, unknown>) => () =>
	createWorker({ waku, images: { sources: [], ...options } as ImageOptions })

const NOT_SECONDS = [-1, Number.NaN, Number.POSITIVE_INFINITY, '60', null, 1.5, 1e21]

describe('a page policy of `pages`', () => {
	const policy = { maxAge: 60, swr: 60 }

	it.each(['maxAge', 'swr', 'staleIfError'])('is refused with a wrong `%s`', (key) => {
		for (const value of NOT_SECONDS) {
			expect(withPolicy({ ...policy, [key]: value })).toThrow(
				`\`pages['/a'].${key}\` has to be a whole number of seconds, 0 or more, not `,
			)
		}
	})

	it.each(['maxAge', 'swr'])('needs `%s`', (key) => {
		expect(withPolicy({ ...policy, [key]: undefined })).toThrow(`\`pages['/a'].${key}\``)
	})

	it('may be 0, without `staleIfError`, or left out', () => {
		expect(withPolicy({ maxAge: 0, swr: 0, staleIfError: 0 })).not.toThrow()
		expect(withPolicy({ ...policy, staleIfError: undefined })).not.toThrow()
		expect(withPolicy({ maxAge: 1e12, swr: 0 })).not.toThrow()
		expect(withPolicy(undefined)).not.toThrow()
	})
})

describe('defineData', () => {
	let made = 0
	const define = (options: Record<string, unknown>) => {
		const name = `option-${made++}`
		return {
			name,
			run: () => defineData({ name, maxAge: 60, tags: () => [], load: async () => 1, ...options }),
		}
	}

	it.each(['maxAge', 'staleIfError'])('refuses a wrong `%s`, naming the data', (key) => {
		for (const value of NOT_SECONDS) {
			const { name, run } = define({ [key]: value })
			expect(run).toThrow(
				`defineData "${name}": \`${key}\` has to be a whole number of seconds, 0 or more, not `,
			)
		}
	})

	it('needs `maxAge`', () => {
		expect(define({ maxAge: undefined }).run).toThrow('`maxAge` has to be')
	})

	it('refuses a version that is no finite number', () => {
		for (const version of [Number.NaN, Number.POSITIVE_INFINITY, '2', null]) {
			expect(define({ version }).run).toThrow('`version` has to be a finite number, not ')
		}
	})

	it('takes 0, and what is left `undefined` as its default', () => {
		expect(define({ maxAge: 0, staleIfError: 0, version: 0 }).run).not.toThrow()
		expect(define({ staleIfError: undefined, version: undefined }).run).not.toThrow()
	})
})

describe('images', () => {
	it.each(['maxBytes', 'timeout'])('refuses a wrong `%s`', (key) => {
		for (const value of [-1, 0, 0.5, Number.NaN, '60', null]) {
			expect(withImages({ [key]: value })).toThrow(`\`images.${key}\` has to be a number of `)
		}
		for (const value of [undefined, 1, 1.5, 1e12, Number.POSITIVE_INFINITY]) {
			expect(withImages({ [key]: value })).not.toThrow()
		}
	})

	it('refuses qualities that no request could get', () => {
		for (const quality of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, '80', null, undefined]) {
			expect(withImages({ qualities: [75, quality] })).toThrow(
				'Each of `images.qualities` has to be a number above 0, not ',
			)
		}
		expect(withImages({ qualities: 75 })).toThrow('`images.qualities` has to be an array')
		expect(withImages({ qualities: [] })).not.toThrow()
		expect(withImages({ qualities: [0.5, 100] })).not.toThrow()
	})
})

describe('createSourceFetch', () => {
	const create = (timeout: unknown) => () =>
		createSourceFetch({
			name: 'shop',
			fetch,
			readBudget: () => null,
			timeout: timeout as number,
		})

	it('refuses a wrong timeout, naming the source', () => {
		for (const timeout of [-1, 0, Number.NaN, '60', null]) {
			expect(create(timeout)).toThrow(
				'`timeout` of createSourceFetch "shop" has to be a number of milliseconds, at least 1, not ',
			)
		}
		expect(create(undefined)).not.toThrow()
		expect(create(1.5)).not.toThrow()
		expect(create(Number.POSITIVE_INFINITY)).not.toThrow()
	})
})
