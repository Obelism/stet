import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import type { Plugin } from 'vite'
import { stet } from '../src/vite.ts'

// Not exported by Waku
const waku = dirname(createRequire(import.meta.url).resolve('waku/package.json'))
const { pruneBuildOutput } = await import(
	pathToFileURL(join(waku, 'dist/lib/utils-build/prune-build.js')).href
)

const plugin = stet()
	.plugins.flat()
	.find((entry) => (entry as Plugin).name === 'stet:additional-modules') as Plugin
const generateBundle = plugin.generateBundle as (options: object, bundle: object) => void

let root: string
afterAll(() => rm(root, { recursive: true }))

const chunk = (fileName: string, code: string, rest: object = {}) => ({
	type: 'chunk',
	fileName,
	code,
	moduleIds: [] as string[],
	imports: [] as string[],
	dynamicImports: [] as string[],
	viteMetadata: { importedAssets: new Set<string>(), importedCss: new Set<string>() },
	...rest,
})

describe('a module of the Cloudflare plugin, such as a .wasm', () => {
	it('is deleted when only static pages import it, and kept otherwise', async () => {
		root = await mkdtemp(join(tmpdir(), 'prune-'))
		const page = (name: string, code: string) =>
			chunk(`assets/${name}.js`, code, {
				isDynamicEntry: true,
				facadeModuleId: join(root, 'src', `pages/${name}.tsx`),
			})
		const assets = ['only-static-a1.wasm', 'shared-b2.wasm', 'lazy-c3.bin', 'unrelated-d4.txt']
		const bundle = Object.fromEntries(
			[
				chunk('index.js', '', {
					isEntry: true,
					dynamicImports: ['assets/about.js', 'assets/live.js'],
				}),
				page('about', 'import a from "./only-static-a1.wasm"; import b from "./shared-b2.wasm"'),
				page('live', 'import b from "./shared-b2.wasm"; await import("./lazy-c3.bin")'),
				...assets.map((name) => ({ type: 'asset', fileName: `assets/${name}` })),
			].map((output) => [output.fileName, output]),
		)
		for (const fileName of Object.keys(bundle)) {
			const file = join(root, 'dist/server', fileName)
			await mkdir(dirname(file), { recursive: true })
			await writeFile(file, '')
		}

		generateBundle({}, bundle)
		await pruneBuildOutput({
			rootDir: root,
			srcDir: 'src',
			distDir: 'dist',
			rscBundle: bundle,
			prunableFiles: ['pages/about.tsx'],
			serverReferenceModuleIds: new Set(),
		})

		const left = await Promise.all(
			assets.map((name) =>
				access(join(root, 'dist/server/assets', name)).then(
					() => name,
					() => undefined,
				),
			),
		)
		expect(left.filter(Boolean)).toEqual(['shared-b2.wasm', 'lazy-c3.bin', 'unrelated-d4.txt'])
	})
})
