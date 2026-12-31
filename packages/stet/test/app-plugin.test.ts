import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appPlugin, WORKER_MAIN } from '../src/app-plugin.ts'
import { findDataFiles, usesDefineData } from '../src/data-files.ts'

describe('a module that defines data', () => {
	it.each([
		"import { defineData } from '@obelism/stet'",
		"import { hardPurge, defineData as define } from '@obelism/stet'",
		"import * as stet from '@obelism/stet'",
		"export { defineData } from '@obelism/stet'",
		"export * from '@obelism/stet'",
	])('is one that says %s', (code) => {
		expect(usesDefineData('a.ts', code)).toBe(true)
	})

	it.each([
		"import { revalidateTags } from '@obelism/stet'",
		"import type { defineData } from '@obelism/stet'",
		"import { type defineData, hardPurge } from '@obelism/stet'",
		"import { defineData } from './mine'",
		"// import { defineData } from '@obelism/stet'",
		"export const sample = `import { defineData } from '@obelism/stet'`",
	])('is not one that says %s', (code) => {
		expect(usesDefineData('a.ts', code)).toBe(false)
	})
})

const DEFINES = "import { defineData } from '@obelism/stet'\n"

describe('what an app has', () => {
	let root: string

	const write = async (file: string, code = DEFINES) => {
		await mkdir(dirname(join(root, file)), { recursive: true })
		await writeFile(join(root, file), code)
	}

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'stet-app-'))
		await write('src/pages/index.tsx', 'export default () => null')
	})
	afterEach(() => rm(root, { recursive: true }))

	const load = async (id: string, main?: string) => {
		const plugin = appPlugin(() => main)
		const resolved = plugin.configResolved as (config: object) => void
		resolved({
			root,
			environments: { client: { optimizeDeps: { entries: ['src/pages/**/*.*'] } } },
		})
		return (plugin.load as (id: string) => Promise<string>)(`\0${id}`)
	}
	const imported = (code: string) =>
		[...code.matchAll(/"([^"]+)"/g)].map(([, file]) => file!.replace(`${root}/`, ''))

	it.each(['./src/waku.server', 'src/waku.server.tsx', 'waku/server-entry'])(
		'does not take the server entry of Waku for a Worker: %s',
		async (main) => {
			await write('src/waku.server.tsx', 'export default {}')
			expect(await load(WORKER_MAIN, main)).toContain('@obelism/stet/entry')
			await write('src/worker.ts', 'export default {}')
			expect(imported(await load(WORKER_MAIN, main))[0]).toBe('src/worker.ts')
		},
	)

	it('finds data anywhere under the source folder, but not in tests or entries', async () => {
		await write('src/lib/shop/server.ts')
		await write('src/data/index.ts')
		await write('src/pages/inline.tsx')
		for (const file of ['src/worker.ts', 'src/waku.server.tsx', 'src/data/index.test.ts']) {
			await write(file)
		}
		await write('src/types.d.ts')
		expect(await findDataFiles(join(root, 'src'))).toEqual([
			'data/index.ts',
			'lib/shop/server.ts',
			'pages/inline.tsx',
		])
		expect(imported(await load('virtual:stet/data'))).toEqual([
			'src/data/index.ts',
			'src/lib/shop/server.ts',
			'src/pages/inline.tsx',
		])
	})

	it('refuses a data file that Vite would read as a query', async () => {
		await write('src/lib/q?x.ts')
		await expect(load('virtual:stet/data')).rejects.toThrow(
			'src/lib/q?x.ts defines data, but Vite reads ? and # in a file name as a query. Rename it.',
		)
	})

	it('takes the options of src/stet.ts, and none without it', async () => {
		expect(await load('virtual:stet/options')).toBe('export default {}\n')
		await write('src/stet.ts', 'export default {}')
		expect(imported(await load('virtual:stet/options'))).toEqual(['src/stet.ts'])
	})

	it('uses the entry of the package, then src/worker.ts, then `main`', async () => {
		const target = async (main?: string) => imported(await load(WORKER_MAIN, main))[0]
		expect(await target()).toBe('@obelism/stet/entry')
		await write('src/worker.ts', '')
		expect(await target()).toBe('src/worker.ts')
		expect(await target('./src/other.ts')).toBe('src/other.ts')
	})
})

describe('the adapter of an app', () => {
	const resolve = async (id: string) => {
		const found = vi.fn(async (next: string) => ({ id: next }))
		const hook = appPlugin(() => undefined).resolveId as (
			this: object,
			id: string,
			importer: string,
			options: object,
		) => Promise<{ id: string } | undefined>
		return (await hook.call({ resolve: found }, id, '/app/src/waku.server.ts', {}))?.id
	}

	it.each(['waku/adapters/default', 'waku/adapters/cloudflare'])(
		'is that of this package for %s',
		async (id) => {
			expect(await resolve(id)).toBe('@obelism/stet/adapter')
		},
	)

	it("is Waku's own for the adapter of this package", async () => {
		expect(await resolve('virtual:stet/waku-adapter')).toBe('waku/adapters/cloudflare')
	})

	it('leaves the build enhancer alone', async () => {
		expect(await resolve('waku/adapters/cloudflare-build-enhancer')).toBeUndefined()
	})
})
