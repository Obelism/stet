// Finds what an app has, so that it needs no Worker, server entry or imports of
// its own.
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { ENTRY, ownFile, workerFile } from './app-facts.ts'
import { findDataFiles } from './data-files.ts'
import { wakuSrcDir } from './page-plugin.ts'
import { importLine, isWithin } from './paths.ts'

export const WORKER_MAIN = 'virtual:stet/main'
const DATA = 'virtual:stet/data'
const OPTIONS = 'virtual:stet/options'
const BUILD_ENHANCERS = 'virtual:stet/build-enhancers'
/** How the adapter of this package names the one it wraps. */
const WRAPPED_ADAPTER = 'virtual:stet/waku-adapter'

/**
 * `main` is what the Wrangler config names, when it does. `buildEnhancers` take
 * the place of Waku's.
 */
export function appPlugin(
	main: () => string | undefined,
	buildEnhancers?: string[] | undefined,
): Plugin {
	let root = ''
	let source = ''
	const loaded = new Map<string, string>()
	const loads = new Map<string, number>()

	const modules: Record<string, () => Promise<string> | string> = {
		[BUILD_ENHANCERS]: () => `export default ${JSON.stringify(buildEnhancers)}\n`,
		[DATA]: async () =>
			(await findDataFiles(source)).map((file) => importLine(source, file)).join(''),
		[OPTIONS]: () => {
			const file = ownFile(source, 'stet')
			return file ? `export { default } from ${JSON.stringify(file)}\n` : 'export default {}\n'
		},
		[WORKER_MAIN]: () => {
			const target = JSON.stringify(workerFile(root, source, main()) ?? ENTRY)
			return `export * from ${target}\nexport { default } from ${target}\n`
		},
	}

	return {
		name: 'stet:app',
		enforce: 'pre',
		configResolved(config) {
			root = config.root
			source = join(root, wakuSrcDir(config))
		},
		resolveId(id, importer, options) {
			if (Object.hasOwn(modules, id)) {
				return `\0${id}`
			}
			if (id === WRAPPED_ADAPTER) {
				return this.resolve('waku/adapters/cloudflare', importer, options)
			}
			// The first is what Waku's own server entry names when the app has none
			if (id === 'waku/adapters/default' || id === 'waku/adapters/cloudflare') {
				// From here, where the package can always name itself
				return this.resolve('@obelism/stet/adapter', fileURLToPath(import.meta.url), options)
			}
		},
		async load(id) {
			const make = id.startsWith('\0') ? modules[id.slice(1)] : undefined
			if (!make) {
				return
			}
			const turn = (loads.get(id) ?? 0) + 1
			loads.set(id, turn)
			const code = await make()
			// An older load that finishes late is not what Vite keeps
			if (turn === loads.get(id)) {
				loaded.set(id, code)
			}
			return code
		},
		// A new or removed file can change what these hold
		async hotUpdate({ file, modules: changed }) {
			if (!isWithin(source, file)) {
				return
			}
			const stale = []
			for (const [id, code] of loaded) {
				const module = this.environment.moduleGraph.getModuleById(id)
				const next = await Promise.resolve(modules[id.slice(1)]!()).catch(() => code)
				if (module && next !== code) {
					this.environment.moduleGraph.invalidateModule(module)
					stale.push(module)
				}
			}
			return stale.length ? [...changed, ...stale] : undefined
		},
	}
}
