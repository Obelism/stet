// `@cloudflare/vite-plugin` 2. The build itself is covered by `plugin-v2.ts`.
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import buildEnhancer, { OUTPUT_CONFIG, OUTPUT_DIR } from '../src/build-enhancer.ts'
import { linkDist, removeUnlessDone, reorderBuild, type AppPlugin } from '../src/build-output.ts'
import {
	boundWorkerClasses,
	copyWorkerConfig,
	fillWorkerConfig,
	type WorkerConfigV2,
} from '../src/fill-config-v2.ts'
import type { Fill } from '../src/fill-config.ts'
import { majorOf, packageFile, packageVersion } from '../src/plugin-version.ts'
import { report } from '../src/report.ts'
import { stet } from '../src/vite.ts'

const version = vi.hoisted(() => ({ major: 2 }))
vi.mock('../src/plugin-version.ts', async (original) => ({
	...(await original<typeof import('../src/plugin-version.ts')>()),
	pluginMajor: () => version.major,
}))
const cloudflare = vi.fn<(options: object) => never[]>(() => [])
vi.mock('../src/cloudflare-module.ts', () => ({
	cloudflare: (options: object) => cloudflare(options),
}))

beforeEach(() => {
	version.major = 2
	cloudflare.mockClear()
})

describe('detection', () => {
	it.each([
		['1.72.4', 1],
		['2.2.3', 2],
	])('reads %s as version %i', (installed, major) => {
		expect(majorOf(installed)).toBe(major)
	})

	it.each(['3.0.0', '0.1.0', undefined])('refuses %s', (installed) => {
		expect(() => majorOf(installed)).toThrow('[stet] @cloudflare/vite-plugin')
	})

	it('reads the installed package', () => {
		expect(packageVersion('@cloudflare/vite-plugin')).toMatch(/^1\./)
	})

	it("takes the app's package over its own, and its own when the app has none", async () => {
		const app = await mkdtemp(join(tmpdir(), 'stet-app-'))
		const own = join(app, 'node_modules/@cloudflare/vite-plugin')
		await mkdir(own, { recursive: true })
		await writeFile(
			join(own, 'package.json'),
			'{"name":"@cloudflare/vite-plugin","version":"2.2.3","exports":{".":{"import":"./i.js"}}}',
		)
		await writeFile(join(own, 'i.js'), '')
		expect(packageFile('@cloudflare/vite-plugin', app)).toBe(join(own, 'package.json'))
		await rm(join(app, 'node_modules'), { recursive: true })
		expect(packageFile('@cloudflare/vite-plugin', app)).not.toContain(app)
		await rm(app, { recursive: true })
	})

	it('refuses a Wrangler config without cloudflare.config.ts in version 2', async () => {
		const app = await mkdtemp(join(tmpdir(), 'stet-app-'))
		const cwd = vi.spyOn(process, 'cwd').mockReturnValue(app)
		await writeFile(join(app, 'wrangler.toml'), '')
		expect(() => stet()).toThrow(/does not read wrangler\.toml.*vite-plugin@\^1/)
		await writeFile(join(app, 'cloudflare.config.ts'), '')
		expect(() => stet()).not.toThrow()
		cwd.mockRestore()
		await rm(app, { recursive: true })
	})

	const names = () => (stet().plugins.flat() as { name: string }[]).map(({ name }) => name)

	it('picks the plugins of the version', () => {
		expect(names()).toContain('stet:build-output')
		version.major = 1
		expect(names()).toContain('worker-main')
		expect(names()).not.toContain('stet:build-output')
	})

	it('takes dev Workers as paths in version 1, and as configs in version 2', () => {
		expect(() => stet({ devWorkers: ['aux/wrangler.jsonc'] })).toThrow(
			'has the path "aux/wrangler.jsonc"',
		)
		expect(() => stet({ devWorkers: [{ name: 'aux' }] })).not.toThrow()
		version.major = 1
		expect(() => stet({ devWorkers: ['aux/wrangler.jsonc'] })).not.toThrow()
		expect(() => stet({ devWorkers: [{ name: 'aux' }] })).toThrow('takes the paths')
	})

	it('says what to do instead of `npx @obelism/stet config`', async () => {
		await expect(report('/app', { vite: stet() }, undefined)).rejects.toThrow('worker.config.json')
	})
})

