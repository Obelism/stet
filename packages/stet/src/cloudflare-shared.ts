// Plugins that both versions of `@cloudflare/vite-plugin` need.
import { basename } from 'node:path'
import { wakuSrcDir, type ScannedConfig } from './page-plugin.ts'

// What the Cloudflare plugin adds to the Worker as modules of their own
const ADDITIONAL_MODULE = /\.(?:wasm|bin|txt|html|sql)$/

type Output = {
	type: string
	fileName: string
	code?: string
	viteMetadata?: { importedAssets: Set<string> }
}

type WakuPlugin = { name?: string; config: (config: object) => Promise<ScannedConfig> }

// Before the Cloudflare plugin, which asks for its config in this same hook. That
// is also before Waku's own plugin, so it is asked directly
export const srcDirPlugin = (found: (srcDir: string) => void) => ({
	name: 'stet:src-dir',
	async config(config: { plugins?: unknown }) {
		const waku = ([config.plugins].flat(Infinity) as (WakuPlugin | undefined)[]).find(
			(plugin) => plugin?.name === 'waku:vite-plugins:environments',
		)
		found(wakuSrcDir((await waku?.config(config)) ?? {}))
	},
})

// Waku deletes what only static pages import, going by `importedAssets`, which
// these are missing from
export const additionalModulesPlugin = (
	defer: (markImported: () => void) => void = (markImported) => markImported(),
) => ({
	name: 'stet:additional-modules',
	generateBundle(_options: unknown, bundle: Record<string, Output>) {
		const outputs = Object.values(bundle)
		const modules = outputs.filter(
			({ type, fileName }) => type === 'asset' && ADDITIONAL_MODULE.test(fileName),
		)
		const imports: [Set<string>, string][] = []
		for (const { code, viteMetadata } of outputs) {
			for (const { fileName } of modules) {
				if (viteMetadata && code?.includes(basename(fileName))) {
					imports.push([viteMetadata.importedAssets, fileName])
				}
			}
		}
		defer(() => {
			for (const [assets, fileName] of imports) {
				assets.add(fileName)
			}
		})
	},
})
