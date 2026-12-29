import { describe, expect, it } from 'vitest'
import { bypassMatcher } from '../src/bypass.ts'

const bypasses = (options: Parameters<typeof bypassMatcher>[0], headers: Record<string, string>) =>
	bypassMatcher(options)!(new Request('https://h/', { headers }))

describe('the lists of `bypass`', () => {
	it.each(['a=1; session=2', 'a=1, session=2', 'session='])(
		'finds the cookie in `%s`',
		(cookie) => {
			expect(bypasses({ cookies: ['session'] }, { cookie })).toBe(true)
		},
	)

	it.each([' pad', 'a;b', 'x=y', 'a,b', ''])('refuses the cookie name `%s`', (name) => {
		expect(() => bypassMatcher({ cookies: [name] })).toThrow('`bypass.cookies` can not have')
	})

	it.each(['text/html', 'application/xhtml+xml', 'application/xml', 'image/webp', '*/*', ''])(
		'refuses `%s`, which browsers ask a page with',
		(type) => {
			expect(() => bypassMatcher({ accept: [type] })).toThrow('`bypass.accept` can not have')
		},
	)

	it('takes the types an app answers itself', () => {
		const accept = 'text/html;q=0.5, text/markdown'
		expect(bypasses({ accept: ['text/markdown'] }, { accept })).toBe(true)
		expect(bypasses({ accept: ['application/json'] }, { accept })).toBe(false)
	})

	it('refuses a string where a list belongs', () => {
		expect(() => bypassMatcher({ cookies: 'session' as never })).toThrow('has to be a list')
	})
})
