// Version 2 of `@cloudflare/vite-plugin` puts its build in a place of its own, and
// describes it after every other step. Waku's static build needs `dist/`, and the
// description, to run.
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { OUTPUT_CONFIG, OUTPUT_DIR } from './build-enhancer.ts'
import { packageVersion } from './plugin-version.ts'

const DESCRIBE = 'vite-plugin-cloudflare:build-output'
export const STATIC_BUILD = 'waku:vite-plugins:static-build'

type Builder = { config: { root: string } }
type Handler = (this: unknown, builder: Builder) => Promise<void>
type BuildApp = Handler | { order?: 'pre' | 'post' | null; handler: Handler }
export type AppPlugin = { name: string; buildApp?: BuildApp | undefined }

type OutputConfig = { manifest: { mainModule: string; modules?: Record<string, unknown> } }

const handlerOf = (hook: BuildApp | undefined) =>
	typeof hook === 'function' ? hook : hook?.handler

function edit(root: string, change: (config: OutputConfig) => void) {
	const file = join(root, OUTPUT_CONFIG)
	const config = JSON.parse(readFileSync(file, 'utf8')) as OutputConfig
	change(config)
	writeFileSync(file, JSON.stringify(config))
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * Removes the file when `work` fails or the process is stopped, so that there is
 * nothing to deploy.
 */
export async function removeUnlessDone(file: string, work: () => Promise<void>) {
	const remove = () => rmSync(file, { force: true })
	const stop = (signal: NodeJS.Signals) => {
		remove()
		unlisten()
		process.kill(process.pid, signal)
	}
	const unlisten = () => {
		process.off('exit', remove)
		for (const signal of SIGNALS) {
			process.off(signal, stop)
		}
	}
	process.on('exit', remove)
	// First, so that no other listener ends the process while the file is there
	for (const signal of SIGNALS) {
		process.prependListener(signal, stop)
	}
	try {
		await work()
	} catch (error) {
		remove()
		throw error
	} finally {
		unlisten()
	}
}

/** Makes Waku's static build describe the output first. */
export function reorderBuild(plugins: readonly AppPlugin[], beforeStatic: () => void) {
	const describer = plugins.find(({ name }) => name === DESCRIBE)
	const staticBuild = plugins.find(({ name }) => name === STATIC_BUILD)
	const describe = handlerOf(describer?.buildApp)
	const build = handlerOf(staticBuild?.buildApp)
	if (!describe || !build) {
		throw new Error(
			`[stet] Can't build with @cloudflare/vite-plugin ${packageVersion('@cloudflare/vite-plugin')} and waku ${packageVersion('waku')}: the plugin ${describe ? STATIC_BUILD : DESCRIBE} has no "buildApp" step. Use versions that Stet was tested with, or report this at https://github.com/Obelism/stet/issues.`,
		)
	}
	delete describer!.buildApp
	staticBuild!.buildApp = {
		async handler(builder) {
			const { root } = builder.config
			await removeUnlessDone(join(root, OUTPUT_CONFIG), async () => {
				await describe.call(this, builder)
				edit(root, ({ manifest }) => {
					if (!existsSync(join(root, OUTPUT_DIR, 'bundle/worker.js'))) {
						throw new Error('[stet] The build has no worker.js.')
					}
					manifest.mainModule = 'worker.js'
				})
				beforeStatic()
				await build.call(this, builder)
				// Waku deletes what only static pages import
				edit(root, ({ manifest }) => {
					for (const name of Object.keys(manifest.modules ?? {})) {
						if (!existsSync(join(root, OUTPUT_DIR, 'bundle', name))) {
							delete manifest.modules![name]
						}
					}
				})
			})
		},
	}
}

/** Points `dist/server` and `dist/public`, where Waku works, into the Build Output. */
export function linkDist(root: string, distDir: string) {
	for (const [name, output] of [
		['server', 'bundle'],
		['public', 'assets'],
	] as const) {
		const link = resolve(root, distDir, name)
		const target = join(root, OUTPUT_DIR, output)
		mkdirSync(target, { recursive: true })
		mkdirSync(dirname(link), { recursive: true })
		rmSync(link, { recursive: true, force: true })
		// From where the link really is: `dist` can be a link itself. A junction
		// needs no rights on Windows
		symlinkSync(relative(realpathSync(dirname(link)), realpathSync(target)), link, 'junction')
	}
}
