import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLASSES, exportedClasses, stetOptions, workerProblem } from '../src/app-facts.ts'
import { fillConfig, type Fill, type WranglerConfig } from '../src/fill-config.ts'
import { annotate, configFile, parseCommand } from '../src/report.ts'
import { checkStatic } from '../src/static-check.ts'

const exports = {
	RateLimiter: { type: 'durable-object', storage: 'sqlite' },
	Revalidator: { type: 'durable-object', storage: 'sqlite' },
}
const fill = (config: WranglerConfig, options: Partial<Fill> = {}) =>
	fillConfig(config, { isStatic: false, classes: new Set(CLASSES), images: false, ...options })

describe('what is added to a Wrangler config', () => {
	it('is everything Stet needs, but not the lifecycle', () => {
		const config: WranglerConfig = { exports: { ...exports } }
		expect(fill(config).errors).toEqual([])
		expect(config).toEqual({
			compatibility_flags: ['nodejs_als'],
			assets: {
				binding: 'ASSETS',
				directory: './dist/public',
				html_handling: 'drop-trailing-slash',
			},
			cache: { enabled: true, cross_version_cache: true },
			exports: {
				...exports,
				default: { type: 'worker', cache: { enabled: false } },
				App: { type: 'worker', cache: { enabled: true } },
				Data: { type: 'worker', cache: { enabled: true } },
				Images: { type: 'worker', cache: { enabled: true } },
			},
			version_metadata: { binding: 'VERSION' },
			kv_namespaces: [{ binding: 'DATA_FALLBACK' }],
			durable_objects: {
				bindings: [
					{ name: 'RATE_LIMITER', class_name: 'RateLimiter' },
					{ name: 'REVALIDATOR', class_name: 'Revalidator' },
				],
			},
		})
	})

	it('leaves what the app says', () => {
		const config: WranglerConfig = {
			compatibility_flags: ['nodejs_compat'],
			assets: { html_handling: 'none', directory: './other' },
			kv_namespaces: [{ binding: 'DATA_FALLBACK', id: 'mine' }],
			exports: { ...exports },
		}
		const { added, errors } = fill(config)
		expect(errors).toEqual([])
		expect(config.compatibility_flags).toEqual(['nodejs_compat'])
		expect(config.assets).toMatchObject({ html_handling: 'none', directory: './other' })
		expect(config.kv_namespaces).toEqual([{ binding: 'DATA_FALLBACK', id: 'mine' }])
		expect(added).not.toContain('kv_namespaces.0')
		expect(added).toContain('assets.binding')
	})

	it('has no cache entries for classes the Worker does not export', () => {
		const config: WranglerConfig = { exports: { ...exports } }
		fill(config, { classes: new Set(['App', 'Data']) })
		expect(config.exports).not.toHaveProperty('Images')
	})

	it.each([
		['exports', { exports }],
		['migrations', { migrations: [{ tag: 'v1', new_sqlite_classes: Object.keys(exports) }] }],
		[
			'a rename',
			{
				migrations: [
					{ tag: 'v1', new_classes: ['RateLimiter', 'Old'] },
					{ tag: 'v2', renamed_classes: [{ from: 'Old', to: 'Revalidator' }] },
				],
			},
		],
	])('takes the lifecycle from %s', (_, config) => {
		expect(fill(structuredClone(config)).errors).toEqual([])
	})

	it('shows the exports lines when the lifecycle is missing', () => {
		expect(fill({}).errors.join()).toContain(
			'"exports": {\n\t\t"RateLimiter": { "type": "durable-object", "storage": "sqlite" },\n\t\t"Revalidator"',
		)
	})

	it('shows a migration to an app that uses them', () => {
		const [error] = fill({
			migrations: [{ tag: 'v2', new_sqlite_classes: ['RateLimiter'] }],
		}).errors
		expect(error).toContain('{ "tag": "v3", "new_sqlite_classes": ["Revalidator"] }')
	})

	it('takes a deleted class for missing', () => {
		const migrations = [
			{ tag: 'v1', new_sqlite_classes: ['RateLimiter', 'Revalidator'] },
			{ tag: 'v2', deleted_classes: ['Revalidator'] },
		]
		expect(fill({ migrations }).errors.join()).toContain('Durable Object Revalidator')
	})

	it.each<[WranglerConfig, string]>([
		[{ cache: { enabled: false } }, '"cache.enabled" is false'],
		[{ assets: { binding: 'FILES' } }, '"assets.binding" is "FILES"'],
		[{ version_metadata: { binding: 'META' } }, '"version_metadata.binding" is "META"'],
		[{ exports: { App: { type: 'worker', cache: { enabled: false } } } }, '"exports.App"'],
		[{ exports: { default: { type: 'worker', cache: { enabled: true } } } }, '"exports.default"'],
		[
			{ durable_objects: { bindings: [{ name: 'REVALIDATOR', class_name: 'Mine' }] } },
			'is for "Mine"',
		],
	])('refuses %j', (config, message) => {
		expect(fill(config).errors.join()).toContain(message)
	})

	it('only adds the flags and assets to a static site', () => {
		const config: WranglerConfig = {}
		expect(fill(config, { isStatic: true }).errors).toEqual([])
		expect(Object.keys(config)).toEqual(['compatibility_flags', 'assets'])
	})

	it('caches the images of a static site', () => {
		const config: WranglerConfig = {}
		fill(config, { isStatic: true, images: true })
		expect(Object.keys(config.exports!)).toEqual(['default', 'Images'])
		expect(config.durable_objects).toBeUndefined()
	})

	it('keeps the Durable Objects of an app that turns static on', () => {
		const migrations = [{ tag: 'v1', new_sqlite_classes: ['RateLimiter', 'Revalidator'] }]
		const config: WranglerConfig = { migrations }
		fill(config, { isStatic: true })
		expect(config.migrations).toEqual(migrations)
		expect(config.durable_objects).toBeUndefined()
	})

	it('marks what was added when printed', () => {
		expect(annotate({ a: 1, b: [2, 3] }, new Set(['b.1']))).toBe(
			'{\n\t"a": 1,\n\t"b": [\n\t\t2,\n\t\t3, // added by Stet\n\t],\n}',
		)
	})
})

