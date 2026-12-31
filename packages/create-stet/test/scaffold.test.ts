import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { versions } from '../scripts/versions.ts'
import {
	destination,
	nameError,
	nextSteps,
	packageManager,
	parseArguments,
	scaffold,
	type CloudflarePlugin,
	type Versions,
} from '../src/scaffold.ts'

const templates = fileURLToPath(new URL('..', import.meta.url))

let folder: string
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), 'create-stet-'))
})
afterEach(() => rm(folder, { recursive: true }))

const create = async (isStatic = false, cloudflare: CloudflarePlugin = 1) => {
	const target = join(folder, 'my-app')
	await scaffold(target, 'my-app', { isStatic, cloudflare, versions: versions(), templates })
	const read = (file: string) => readFile(join(target, file), 'utf8')
	const files = (await readdir(target, { recursive: true, withFileTypes: true }))
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name).slice(target.length + 1))
		.sort()
	return { read, files }
}

describe('a new app', () => {
	it('has its name, a .gitignore and the versions of this repository', async () => {
		const { read, files } = await create()
		expect(files).toEqual([
			'.gitignore',
			'README.md',
			'package.json',
			'pnpm-workspace.yaml',
			'src/data/time.ts',
			'src/pages/cached.tsx',
			'src/pages/index.tsx',
			'tsconfig.json',
			'waku.config.ts',
			'wrangler.jsonc',
		])
		expect(await read('wrangler.jsonc')).toContain('"name": "my-app"')
		const manifest = JSON.parse(await read('package.json')) as Versions & { name: string }
		expect(manifest.name).toBe('my-app')
		expect(manifest.dependencies['@obelism/stet']).toMatch(/^\^\d/)
		expect(Object.values({ ...manifest.dependencies, ...manifest.devDependencies })).not.toContain(
			undefined,
		)
	})

	it('can be static', async () => {
		const { read, files } = await create(true)
		expect(files).not.toContain('src/pages/cached.tsx')
		expect(files).not.toContain('src/data/time.ts')
		expect(await read('waku.config.ts')).toContain('static: true')
		expect(await read('wrangler.jsonc')).not.toContain('durable-object')
	})

	it.each([
		['with a cache', false],
		['static', true],
	])('can be set up for plugin 2, %s', async (_, isStatic) => {
		const { read, files } = await create(isStatic, 2)
		expect(files).toEqual([
			'.gitignore',
			'README.md',
			'cloudflare.config.ts',
			'package.json',
			'pnpm-workspace.yaml',
			...(isStatic ? [] : ['src/data/time.ts', 'src/pages/cached.tsx']),
			'src/pages/index.tsx',
			'tsconfig.json',
			'vite.config.ts',
			'waku.config.ts',
		])
		const config = await read('cloudflare.config.ts')
		expect(config).toContain("name: 'my-app'")
		expect(config.includes('durable-object')).toBe(!isStatic)
		expect(await read('waku.config.ts')).toContain(isStatic ? 'static: true' : 'stet()')
		expect(await read('README.md')).toContain('# my-app')
		expect(await read('.gitignore')).toContain('.cloudflare')
		const manifest = JSON.parse(await read('package.json')) as Versions & {
			scripts: Record<string, string>
		}
		expect(manifest.scripts.deploy).toBe('waku build && cf deploy --prebuilt')
		expect(manifest.devDependencies).toHaveProperty('cf')
		expect(manifest.devDependencies).not.toHaveProperty('wrangler')
		expect(manifest.devDependencies['@cloudflare/vite-plugin']).toMatch(/^\^2\./)
		expect(Object.values({ ...manifest.dependencies, ...manifest.devDependencies })).not.toContain(
			undefined,
		)
	})

	it('is not made over other files', async () => {
		await create()
		await expect(create()).rejects.toThrow('my-app is not empty')
	})

	it('is made in a folder that only has a repository', async () => {
		await mkdir(join(folder, 'my-app', '.git'), { recursive: true })
		await expect(create()).resolves.toBeDefined()
	})

	it('is made in an empty folder', async () => {
		await writeFile(join(folder, 'file'), '')
		await expect(create()).resolves.toBeDefined()
	})
})

describe('the command', () => {
	it.each(['My-App', '-app', 'app-', 'a_b', 'a/b', '.', 'a'.repeat(64), ''])(
		'refuses the name %j',
		(name) => {
			expect(nameError(name)).toContain("can't name a Worker")
		},
	)

	it.each(['a', 'my-app', 'app2', 'a'.repeat(63)])('takes the name %j', (name) => {
		expect(nameError(name)).toBeUndefined()
	})

	it.each([
		['npm create', ['app', '--static']],
		['pnpm create', ['app', '--', '--static']],
		['pnpm create, flag first', ['--', '--static', 'app']],
	])('reads the arguments of %s', (_, args) => {
		expect(parseArguments(args)).toEqual({ name: 'app', isStatic: true })
	})

	it.each([
		[['app', '--cloudflare', '2'], 2],
		[['--cloudflare', '1', 'app'], 1],
		[['app', '--cloudflare=2'], 2],
		[['app', '--', '--cloudflare=1'], 1],
		[['app'], undefined],
	])('reads the setup of %j', (args, cloudflare) => {
		expect(parseArguments(args)).toEqual({ name: 'app', isStatic: false, cloudflare })
	})

	it.each([
		[['app', '--cloudflare'], ''],
		[['app', '--cloudflare', '3'], '3'],
		[['app', '--cloudflare='], ''],
		[['app', '--cloudflare=v2'], 'v2'],
		[['--cloudflare', 'app'], 'app'],
	])('refuses the setup of %j, with the usage', (args, value) => {
		expect(() => parseArguments(args)).toThrow(`--cloudflare takes 1 or 2, not "${value}". Usage:`)
	})

	it('takes . for this folder, under its name', () => {
		expect(destination('.', '/code/my-shop')).toEqual({
			target: '/code/my-shop',
			name: 'my-shop',
			here: true,
		})
		expect(() => destination('.', '/code/My Shop')).toThrow(
			/"My Shop" can't name a Worker.*It is the name of this folder/,
		)
		expect(nextSteps('my-shop', 'npm', true)).not.toContain('cd ')
		expect(nextSteps('my-shop', 'npm')).toContain('cd my-shop')
	})

	it('reads a name and --static', () => {
		expect(parseArguments(['a', '--static'])).toEqual({ name: 'a', isStatic: true })
		expect(() => parseArguments(['a', '--typo'])).toThrow('Unexpected "--typo"')
		expect(() => parseArguments(['a', 'b'])).toThrow('Unexpected "b"')
	})

	it.each([
		['pnpm/11.0.0 npm/? node/v26', 'pnpm'],
		['yarn/4.0.0 npm/? node/v26', 'yarn'],
		['bun/1.0.0 npm/? node/v22', 'bun'],
		['npm/11.0.0 node/v26', 'npm'],
		[undefined, 'npm'],
	])('takes %j for %s', (userAgent, manager) => {
		expect(packageManager(userAgent)).toBe(manager)
	})
})