const CLASSES = new Set(['App', 'Data', 'Images', 'RateLimiter', 'Revalidator'])
const DURABLE = { type: 'durable-object', storage: 'sqlite' }
const declared = () => ({
	exports: { RateLimiter: { ...DURABLE }, Revalidator: { ...DURABLE } },
})

function fill(rest: Partial<WorkerConfigV2> = declared(), options: Partial<Fill> = {}) {
	const config: WorkerConfigV2 = { name: 'app', ...rest }
	const errors = fillWorkerConfig(config, {
		isStatic: false,
		classes: CLASSES,
		images: false,
		...options,
	})
	return { config, errors }
}

describe('the Worker of cloudflare.config.ts', () => {
	it('gets what Stet needs', () => {
		const { config, errors } = fill()
		expect(errors).toEqual([])
		expect(config).toEqual({
			name: 'app',
			compatibilityFlags: ['nodejs_als'],
			assets: { htmlHandling: 'drop-trailing-slash' },
			cache: { enabled: true, crossVersionCache: true },
			env: {
				ASSETS: { type: 'assets' },
				VERSION: { type: 'version-metadata' },
				DATA_FALLBACK: { type: 'kv' },
				RATE_LIMITER: { type: 'durable-object', worker: 'app', exportName: 'RateLimiter' },
				REVALIDATOR: { type: 'durable-object', worker: 'app', exportName: 'Revalidator' },
			},
			exports: {
				...declared().exports,
				default: { type: 'worker', cache: { enabled: false } },
				App: { type: 'worker', cache: { enabled: true } },
				Data: { type: 'worker', cache: { enabled: true } },
				Images: { type: 'worker', cache: { enabled: true } },
			},
		})
		expect(boundWorkerClasses(config)).toEqual(['RateLimiter', 'Revalidator'])
	})

	it('keeps what the app says', () => {
		const { config, errors } = fill({
			...declared(),
			compatibilityFlags: ['nodejs_compat'],
			assets: { htmlHandling: 'none' },
			cache: { enabled: true, crossVersionCache: false },
			env: { DATA_FALLBACK: { type: 'kv' } },
		})
		expect(errors).toEqual([])
		expect(config.compatibilityFlags).toEqual(['nodejs_compat'])
		expect(config.assets?.htmlHandling).toBe('none')
		expect(config.cache?.crossVersionCache).toBe(false)
	})

	it('gets only files and a 404 page when static', () => {
		const { config, errors } = fill({}, { isStatic: true })
		expect(errors).toEqual([])
		expect(config.assets?.notFoundHandling).toBe('404-page')
		expect(Object.keys(config.env!)).toEqual(['ASSETS'])
		expect(config.cache).toBeUndefined()
		expect(config.exports).toBeUndefined()
	})

	it('gets the cache for images when static', () => {
		const { config } = fill({}, { isStatic: true, images: true })
		expect(Object.keys(config.exports!)).toEqual(['default', 'Images'])
		expect(Object.keys(config.env!)).toEqual(['ASSETS'])
	})

	it("is copied where it is changed, and not where it can't be cloned", () => {
		const loaded = {
			name: 'app',
			...declared(),
			compatibilityFlags: [] as string[],
			env: {},
			cache: { enabled: true },
			unsafe: { metadata: () => {} },
		}
		const before = structuredClone({ ...loaded, unsafe: undefined })
		const config = copyWorkerConfig(loaded)
		fillWorkerConfig(config, { isStatic: false, classes: CLASSES, images: false })
		expect(config.env).toHaveProperty('DATA_FALLBACK')
		expect({ ...loaded, unsafe: undefined }).toEqual(before)
	})

	it('never creates a Durable Object, and says what to add', () => {
		const { config, errors } = fill({ exports: { RateLimiter: { ...DURABLE } } })
		expect(errors).toHaveLength(1)
		expect(errors[0]).toContain("Revalidator: { type: 'durable-object', storage: 'sqlite' },")
		expect(errors[0]).not.toContain('RateLimiter:')
		expect(config.exports?.Revalidator).toBeUndefined()
	})

	it.each(['deleted', 'renamed', 'transferred'])('counts a %s class as not there', (state) => {
		const { errors } = fill({
			exports: {
				RateLimiter: { type: 'durable-object', state },
				Revalidator: { ...DURABLE },
			},
		})
		expect(errors.join()).toContain('never creates the Durable Object RateLimiter')
	})

	it("needs no class of another Worker's binding", () => {
		const { errors } = fill({
			env: {
				RATE_LIMITER: { type: 'durable-object', worker: 'other', exportName: 'RateLimiter' },
				REVALIDATOR: { type: 'durable-object', worker: 'other', exportName: 'Revalidator' },
			},
		})
		expect(errors).toEqual([])
	})

	it.each([
		[{ env: { FILES: { type: 'assets' } } }, 'Rename it to "ASSETS"'],
		[{ env: { ASSETS: { type: 'kv' } } }, '"env.ASSETS" is a "kv" binding'],
		[{ env: { META: { type: 'version-metadata' } } }, 'Rename it to "VERSION"'],
		[{ env: { DATA_FALLBACK: { type: 'd1' } } }, '"env.DATA_FALLBACK" is a "d1" binding'],
		[{ env: { REVALIDATOR: { type: 'kv' } } }, '"env.REVALIDATOR" is a "kv" binding'],
		[
			{ env: { RATE_LIMITER: { type: 'durable-object', worker: 'app', exportName: 'Mine' } } },
			'is for "Mine"',
		],
		[{ cache: { enabled: false } }, '"cache.enabled" is false'],
		[
			{ exports: { App: { type: 'worker', cache: { enabled: false } } } },
			'"exports.App" has to be',
		],
		[{ exports: { default: { type: 'worker', cache: { enabled: true } } } }, '"exports.default"'],
	])('refuses %j', (rest, message) => {
		const config = {
			...rest,
			exports: { ...declared().exports, ...('exports' in rest && rest.exports) },
		}
		const { errors } = fill(config)
		expect(errors).toHaveLength(1)
		expect(errors[0]).toContain(message)
	})
})

