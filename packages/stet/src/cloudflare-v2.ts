// Everything tied to version 2 of `@cloudflare/vite-plugin` and
// `cloudflare.config.ts`.
import { cloudflare } from '@cloudflare/vite-plugin'
import { dirname, join } from 'node:path'
import { exportedClasses, stetOptions, workerFile, workerProblem } from './app-facts.ts'
import { appPlugin, WORKER_MAIN } from './app-plugin.ts'
import { linkDist, reorderBuild, STATIC_BUILD, type AppPlugin } from './build-output.ts'
import type { CloudflareOptions } from './cloudflare-plugin.ts'
import { additionalModulesPlugin, srcDirPlugin } from './cloudflare-shared.ts'
import { boundWorkerClasses, fillWorkerConfig, type WorkerConfigV2 } from './fill-config-v2.ts'
import { sourcePath } from './paths.ts'

// The types of the version that is installed here are those of version 1
type PluginConfig = {
	viteEnvironment: { name: string; childEnvironments: string[] }
	inspectorPort: false
	remoteBindings?: boolean
	auxiliaryWorkers: { config: object }[]
	config: (loaded: { worker: WorkerConfigV2 }) => object
}

let noted = false

function noteEnvironment() {
	if (noted || !process.env.CLOUDFLARE_ENV) {
		return
	}
	noted = true
	// Vite takes no `mode` from a plugin, and `waku build` passes none
	console.log(
		'[stet] CLOUDFLARE_ENV picks no environment with @cloudflare/vite-plugin 2, and `waku build` always has the mode "production". Read the variable in cloudflare.config.ts to choose names and bindings.',
	)
}

export function cloudflarePlugins({
	worker,
	devWorkers,
	isStatic,
	remoteBindings,
}: CloudflareOptions) {
	const path = devWorkers.find((entry) => typeof entry === 'string')
	if (path !== undefined) {
		throw new Error(
			`[stet] stet({ devWorkers }) has the path "${path}", but @cloudflare/vite-plugin 2 takes Worker configs, not files. Pass the config itself: { name, compatibilityDate, entrypoint: './path/to/worker.ts' }.`,
		)
	}
	let main = worker
	let srcDir = ''
	let distDir = 'dist'
	const kept: (() => void)[] = []
	const reordered = new WeakSet<object>()
	const plugins = (cloudflare as unknown as (config: PluginConfig) => AppPlugin[])({
		viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
		inspectorPort: false,
		...(remoteBindings === undefined ? {} : { remoteBindings }),
		// `waku dev` does not join the dev registry
		auxiliaryWorkers: process.argv.includes('dev')
			? (devWorkers as object[]).map((config) => ({ config }))
			: [],
		// The plugin wants a new object
		config: (loaded) => {
			const config = structuredClone(loaded.worker)
			main ??= config.entrypoint
			const root = process.cwd()
			const source = join(root, srcDir)
			const file = workerFile(root, source, main)
			const errors = fillWorkerConfig(config, {
				isStatic,
				classes: exportedClasses(file),
				images: stetOptions(source).images,
			})
			const lacking =
				file && workerProblem(file, sourcePath(root, file), boundWorkerClasses(config))
			if (lacking) {
				errors.push(lacking)
			}
			if (errors.length) {
				throw new Error(`[stet] ${errors.join('\n\n')}`)
			}
			noteEnvironment()
			config.entrypoint = WORKER_MAIN
			return { ...loaded, worker: config }
		},
	})
	return [
		appPlugin(() => main, ['@obelism/stet/build-enhancer']),
		srcDirPlugin((found) => (srcDir = found)),
		// Waku's `distDir`, before the Cloudflare plugin replaces the folders in it
		{
			name: 'stet:dist-dir',
			configEnvironment: {
				order: 'post' as const,
				handler(name: string, { build }: { build?: { outDir?: string } }) {
					if (name === 'rsc' && build?.outDir) {
						distDir = dirname(build.outDir)
					}
				},
			},
		},
		...plugins,
		// The Cloudflare plugin would move these out of the Worker if it knew of
		// them when it describes the output
		additionalModulesPlugin((keep) => kept.push(keep)),
		{
			name: 'stet:build-output',
			configResolved(config: { command: string; plugins: readonly AppPlugin[] }) {
				const staticBuild = config.plugins.find(({ name }) => name === STATIC_BUILD)
				if (config.command !== 'build' || (staticBuild && reordered.has(staticBuild))) {
					return
				}
				reorderBuild(config.plugins, () => {
					for (const keep of kept.splice(0)) {
						keep()
					}
				})
				reordered.add(staticBuild!)
			},
			buildApp: {
				order: 'pre' as const,
				handler(builder: { config: { root: string } }) {
					linkDist(builder.config.root, distDir)
				},
			},
		},
	]
}
