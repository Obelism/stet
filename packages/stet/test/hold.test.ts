import { describe, expect, it } from 'vitest'
import { accept, heldUntil, peek, type Answer, type Versions } from '../src/hold.ts'
import { memoryStore } from './memory-store.ts'

const WINDOW = 30_000

const answer = (body: string | null, versions: Versions = {}): Answer => ({
	id: body === null ? 'null' : body,
	etag: `"${body}"`,
	body: body ?? 'null',
	tags: ['t'],
	versions,
})

/** One key, with `before` served ahead of a change at 0. */
function key(before?: Answer) {
	const { entries, store } = memoryStore()
	const clock = { now: 0, changedAt: 0, resetAt: 0 }
	const serve = (next: Answer) => {
		const until = clock.changedAt + WINDOW
		const { refused } = accept(
			store,
			{ answer: next, before, until, resetAt: clock.resetAt },
			clock.now,
		)
		const shown = refused ?? next
		return shown.id === 'null' ? null : shown.body
	}
	return { entries, store, clock, serve }
}

describe('a value that alternates', () => {
	it('never goes back once the new one was served', () => {
		const { serve } = key(answer('old'))
		expect(['old', 'new', 'old', 'new', 'old'].map((body) => serve(answer(body)))).toEqual([
			'old',
			'new',
			'new',
			'new',
			'new',
		])
	})

	it('takes a chain of changes, and none of the earlier ones again', () => {
		const { serve } = key(answer('a'))
		expect(['b', 'c', 'a', 'b'].map((body) => serve(answer(body)))).toEqual(['b', 'c', 'c', 'c'])
	})

	it('counts nothing before as a state that was left, so publishing does not flip', () => {
		const { serve } = key()
		expect(['new', null, 'new'].map((body) => serve(answer(body)))).toEqual(['new', 'new', 'new'])
	})

	it('stays gone once it was', () => {
		const { serve } = key(answer('old'))
		expect(['old', null, 'old', null].map((body) => serve(answer(body)))).toEqual([
			'old',
			null,
			null,
			null,
		])
	})
})

describe('a list whose items alternate on their own', () => {
	const list = (a: number, b: number) => answer(`${a}${b}`, { a, b })

	it('refuses any answer with an older item', () => {
		const { serve } = key(list(1, 1))
		expect([list(2, 1), list(1, 2), list(1, 1), list(2, 2), list(2, 1)].map(serve)).toEqual([
			'21',
			'21',
			'21',
			'22',
			'22',
		])
	})

	it('remembers the version of an item that left the list', () => {
		const { serve } = key(answer('ab', { a: 2, b: 1 }))
		expect(serve(answer('b', { b: 1 }))).toBe('b')
		expect(serve(answer('a-old', { a: 1, b: 1 }))).toBe('b')
	})

	it('compares dates as they are written', () => {
		const at = (time: string) => answer(time, { p: `2026-12-28T${time}Z` })
		const { serve } = key(at('07:00:00'))
		expect(['07:00:10', '07:00:09'].map((time) => serve(at(time)))).toEqual([
			'07:00:10',
			'07:00:10',
		])
	})
})

describe('a change that is undone', () => {
	it('shows at once with a newer version', () => {
		const { serve } = key(answer('10', { p: 1 }))
		serve(answer('12', { p: 2 }))
		expect(serve(answer('10', { p: 3 }))).toBe('10')
		// And the state it left is now the old one
		expect(serve(answer('12', { p: 2 }))).toBe('10')
	})

	it('shows when the hold ends without one', () => {
		const { serve, clock } = key(answer('10'))
		serve(answer('12'))
		clock.now = WINDOW - 1
		expect(serve(answer('10'))).toBe('12')
		clock.now = WINDOW
		expect(serve(answer('10'))).toBe('10')
	})

	it('takes a different answer with the same versions, such as a price that lagged', () => {
		const { serve } = key(answer('old', { p: 1 }))
		expect(['half', 'whole', 'half'].map((body) => serve(answer(body, { p: 2 })))).toEqual([
			'half',
			'whole',
			'whole',
		])
	})
})

describe('the end of a hold', () => {
	it('is not put off by a stream of other changes', () => {
		const { serve, clock, store } = key(answer('10'))
		serve(answer('12'))
		for (let at = 5000; at < WINDOW; at += 5000) {
			clock.now = clock.changedAt = at
			expect(serve(answer('10')), `${at}`).toBe('12')
			serve(answer('12'))
		}
		clock.now = clock.changedAt = WINDOW
		expect(serve(answer('10'))).toBe('10')
		expect(heldUntil(store)).toBe(2 * WINDOW)
	})

	it('forgets what a removal took, and what was there before it', () => {
		const { serve, clock, store } = key(answer('secret', { p: 5 }))
		serve(answer('secret2', { p: 6 }))
		clock.now = clock.resetAt = 1000
		expect(peek(store, clock.resetAt, clock.now)).toBeUndefined()
		expect(serve(answer('clean', { p: 1 }))).toBe('clean')
	})
})

describe('answers arriving in either order', () => {
	it('do not end with the old one', () => {
		for (const order of [
			['old', 'new'],
			['new', 'old'],
		]) {
			const { serve, store } = key(answer('old'))
			for (const body of order) {
				serve(answer(body))
			}
			expect(peek(store, 0, 0)?.body).toBe('new')
		}
	})
})

describe('a large answer', () => {
	it('is kept in pieces that fit, and whole when given back', () => {
		const large = 'é'.repeat(1_200_000)
		const { serve, entries } = key(answer(large))
		serve(answer('new'))
		serve(answer(large.slice(1)))
		expect(serve(answer(large))).toBe(large.slice(1))
		for (const [name, value] of entries) {
			if (name.startsWith('body:')) {
				expect((value as string).length).toBeLessThanOrEqual(500_000)
			}
		}
		serve(answer('short'))
		expect([...entries.keys()].filter((name) => name.startsWith('body:'))).toEqual(['body:0'])
	})
})

describe('what was there before, when it was left out', () => {
	const proposal = { answer: answer('new'), until: WINDOW, resetAt: 0, withheld: true }

	it('is asked for, and nothing is written', () => {
		const { store, entries } = memoryStore()
		expect(accept(store, proposal, 0)).toEqual({ changed: false, missing: true })
		expect(entries.size).toBe(0)
	})

	it('is not needed by a hold that stands, nor after a removal', () => {
		const { store } = memoryStore()
		accept(store, { ...proposal, withheld: false }, 0)
		expect(accept(store, proposal, 0).missing).toBeUndefined()
		expect(accept(memoryStore().store, { ...proposal, resetAt: 1 }, 2).missing).toBeUndefined()
	})
})

// Such as a product added to or removed from a collection, without a version
describe('a list that gains or loses an item', () => {
	it.each([
		['gains', 'a', 'ab'],
		['loses', 'ab', 'a'],
	])('does not go back once it %s one', (_, before, next) => {
		const { serve } = key(answer(before))
		expect([before, next, before, next].map((body) => serve(answer(body)))).toEqual([
			before,
			next,
			next,
			next,
		])
	})
})
