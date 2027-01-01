import { cloudflarePlugins, type WorkerDefinition } from './cloudflare-plugin.ts'
import { WORKER_MAIN } from './app-plugin.ts'
import { modulePlugin } from './module-plugin.ts'
import { droppedChangesPlugin } from './dropped-changes.ts'
import { pagesPlugin } from './page-plugin.ts'
import { CONFIG_PLUGIN, type StetConfig } from './report.ts'

/** The `vite` option of `waku.config.ts`. */
export function stet({
	worker,
	plugins = [],
	devWorkers = [],
	cssLayers = [],
	static: isStatic = false,
	remoteBindings,
}: {
	/**
	 * The Worker's entry. Otherwise `main` of the Wrangler config (`entrypoint`
	 * of `cloudflare.config.ts`), `src/worker.ts`, or the one of this package.
	 */
	worker?: string
	/** Vite plugins, placed before the Cloudflare ones. @default [] */
	plugins?: unknown[]
	/**
	 * Workers to run next to the app under `waku dev`: the paths of Wrangler
	 * configs, or Worker configs with `@cloudflare/vite-plugin` 2.
	 *
	 * @default []
	 */
	devWorkers?: (string | WorkerDefinition)[]
	/** The order of the app's CSS layers, lowest first. @default [] */
	cssLayers?: string[]
	/**
	 * Every page is static: no cache, KV or Durable Objects. Anything that would
	 * need them fails the build. Static files are served without running the
	 * Worker, so `onRequest` can't guard them.
	 *
	 * @default false
	 */
	static?: boolean
	/**
	 * With `false`, the build and `waku dev` open no remote session for bindings
	 * such as `AI`. Otherwise the Cloudflare Vite plugin decides.
	 */
	remoteBindings?: boolean
} = {}) {
	return {
		environments: {
			rsc: {
				optimizeDeps: {
					include: ['hono/tiny'],
					// It imports a virtual module, which pre-bundling can't resolve
					exclude: ['@obelism/stet'],
				},
				build: {
					rolldownOptions: { platform: 'neutral' as const, input: { worker: WORKER_MAIN } },
				},
			},
			ssr: {
				optimizeDeps: { include: ['waku > rsc-html-stream/server'] },
				build: { rolldownOptions: { platform: 'neutral' as const } },
			},
		},
		plugins: [
			droppedChangesPlugin(),
			pagesPlugin({ isStatic }),
			modulePlugin((id) => id === `\0${WORKER_MAIN}`),
			// For `npx @obelism/stet config`
			{ name: CONFIG_PLUGIN, api: { worker, isStatic } satisfies StetConfig },
			// Waku links the stylesheets of components before the root's, so the
			// order has to be stated by every file that opens a layer
			...(cssLayers.length
				? [
						{
							name: 'css-layer-order',
							enforce: 'pre' as const,
							transform(code: string, id: string) {
								const opensLayer = /@layer\b|@import[^;]*\slayer\s*[(;]/.test(code)
								if (id.split('?')[0]!.endsWith('.css') && opensLayer) {
									return `@layer ${cssLayers.join(', ')};\n${code}`
								}
							},
						},
					]
				: []),
			...(plugins as ReturnType<typeof cloudflarePlugins>),
			...cloudflarePlugins({ worker, devWorkers, isStatic, remoteBindings }),
		],
	}
}
