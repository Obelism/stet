// The counterpart of `fill-config.ts` for the Worker of `cloudflare.config.ts`,
// which version 2 of `@cloudflare/vite-plugin` reads.

import { cacheEntries, OBJECTS, type Fill } from './fill-config.ts'
import { workerExportsLines } from './lifecycle.ts'

type Binding = { type: string; worker?: string; exportName?: string }

type ExportEntry = {
	type: string
	cache?: { enabled: boolean }
	storage?: string
	state?: string
}

/** The parts of the Worker's config that are read or filled. */
export type WorkerConfigV2 = {
	name: string
	entrypoint?: string
	compatibilityFlags?: string[]
	cache?: { enabled: boolean; crossVersionCache?: boolean }
	assets?: { htmlHandling?: string; notFoundHandling?: string }
	env?: Record<string, Binding>
	exports?: Record<string, ExportEntry>
}

/** A copy of what `fillWorkerConfig` changes. The rest may hold what can't be cloned. */
export const copyWorkerConfig = ({
	cache,
	exports,
	...config
}: WorkerConfigV2): WorkerConfigV2 => ({
	...config,
	compatibilityFlags: [...(config.compatibilityFlags ?? [])],
	env: { ...config.env },
	assets: { ...config.assets },
	...(cache && { cache: { ...cache } }),
	...(exports && {
		exports: Object.fromEntries(
			Object.entries(exports).map(([name, entry]) => [name, { ...entry }]),
		),
	}),
})

/** The classes of Stet that the config binds to this Worker. */
export const boundWorkerClasses = (config: WorkerConfigV2) =>
	Object.values(config.env ?? {}).flatMap(({ type, worker, exportName }) =>
		type === 'durable-object' &&
		worker === config.name &&
		OBJECTS.some((object) => object.class_name === exportName)
			? [exportName!]
			: [],
	)

/** Whether the config says the class exists, so that Cloudflare creates it. */
function declared(config: WorkerConfigV2, name: string) {
	const entry = config.exports?.[name]
	return (
		entry?.type === 'durable-object' &&
		[undefined, 'created', 'expecting-transfer'].includes(entry.state)
	)
}

/**
 * Changes `config` in place.
 *
 * @returns What is wrong.
 */
export function fillWorkerConfig(config: WorkerConfigV2, { isStatic, classes, images }: Fill) {
	const errors: string[] = []
	const env = (config.env ??= {})
	/** Adds a binding that Stet reads under this name. */
	const bind = (name: string, binding: Binding, reads: string) => {
		const bound = env[name]
		if (bound) {
			if (bound.type !== binding.type) {
				errors.push(
					`"env.${name}" is a "${bound.type}" binding, but Stet needs ${name} for ${reads}. Give yours another name.`,
				)
			}
			return
		}
		// A Worker has one of these at most
		const other =
			(binding.type === 'assets' || binding.type === 'version-metadata') &&
			Object.keys(env).find((key) => env[key]!.type === binding.type)
		if (other) {
			errors.push(
				`"env.${other}" is the "${binding.type}" binding, but Stet reads it as ${name}. Rename it to "${name}", or leave it out.`,
			)
		} else {
			env[name] = binding
		}
	}

	const flags = (config.compatibilityFlags ??= [])
	if (!flags.includes('nodejs_als') && !flags.includes('nodejs_compat')) {
		flags.push('nodejs_als')
	}

	bind('ASSETS', { type: 'assets' }, 'the files')
	const assets = (config.assets ??= {})
	assets.htmlHandling ??= 'drop-trailing-slash'
	if (isStatic) {
		assets.notFoundHandling ??= '404-page'
		if (!images) {
			return errors
		}
	}

	if (config.cache?.enabled === false) {
		errors.push(
			'"cache.enabled" is false, but Stet keeps pages, data and images in Workers Cache. Remove "cache", or use stet({ static: true }) if nothing is cached.',
		)
	}
	const cache = (config.cache ??= { enabled: true })
	cache.crossVersionCache ??= true

	const exports = (config.exports ??= {})
	for (const [name, enabled, why] of cacheEntries(classes, isStatic)) {
		const entry = exports[name]
		if (!entry) {
			exports[name] = { type: 'worker', cache: { enabled } }
		} else if (entry.type !== 'worker' || (entry.cache && entry.cache.enabled !== enabled)) {
			errors.push(
				`"exports.${name}" has to be { type: 'worker', cache: { enabled: ${enabled} } }, or ${why}. Change it, or leave it out.`,
			)
		} else {
			entry.cache ??= { enabled }
		}
	}
	if (isStatic) {
		return errors
	}

	bind('VERSION', { type: 'version-metadata' }, 'the version of the Worker')
	// Without an `id`, `cf deploy` creates the namespace
	bind('DATA_FALLBACK', { type: 'kv' }, 'the copy of cached data')

	const missing: string[] = []
	for (const { name, class_name } of OBJECTS) {
		bind(name, { type: 'durable-object', worker: config.name, exportName: class_name }, class_name)
		const bound = env[name]!
		if (bound.type !== 'durable-object') {
			continue
		}
		if (bound.exportName !== class_name) {
			errors.push(
				`The Durable Object binding ${name} is for "${bound.exportName}", but Stet needs it for "${class_name}". Give yours another name.`,
			)
		} else if (bound.worker === config.name && !declared(config, class_name)) {
			missing.push(class_name)
		}
	}
	if (missing.length) {
		errors.push(
			`cloudflare.config.ts never creates the Durable Object ${missing.join(' and ')}, and Stet does not write that for you, as it decides what happens to stored data. Add these lines to "worker":\n\n${workerExportsLines(missing)}`,
		)
	}
	return errors
}