let root: string

describe('the build', () => {
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'stet-v2-'))
		vi.spyOn(process, 'cwd').mockReturnValue(root)
	})
	afterEach(async () => {
		vi.restoreAllMocks()
		await rm(root, { recursive: true, force: true })
	})

	const original = '{"name":"app","env":{"HELLO":{"type":"text","value":"x"}}}'
	const output = async (content = original) => {
		await mkdir(join(root, dirname(OUTPUT_CONFIG)), { recursive: true })
		await writeFile(join(root, OUTPUT_CONFIG), content)
	}
	const read = () => readFileSync(join(root, OUTPUT_CONFIG), 'utf8')
	const options = { buildTokenVar: 'TOKEN' }

	async function enhanced(run: (token: string) => void) {
		const build = await buildEnhancer<object>(async (_utils, { buildToken }) => run(buildToken!))
		await build({}, options)
	}

	it('has the token in the config only while the static build runs', async () => {
		await output()
		await enhanced((token) => {
			expect(token).toMatch(/^[0-9a-f]{32}$/)
			expect(JSON.parse(read()).env).toEqual({
				HELLO: { type: 'text', value: 'x' },
				TOKEN: { type: 'text', value: token },
			})
		})
		expect(read()).toBe(original)
	})

	it('takes the token out when the static build fails', async () => {
		await output()
		await expect(
			enhanced(() => {
				throw new Error('boom')
			}),
		).rejects.toThrow('boom')
		expect(read()).toBe(original)
	})

	it('refuses a binding with the name of the token', async () => {
		await output('{"env":{"TOKEN":{"type":"text","value":"x"}}}')
		await expect(enhanced(() => {})).rejects.toThrow('reserved')
	})

	it('needs the output', async () => {
		await expect(enhanced(() => {})).rejects.toThrow(OUTPUT_CONFIG)
	})

	it('writes no Wrangler config', async () => {
		await output()
		await enhanced(() => {})
		expect(existsSync(join(root, 'wrangler.jsonc'))).toBe(false)
		expect(existsSync(join(root, '.wrangler'))).toBe(false)
	})

	it('points the folders of Waku into the output, whatever was there', async () => {
		await mkdir(join(root, 'dist/server'), { recursive: true })
		await writeFile(join(root, 'dist/server/old.js'), '')
		await symlink(join(root, 'nowhere'), join(root, 'dist/public'))
		linkDist(root, 'dist')
		linkDist(root, 'dist')
		for (const [link, target] of [
			['server', 'bundle'],
			['public', 'assets'],
		] as const) {
			expect(join(root, 'dist', await readlink(join(root, 'dist', link)))).toBe(
				join(root, OUTPUT_DIR, target),
			)
		}
		expect(existsSync(join(root, 'dist/server/old.js'))).toBe(false)
	})

	it('links from where `dist` really is', async () => {
		await mkdir(join(root, 'elsewhere/deeper'), { recursive: true })
		await symlink(join(root, 'elsewhere/deeper'), join(root, 'dist'))
		linkDist(root, 'dist')
		await writeFile(join(root, 'dist/server/new.js'), '')
		expect(existsSync(join(root, OUTPUT_DIR, 'bundle/new.js'))).toBe(true)
	})

	const listeners = () =>
		['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'].map((event) => process.listenerCount(event))

	it('keeps the description of a build that is done', async () => {
		await output()
		const before = listeners()
		await removeUnlessDone(join(root, OUTPUT_CONFIG), async () => {})
		expect(read()).toBe(original)
		expect(listeners()).toEqual(before)
	})

	it('removes the description of a build that fails', async () => {
		await output()
		const before = listeners()
		await expect(
			removeUnlessDone(join(root, OUTPUT_CONFIG), async () => {
				throw new Error('boom')
			}),
		).rejects.toThrow('boom')
		expect(existsSync(join(root, OUTPUT_CONFIG))).toBe(false)
		expect(listeners()).toEqual(before)
	})

	it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
		'removes the description on %s, and sends the signal on',
		async (signal) => {
			await output()
			const before = listeners()
			const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
			await removeUnlessDone(join(root, OUTPUT_CONFIG), async () => {
				const [listener] = process.listeners(signal)
				listener!(signal)
				expect(existsSync(join(root, OUTPUT_CONFIG))).toBe(false)
				expect(listeners()).toEqual(before)
			})
			expect(kill).toHaveBeenCalledWith(process.pid, signal)
		},
	)

	const DESCRIBE = 'vite-plugin-cloudflare:build-output'
	const STATIC = 'waku:vite-plugins:static-build'

	it.each([DESCRIBE, STATIC])('fails when %s is not there', (name) => {
		const plugins = [DESCRIBE, STATIC]
			.filter((other) => other !== name)
			.map((other) => ({ name: other, buildApp: async () => {} }))
		expect(() => reorderBuild(plugins, () => {})).toThrow(
			new RegExp(`\\[stet\\] .*plugin 1\\..* waku 1\\..*${name}`),
		)
	})

	it('leaves no description when the static build fails', async () => {
		await mkdir(join(root, OUTPUT_DIR, 'bundle'), { recursive: true })
		await writeFile(join(root, OUTPUT_DIR, 'bundle/worker.js'), '')
		const staticBuild: AppPlugin = {
			name: STATIC,
			buildApp: async () => {
				throw new Error('boom')
			},
		}
		const describer: AppPlugin = {
			name: DESCRIBE,
			buildApp: () => output('{"manifest":{"mainModule":"index.js"}}'),
		}
		reorderBuild([describer, staticBuild], () => {})
		const { handler } = staticBuild.buildApp as { handler: (builder: object) => Promise<void> }
		await expect(handler({ config: { root } })).rejects.toThrow('boom')
		expect(existsSync(join(root, OUTPUT_CONFIG))).toBe(false)
	})

	it('describes the output before the static build', async () => {
		await mkdir(join(root, OUTPUT_DIR, 'bundle'), { recursive: true })
		await writeFile(join(root, OUTPUT_DIR, 'bundle/worker.js'), '')
		await writeFile(join(root, OUTPUT_DIR, 'bundle/kept.txt'), '')
		const steps: string[] = []
		const describer: AppPlugin = {
			name: DESCRIBE,
			buildApp: {
				order: 'post',
				handler: async () => {
					steps.push('describe')
					const modules = { 'kept.txt': {}, 'pruned.txt': {} }
					await output(JSON.stringify({ manifest: { mainModule: 'index.js', modules } }))
				},
			},
		}
		const staticBuild: AppPlugin = {
			name: STATIC,
			buildApp: async () => {
				expect(JSON.parse(read()).manifest.mainModule).toBe('worker.js')
				steps.push('static')
			},
		}
		reorderBuild([describer, staticBuild], () => steps.push('keep'))
		expect(describer.buildApp).toBeUndefined()
		const { handler } = staticBuild.buildApp as { handler: (builder: object) => Promise<void> }
		await handler({ config: { root } })
		expect(steps).toEqual(['describe', 'keep', 'static'])
		expect(JSON.parse(read()).manifest.modules).toEqual({ 'kept.txt': {} })
	})
})
