import { describe, expect, it } from 'vitest'
import { numbersTarget, SPACE } from '../src/numbers-target.ts'

const target = (hostname: string, patch: Partial<Parameters<typeof numbersTarget>[0]> = {}) =>
	numbersTarget({
		hostname,
		dev: false,
		space: SPACE,
		previewHostname: undefined,
		environment: 'production',
		...patch,
	})

describe('where page views are reported', () => {
	it('reports the site itself', () => {
		expect(target('stet.obelism.studio')).toBe('production')
	})

	it('reports nothing from a copy deployed elsewhere', () => {
		expect(target('stet.example.com')).toBeNull()
		expect(target('docs.someone.workers.dev')).toBeNull()
		expect(target('stet.obelism.studio.example.com')).toBeNull()
	})

	it('reports the preview it was told of, and `waku dev` on our space, to develop', () => {
		const previewHostname = 'docs.ours.workers.dev'
		expect(target(previewHostname, { previewHostname })).toBe('develop')
		expect(target('localhost', { dev: true })).toBe('develop')
		expect(target('localhost', { dev: true, space: 'space_theirs' })).toBeNull()
		expect(target('localhost')).toBeNull()
	})
})
