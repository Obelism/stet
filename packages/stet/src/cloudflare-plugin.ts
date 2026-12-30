// Everything tied to version 1 of `@cloudflare/vite-plugin` and its Wrangler
// config, so that another version is a change to this file.
import { cloudflare } from '@cloudflare/vite-plugin'
import { basename, join } from 'node:path'
import { exportedClasses, stetOptions, workerFile, workerProblem } from './app-facts.ts'
import { appPlugin, WORKER_MAIN } from './app-plugin.ts'
import { boundClasses, fillConfig, type WranglerConfig } from './fill-config.ts'
import { wakuSrcDir, type ScannedConfig } from './page-plugin.ts'
import { sourcePath } from './paths.ts'

type Plugins = NonNullable<ReturnType<typeof cloudflare>>

// What the Cloudflare plugin adds to the Worker as modules of their own
const ADDITIONAL_MODULE = /\.(?:wasm|bin|txt|html|sql)$/

type Output = {
	type: string
	fileName: string
	code?: string
	viteMetadata?: { importedAssets: Set<string> }
}

type WakuPlugin = { name?: string; config: (config: object) => Promise<ScannedConfig> }

let noted = false

// `wrangler deploy --env` after such a build deploys the top-level config
function noteEnvironments(defined: string[] | undefined) {
	if (noted || !defined?.length || process.env.CLOUDFLARE_ENV || !process.argv.includes('build')) {
		return
	}
	noted = true
	console.log(
		`[stet] Building the top-level environment. For another one build with CLOUDFLARE_ENV=${defined[0]}; \`wrangler deploy --env\` can't change it afterwards.`,
	)
}

export function cloudflarePlugins({
	worker,
	devWorkers,
	isStatic,
	remoteBindings,
}: {
	worker?: string | undefined
	devWorkers: string[]
	isStatic: boolean
	remoteBindings?: boolean | undefined
}) {
	let main = worker
	let srcDir = ''
	return [
		appPlugin(() => main),
		// Before the Cloudflare plugin, which asks for the config below in this same
		// hook. That is also before Waku's own plugin, so it is asked directly
		{
			name: 'stet:src-dir',
			async config(config: { plugins?: unknown }) {
				const waku = ([config.plugins].flat(Infinity) as (WakuPlugin | undefined)[]).find(
					(plugin) => plugin?.name === 'waku:vite-plugins:environments',
				)
				srcDir = wakuSrcDir((await waku?.config(config)) ?? {})
			},
		},
		...(cloudflare({
			viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
			inspectorPort: false,
			...(remoteBindings === undefined ? {} : { remoteBindings }),
			// `waku dev` does not join wrangler's dev registry
			auxiliaryWorkers: process.argv.includes('dev')
				? devWorkers.map((configPath) => ({ configPath }))
				: [],
			// Changed in place: what is returned would win over the app's own file
			config: (config) => {
				main ??= config.main
				const root = process.cwd()
				const source = join(root, srcDir)
				const file = workerFile(root, source, main)
				const { errors } = fillConfig(config as WranglerConfig, {
					isStatic,
					classes: exportedClasses(file),
					images: stetOptions(source).images,
				})
				const lacking =
					file &&
					workerProblem(file, sourcePath(root, file), boundClasses(config as WranglerConfig))
				if (lacking) {
					errors.push(lacking)
				}
				if (errors.length) {
					throw new Error(`[stet] ${errors.join('\n\n')}`)
				}
				noteEnvironments(config.definedEnvironments)
				config.main = WORKER_MAIN
			},
		}) as Plugins),
		// Waku deletes what only static pages import, going by `importedAssets`,
		// which these are missing from
		{
			name: 'stet:additional-modules',
			generateBundle(_options: unknown, bundle: Record<string, Output>) {
				const outputs = Object.values(bundle)
				const modules = outputs.filter(
					({ type, fileName }) => type === 'asset' && ADDITIONAL_MODULE.test(fileName),
				)
				for (const { code, viteMetadata } of outputs) {
					for (const { fileName } of modules) {
						if (code?.includes(basename(fileName))) {
							viteMetadata?.importedAssets.add(fileName)
						}
					}
				}
			},
		},
		// The Cloudflare plugin points the built config at Waku's entry
		{
			name: 'worker-main',
			generateBundle: {
				order: 'post' as const,
				handler(_options: unknown, bundle: Record<string, { type: string; source?: unknown }>) {
					const asset = bundle['wrangler.json']
					if (asset?.type === 'asset') {
						asset.source = JSON.stringify({
							...JSON.parse(String(asset.source)),
							main: 'worker.js',
						})
					}
				},
			},
		},
	]
}
