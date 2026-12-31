// What `npx @obelism/stet config` prints: the config of the app with what Stet adds marked.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { exportedClasses, stetOptions, workerFile, workerProblem } from './app-facts.ts'
import { boundClasses, fillConfig, type WranglerConfig } from './fill-config.ts'
import { sourcePath } from './paths.ts'
import { pluginMajor } from './plugin-version.ts'

export const CONFIG_PLUGIN = 'stet:config'
export type StetConfig = { worker: string | undefined; isStatic: boolean }

type Raw = Record<string, unknown> & { env?: Record<string, object> }
type Wrangler = {
	unstable_readConfig: (args: {
		config: string
		env?: string
	}) => WranglerConfig & { main?: string }
	experimental_readRawConfig: (args: { config: string }) => { rawConfig: Raw }
}

export const USAGE = 'Usage: npx @obelism/stet config [--env <name>]'

/** The environment that `npx @obelism/stet config` was asked for. */
export function parseCommand(args: string[]) {
	try {
		const { values, positionals } = parseArgs({
			args,
			options: { env: { type: 'string' } },
			allowPositionals: true,
		})
		if (positionals.join() === 'config' && values.env !== '') {
			return { env: values.env }
		}
	} catch {
		// An unknown option, or `--env` without a name
	}
	throw new Error(USAGE)
}

export function configFile(root: string) {
	const file = ['waku.config.ts', 'waku.config.js'].find((name) => existsSync(join(root, name)))
	if (!file) {
		throw new Error('No waku.config.ts here. Run this in the folder of the app.')
	}
	return file
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object'

/** JSON with a comment on the lines of the added paths. */
export function annotate(value: unknown, added: Set<string>) {
	const lines: string[] = []
	const write = (value: unknown, path: string, depth: number, key: string, marked: boolean) => {
		const indent = '\t'.repeat(depth)
		const own = !marked && added.has(path)
		const note = own ? ' // added by Stet' : ''
		if (!isRecord(value) || !Object.keys(value).length) {
			lines.push(`${indent}${key}${JSON.stringify(value)},${note}`)
			return
		}
		const array = Array.isArray(value)
		lines.push(`${indent}${key}${array ? '[' : '{'}${note}`)
		for (const [name, inner] of Object.entries(value)) {
			write(
				inner,
				path ? `${path}.${name}` : name,
				depth + 1,
				array ? '' : `${JSON.stringify(name)}: `,
				marked || own,
			)
		}
		lines.push(`${indent}${array ? ']' : '}'},`)
	}
	write(value, '', 0, '', false)
	return lines.join('\n').replace(/,$/, '')
}

export async function report(root: string, userConfig: object, env: string | undefined) {
	const { srcDir = 'src', vite } = userConfig as {
		srcDir?: string
		vite?: { plugins?: unknown[] }
	}
	const plugins = [vite?.plugins ?? []].flat(3)
	const stet = plugins.find(
		(plugin): plugin is { name: string; api: StetConfig } =>
			isRecord(plugin) && plugin.name === CONFIG_PLUGIN,
	)?.api
	if (!stet) {
		throw new Error('waku.config.ts does not set `vite: stet()`.')
	}
	if (pluginMajor() === 2) {
		throw new Error(
			"`npx @obelism/stet config` reads a Wrangler config, so it does not work with @cloudflare/vite-plugin 2. Run `waku build`: .cloudflare/output/v1/workers/default/worker.config.json has what gets deployed, with what Stet adds, and a config Stet can't work with fails the build.",
		)
	}
	// Not a dependency of the package: an app has it to deploy with
	const name = 'wrangler'
	const wrangler = (await import(name)) as Wrangler
	const path = ['jsonc', 'json', 'toml']
		.map((extension) => join(root, `wrangler.${extension}`))
		.find((file) => existsSync(file))
	if (!path) {
		throw new Error('No wrangler.jsonc here.')
	}
	const config = wrangler.unstable_readConfig({ config: path, ...(env ? { env } : {}) })
	const { rawConfig } = wrangler.experimental_readRawConfig({ config: path })
	const main = stet.worker ?? (rawConfig.main as string | undefined)
	const source = join(root, srcDir)
	const file = workerFile(root, source, main)
	const { added, errors } = fillConfig(config, {
		isStatic: stet.isStatic,
		classes: exportedClasses(file),
		images: stetOptions(source).images,
	})
	const lacking = file && workerProblem(file, sourcePath(root, file), boundClasses(config))
	if (lacking) {
		errors.push(lacking)
	}
	// Only what the app says and Stet adds, not every default of Wrangler
	const shown = new Set([
		...Object.keys(rawConfig),
		...Object.keys(env ? (rawConfig.env?.[env] ?? {}) : {}),
		...added.map((entry) => entry.split('.')[0]!),
	])
	shown.delete('$schema')
	shown.delete('env')
	const resolved = Object.fromEntries(
		Object.entries(config).filter(([key, value]) => shown.has(key) && value !== undefined),
	)
	if (main) {
		resolved.main = main
	}
	return { text: annotate(resolved, new Set(added)), errors }
}
