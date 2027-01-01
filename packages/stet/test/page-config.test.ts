import { describe, expect, it } from 'vitest'
import { readPageConfig } from '../src/page-config.ts'
import { catchAllWarnings, overlapWarnings, pageRoutes } from '../src/routes.ts'

const dynamic = "export const getConfig = async () => ({ render: 'dynamic' }) as const\n"
const read = (code: string, file = './pages/a.tsx') =>
	readPageConfig(file, `src/${file.slice(2)}`, code)
const page = (policy: string, config = dynamic) => `export const pageCache = ${policy}\n${config}`

describe('readPageConfig', () => {
	it.each([
		['{ maxAge: 300, swr: 600 }', { maxAge: 300, swr: 600 }],
		['{ maxAge: 60 * 5, swr: 60 * 60 + 30 - 1 }', { maxAge: 300, swr: 3629 }],
		[
			"{ maxAge: 1, swr: 2, staleIfError: 3, searchParams: ['sort', `page`] } as const",
			{ maxAge: 1, swr: 2, staleIfError: 3, searchParams: ['sort', 'page'] },
		],
		["({ 'maxAge': 1_000, swr: 0 }) satisfies PagePolicy", { maxAge: 1000, swr: 0 }],
	])('reads %s', (source, policy) => {
		expect(read(page(source)).policy).toEqual(policy)
	})

	it.each([
		['a type annotation', `export const pageCache: PagePolicy = { maxAge: 1, swr: 1 }\n${dynamic}`],
		[
			'a block in getConfig',
			page(
				'{ maxAge: 1, swr: 1 }',
				"export async function getConfig() {\n\treturn { render: 'dynamic' as const }\n}",
			),
		],
		['getConfig before it', `${dynamic}export const pageCache = { maxAge: 1, swr: 1 } satisfies P`],
		[
			'satisfies PageCache, with its type import',
			`import type { PageCache } from '@obelism/stet'\n${page('{ maxAge: 1, swr: 1 } satisfies PageCache')}`,
		],
	])('accepts %s', (_, source) => {
		expect(read(source).policy).toEqual({ maxAge: 1, swr: 1 })
	})

	it.each([
		['a call', 'life()', /has to be an object literal/],
		['an imported object', 'life', /has to be an object literal/],
		['a match', '{ maxAge: 1, swr: 1, match: (path) => true }', /`match` is a function.*`pages`/],
		['a match method', '{ maxAge: 1, swr: 1, match() {} }', /`match` is a function.*`pages`/],
		['a spread', '{ ...life, swr: 1 }', /only hold plain `key: value` pairs/],
		['shorthand', '{ maxAge, swr: 1 }', /only hold plain/],
		['a computed key', "{ ['maxAge']: 1, swr: 1 }", /only hold plain/],
		['an imported value', '{ maxAge: MINUTE, swr: 1 }', /`pageCache.maxAge` is not a literal/],
		['a division', '{ maxAge: 60 / 2, swr: 1 }', /`pageCache.maxAge` is not a literal/],
		['a method', '{ maxAge() {}, swr: 1 }', /is not a literal/],
		['uncachedParams', '{ maxAge: 1, swr: 1, uncachedParams: () => true }', /is a function/],
		['an unknown key', '{ maxage: 1, swr: 1 }', /`maxage` is not part of a policy/],
		['a string lifetime', "{ maxAge: '1', swr: 1 }", /has to be a whole number of seconds/],
		['one search param', "{ maxAge: 1, swr: 1, searchParams: 'q' }", /array of strings/],
		['no swr', '{ maxAge: 1 }', /needs `maxAge` and `swr`/],
	])('rejects %s, naming the file and line', (_, source, message) => {
		const run = () => read(`// a page\n${page(source)}`)
		expect(run).toThrow(message)
		expect(run).toThrow('src/pages/a.tsx:2: ')
	})

	const policy = '{ maxAge: 1, swr: 1 }'

	it.each([
		['no getConfig', page(policy, ''), /this one is static/],
		[
			'a static render',
			page(policy, "export const getConfig = async () => ({ render: 'static' })"),
			/this one is static/,
		],
		[
			'getConfig without render',
			page(policy, 'export const getConfig = async () => ({})'),
			/this one is static/,
		],
		[
			'a computed render',
			page(policy, 'export const getConfig = async () => ({ render: mode })'),
			/Can't tell/,
		],
		[
			'a spread in getConfig',
			page(policy, "export const getConfig = async () => ({ render: 'dynamic', ...rest })"),
			/Can't tell/,
		],
		[
			'getConfig from elsewhere',
			page(policy, "export { getConfig } from './other.tsx'"),
			/Can't tell/,
		],
		[
			'more than a return',
			page(policy, 'export const getConfig = async () => {\n\tawait x()\n\treturn {}\n}'),
			/Can't tell/,
		],
		['use client', `'use client'\n${page(policy)}`, /'use client' file/],
		[
			'a specifier',
			`const pageCache = ${policy}\nexport { pageCache }\n${dynamic}`,
			/where it is declared/,
		],
		['a re-export', `export { pageCache } from './b'\n${dynamic}`, /where it is declared/],
		['let', `export let pageCache = ${policy}\n${dynamic}`, /Write it as `export const/],
		['a function', `export function pageCache() {}\n${dynamic}`, /Write it as/],
	])('rejects %s', (_, source, message) => {
		expect(() => read(source)).toThrow(message)
	})

	it.each([
		['./pages/_layout.tsx', /this file is a layout/],
		['./pages/_root.tsx', /this file is the root/],
		['./pages/_slices/clock.tsx', /this file is a slice/],
		['./pages/_api/hello.ts', /this file is an API route/],
		['./pages/_components/x.tsx', /a folder that fsRouter ignores/],
	])('rejects a policy in %s', (file, message) => {
		expect(() => read(page(policy), file)).toThrow(message)
	})

	it('warns about a likely mistake', () => {
		expect(read(`export const cache = ${policy}`).warnings).toEqual([
			'src/pages/a.tsx:1: `cache` looks like a cache policy, which is only read from an export named `pageCache`.',
		])
		expect(read(`const pageCache = ${policy}`).warnings).toEqual([
			'src/pages/a.tsx:1: `pageCache` is not exported, so it does nothing. Write `export const pageCache`.',
		])
	})

	it('stays quiet about other code', () => {
		for (const source of [
			"import { cache } from 'react'\nexport const load = cache(async () => ({ maxAge: 1 }))",
			'export const cache = new Map()\nconst maxAge = 1',
			'const pageCache = new Map()',
			"export default () => 'maxAge'",
		]) {
			expect(read(source), source).toEqual({ warnings: [] })
		}
	})
})

describe('both ways', () => {
	const files = ['./pages/a.tsx', './pages/(shop)/b.tsx']
	const life = { maxAge: 1, swr: 1 }

	it('merges them', () => {
		const routes = pageRoutes(files, { './pages/(shop)/b.tsx': life }, { '/a': life })
		expect(routes.map(({ path, policy }) => [path, policy])).toEqual([
			['/a', life],
			['/b', life],
		])
	})

	it('lets `pages` win for a page with both, as a whole', () => {
		const listed = { maxAge: 9, swr: 9 }
		const own = { ...life, searchParams: ['q'] }
		for (const path of ['/b', '/b/', 'b', '/(shop)/b']) {
			const routes = pageRoutes(files, { './pages/(shop)/b.tsx': own }, { [path]: listed })
			expect(routes.find((route) => route.path === '/b')!.policy).toEqual(listed)
		}
	})

	it('refuses a path without a page', () => {
		expect(() => pageRoutes(files, {}, { '/c': life })).toThrow(
			'createWorker: there is no page at /c',
		)
	})

	it('warns once for each route with both, and only for those', () => {
		const twins = {
			'./pages/(shop)/b.tsx': life,
			'./pages/(blog)/b.tsx': life,
			'./pages/a.tsx': life,
		}
		expect(overlapWarnings('src', twins, { '/(x)/b/': life, '/c': life })).toEqual([
			'[stet] /b has a cache policy in two places: `pageCache` in src/pages/(blog)/b.tsx and `pages` of createWorker. The one in `pages` is used. Remove one of them.',
		])
		expect(overlapWarnings('src', { './pages/a.tsx': life }, { '/b': life })).toEqual([])
		expect(overlapWarnings('src', { './pages/a.tsx': life })).toEqual([])
	})
})

describe('a catch-all without `match`', () => {
	const life = { maxAge: 1, swr: 1 }
	const files = ['./pages/[...slugs].tsx']
	const warnings = [
		'[stet] /[...slugs] has a cache policy for every path without a page of its own: what middleware answers is cached too, without cookies. Say which paths it covers with `match` in `pages` of src/stet.ts.',
	]

	it('is warned about, declared either way', () => {
		const own = { './pages/[...slugs].tsx': life }
		const listed = { '/[...slugs]': life }
		expect(catchAllWarnings('src', pageRoutes(files, own))).toEqual(warnings)
		expect(catchAllWarnings('src', pageRoutes(files, {}, listed))).toEqual(warnings)
		expect(catchAllWarnings('src', pageRoutes(files, own, listed))).toEqual(warnings)
	})

	it('is warned about below a param too, which matches anything', () => {
		const routes = pageRoutes(['./pages/[lang]/[...rest].tsx'], {}, { '/[lang]/[...rest]': life })
		expect(catchAllWarnings('src', routes)).toHaveLength(1)
	})

	it('is not with `match`, nor is another route', () => {
		const match = () => true
		expect(
			catchAllWarnings('src', pageRoutes(files, {}, { '/[...slugs]': { ...life, match } })),
		).toEqual([])
		expect(catchAllWarnings('src', pageRoutes(files, {}))).toEqual([])
		const others = [
			'./pages/docs/[...path].tsx',
			'./pages/@[user]/[...rest].tsx',
			'./pages/[id].tsx',
		]
		const policies = { '/docs/[...path]': life, '/@[user]/[...rest]': life, '/[id]': life }
		expect(catchAllWarnings('src', pageRoutes(others, {}, policies))).toEqual([])
	})
})

describe('an export that would be missed', () => {
	const dynamic = "export const getConfig = async () => ({ render: 'dynamic' })\n"

	it.each([
		'export const { pageCache } = policies',
		'export const [pageCache] = policies',
		'export const { a: pageCache } = policies',
		'export const { a: { b: pageCache = 1 } } = policies',
		'export const { ...pageCache } = policies',
		"export { policy as 'pageCache' }",
		"export * as pageCache from './policy'",
	])('refuses `%s`', (code) => {
		expect(() => readPageConfig('./pages/a.tsx', 'src/pages/a.tsx', dynamic + code)).toThrow(
			'Write it as `export const pageCache',
		)
	})

	it.each(['1e999', '1e308 * 10', '0 - 1'])('refuses a lifetime of %s', (maxAge) => {
		const code = `${dynamic}export const pageCache = { maxAge: ${maxAge}, swr: 1 }`
		expect(() => readPageConfig('./pages/a.tsx', 'src/pages/a.tsx', code)).toThrow(
			'`pageCache.maxAge` has to be a whole number of seconds, 0 or more.',
		)
	})
})