describe('what is read from the files of an app', () => {
	let root: string
	const write = async (file: string, code: string) => {
		await mkdir(dirname(join(root, file)), { recursive: true })
		await writeFile(join(root, file), code)
	}
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'stet-facts-'))
		await write('src/pages/index.tsx', 'export default () => null')
	})
	afterEach(() => rm(root, { recursive: true }))

	it.each([
		["export * from '@obelism/stet/entry'", CLASSES],
		[
			"export { Data } from '@obelism/stet/worker'\nexport const App = 1\nexport default {}",
			['Data', 'App'],
		],
	])('knows the classes of %j', async (code, classes) => {
		await write('src/worker.ts', code)
		expect([...exportedClasses(join(root, 'src/worker.ts'))]).toEqual(classes)
	})

	it.each([
		'export default { images: {}, pages: {} }',
		'export default defineStet({ images, pages: {} })',
		'const options = defineStet({ images: {}, pages: {} })\nexport default options',
		'export default { images: {}, pages: {} } satisfies StetOptions',
	])('knows the options of %j', async (code) => {
		await write('src/stet.ts', code)
		expect([...stetOptions(join(root, 'src')).keys]).toEqual(['images', 'pages'])
	})

	it.each([
		'export default { ...base }',
		'export default defineStet({ ...base, settle: 20 })',
		'export default { [key]: {} }',
		'export default merge(defaults, { images: {} })',
		'export default options',
		"export { default } from './options'",
		'export default makeOptions()',
	])('assumes images when it can not tell, from %j', async (code) => {
		await write('src/stet.ts', code)
		expect(stetOptions(join(root, 'src')).images).toBe(true)
	})

	it.each(['export default {}', 'export default defineStet({ settle: 20 })'])(
		'takes %j for no images',
		async (code) => {
			await write('src/stet.ts', code)
			expect(stetOptions(join(root, 'src')).images).toBe(false)
		},
	)

	const bound = ['RateLimiter', 'Revalidator']
	const problem = async (code: string) => {
		await write('src/worker.ts', code)
		return workerProblem(join(root, 'src/worker.ts'), 'src/worker.ts', bound)
	}

	it('says what to add to a Worker that exports none of the classes', async () => {
		expect(await problem('export default { fetch: () => new Response() }')).toBe(
			"src/worker.ts does not export RateLimiter and Revalidator, which the Durable Object bindings name. Add to it:\n\n\texport * from '@obelism/stet/entry'\n",
		)
	})

	it('says so of a missing default handler too', async () => {
		expect(await problem('export class Mine {}')).toContain(
			"nor a default handler. Add to it:\n\n\texport * from '@obelism/stet/entry'\n\texport { default } from '@obelism/stet/entry'\n",
		)
		expect(await problem("export * from '@obelism/stet/entry'")).toContain(
			'does not export a default handler',
		)
	})

	it.each([
		"export * from '@obelism/stet/entry'\nexport { default } from '@obelism/stet/entry'",
		"export * from '@obelism/stet/worker'\nexport default {}",
		"export { RateLimiter, Revalidator } from '@obelism/stet/worker'\nexport default {}",
		"export * from './classes'\nexport default {}",
	])('has nothing to say of %j', async (code) => {
		expect(await problem(code)).toBeUndefined()
	})

	it('says so outside an app', () => {
		expect(() => configFile(root)).toThrow(
			'No waku.config.ts here. Run this in the folder of the app.',
		)
	})

	it('reads --env in both forms', () => {
		expect(parseCommand(['config'])).toEqual({ env: undefined })
		expect(parseCommand(['config', '--env', 'staging'])).toEqual({ env: 'staging' })
		expect(parseCommand(['config', '--env=staging'])).toEqual({ env: 'staging' })
		for (const args of [
			[],
			['config', '--env'],
			['config', '--env='],
			['config', '-x'],
			['other'],
		]) {
			expect(() => parseCommand(args)).toThrow('Usage: npx @obelism/stet config [--env <name>]')
		}
	})

	it('lets a static app read data in static pages', async () => {
		await write(
			'src/data.ts',
			"import { defineData } from '@obelism/stet'\nexport const get = defineData({})",
		)
		await write(
			'src/pages/about.tsx',
			"import { get } from '../data'\nexport default () => get()\nexport const getConfig = async () => ({ render: 'static' }) as const",
		)
		await write(
			'src/pages/_api/robots.txt.ts',
			"export const getConfig = () => ({ render: 'static' })",
		)
		expect(await checkStatic(root, 'src')).toEqual([])
	})

	it('names every file that stops an app from being static', async () => {
		await write('src/pages/a.tsx', 'export const pageCache = { maxAge: 1, swr: 1 }')
		await write('src/pages/b.tsx', "export const getConfig = () => ({ render: 'dynamic' })")
		await write('src/pages/c.tsx', 'export const getConfig = () => { log(); return {} }')
		await write('src/pages/_api/d.ts', 'export const GET = () => new Response()')
		await write('src/data.ts', "import { defineData } from '@obelism/stet'")
		await write('src/actions.ts', "'use server'\nimport { get } from './data.ts'")
		await write('src/stet.ts', 'export default { pages: {} }')
		const problems = await checkStatic(root, 'src')
		expect(problems.map((problem) => problem.split(' ')[0])).toEqual([
			'src/actions.ts',
			'src/pages/_api/d.ts',
			'src/pages/a.tsx',
			'src/pages/b.tsx',
			'src/pages/c.tsx',
			'src/stet.ts',
		])
	})
})
