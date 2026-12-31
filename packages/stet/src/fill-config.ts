// Adds what Stet needs to a Wrangler config. What the app says wins. Where that
// can't work it is an error, and Durable Object lifecycle is never written.

import { exportsLines } from './lifecycle.ts'

/** The parts of a Wrangler config that are read or filled. */
export type WranglerConfig = {
	compatibility_flags?: string[]
	cache?: { enabled?: boolean; cross_version_cache?: boolean }
	exports?: Record<string, ExportEntry>
	version_metadata?: { binding: string }
	assets?: {
		binding?: string
		directory?: string
		html_handling?: string
		not_found_handling?: string
	}
	kv_namespaces?: { binding: string; id?: string }[]
	durable_objects?: { bindings: { name: string; class_name: string; script_name?: string }[] }
	migrations?: {
		tag: string
		new_classes?: string[]
		new_sqlite_classes?: string[]
		renamed_classes?: { from: string; to: string }[]
		transferred_classes?: { to: string }[]
		deleted_classes?: string[]
	}[]
}

type ExportEntry = {
	type: string
	cache?: { enabled: boolean }
	storage?: string
	state?: string
}

export type Fill = {
	/** `static: true`: no cache, KV or Durable Objects. */
	isStatic: boolean
	/** The classes the Worker's entry exports. */
	classes: ReadonlySet<string>
	/** `images` is set in `src/stet.ts`. */
	images: boolean
}

export const OBJECTS = [
	{ name: 'RATE_LIMITER', class_name: 'RateLimiter' },
	{ name: 'REVALIDATOR', class_name: 'Revalidator' },
]

/** The classes of Stet that the config binds to this Worker. */
export const boundClasses = (config: WranglerConfig) =>
	(config.durable_objects?.bindings ?? [])
		.filter(
			({ class_name, script_name }) =>
				!script_name && OBJECTS.some((object) => object.class_name === class_name),
		)
		.map(({ class_name }) => class_name)

/** The entrypoints whose cache is set, and what goes wrong with it set otherwise. */
export function cacheEntries(classes: ReadonlySet<string>, isStatic: boolean) {
	const entries: [string, boolean, string][] = [
		['default', false, 'the Worker would be cached itself, and onRequest and draft mode skipped'],
	]
	for (const [name, why] of [
		['App', 'cached pages would be rendered for every visit'],
		['Data', 'data would be loaded from the source for every read'],
		['Images', 'every image would be transformed again'],
	] as const) {
		if (classes.has(name) && (!isStatic || name === 'Images')) {
			entries.push([name, true, why])
		}
	}
	return entries
}

/** Whether the config says the class exists, so that Cloudflare creates it. */
function declared(config: WranglerConfig, name: string) {
	const entry = config.exports?.[name]
	if (entry?.type === 'durable-object' && entry.state !== 'deleted') {
		return true
	}
	let exists = false
	for (const migration of config.migrations ?? []) {
		if (
			migration.new_sqlite_classes?.includes(name) ||
			migration.new_classes?.includes(name) ||
			migration.renamed_classes?.some(({ to }) => to === name) ||
			migration.transferred_classes?.some(({ to }) => to === name)
		) {
			exists = true
		}
		if (migration.deleted_classes?.includes(name)) {
			exists = false
		}
	}
	return exists
}

function lifecycle(config: WranglerConfig, missing: string[]) {
	const names = missing.join(' and ')
	const why = `The Wrangler config never creates the Durable Object ${names}, and Stet does not write that for you, as it decides what happens to stored data. Add`
	if (config.migrations?.length) {
		const used = new Set(config.migrations.map(({ tag }) => tag))
		let n = config.migrations.length + 1
		while (used.has(`v${n}`)) {
			n++
		}
		return `${why} this to "migrations":\n\n\t{ "tag": "v${n}", "new_sqlite_classes": ${JSON.stringify(missing)} }\n`
	}
	return `${why} these lines:\n\n${exportsLines(missing)}`
}

/**
 * Changes `config` in place.
 *
 * @returns The paths that were added, such as `kv_namespaces.0`, and what is wrong.
 */
export function fillConfig(config: WranglerConfig, { isStatic, classes, images }: Fill) {
	const added: string[] = []
	const errors: string[] = []
	const set = <T, K extends keyof T & string>(target: T, key: K, value: T[K], path: string) => {
		if (target[key] === undefined) {
			target[key] = value
			added.push(path)
		}
	}

	const flags = (config.compatibility_flags ??= [])
	if (!flags.includes('nodejs_als') && !flags.includes('nodejs_compat')) {
		added.push(`compatibility_flags.${flags.push('nodejs_als') - 1}`)
	}

	const assets = config.assets
	if (assets?.binding && assets.binding !== 'ASSETS') {
		errors.push(
			`"assets.binding" is "${assets.binding}", but Stet reads the files as ASSETS. Rename it to "ASSETS", or leave it out.`,
		)
	}
	if (!assets) {
		config.assets = {}
		added.push('assets')
	}
	set(config.assets!, 'binding', 'ASSETS', 'assets.binding')
	set(config.assets!, 'directory', './dist/public', 'assets.directory')
	set(config.assets!, 'html_handling', 'drop-trailing-slash', 'assets.html_handling')
	if (isStatic) {
		set(config.assets!, 'not_found_handling', '404-page', 'assets.not_found_handling')
		if (!images) {
			return { added, errors }
		}
	}

	if (config.cache?.enabled === false) {
		errors.push(
			'"cache.enabled" is false, but Stet keeps pages, data and images in Workers Cache. Remove "cache", or use stet({ static: true }) if nothing is cached.',
		)
	}
	if (!config.cache) {
		config.cache = {}
		added.push('cache')
	}
	set(config.cache, 'enabled', true, 'cache.enabled')
	set(config.cache, 'cross_version_cache', true, 'cache.cross_version_cache')

	if (!config.exports || !Object.keys(config.exports).length) {
		config.exports = {}
		added.push('exports')
	}
	for (const [name, enabled, why] of cacheEntries(classes, isStatic)) {
		const entry = config.exports[name]
		if (!entry) {
			config.exports[name] = { type: 'worker', cache: { enabled } }
			added.push(`exports.${name}`)
		} else if (entry.type !== 'worker' || (entry.cache && entry.cache.enabled !== enabled)) {
			errors.push(
				`"exports.${name}" has to be { "type": "worker", "cache": { "enabled": ${enabled} } }, or ${why}. Change it, or leave it out.`,
			)
		} else {
			set(entry, 'cache', { enabled }, `exports.${name}.cache`)
		}
	}
	if (isStatic) {
		return { added, errors }
	}

	const version = config.version_metadata
	if (version && version.binding !== 'VERSION') {
		errors.push(
			`"version_metadata.binding" is "${version.binding}", but Stet reads it as VERSION. Rename it to "VERSION", or leave it out.`,
		)
	}
	set(config, 'version_metadata', { binding: 'VERSION' }, 'version_metadata')

	const namespaces = (config.kv_namespaces ??= [])
	if (!namespaces.some(({ binding }) => binding === 'DATA_FALLBACK')) {
		added.push(`kv_namespaces.${namespaces.push({ binding: 'DATA_FALLBACK' }) - 1}`)
	}

	const objects = (config.durable_objects ??= { bindings: [] }).bindings
	const missing: string[] = []
	for (const object of OBJECTS) {
		const bound = objects.find(({ name }) => name === object.name)
		if (!bound) {
			added.push(`durable_objects.bindings.${objects.push({ ...object }) - 1}`)
		} else if (bound.class_name !== object.class_name) {
			errors.push(
				`The Durable Object binding ${object.name} is for "${bound.class_name}", but Stet needs it for "${object.class_name}". Give yours another name.`,
			)
			continue
		} else if (bound.script_name) {
			continue
		}
		if (!declared(config, object.class_name)) {
			missing.push(object.class_name)
		}
	}
	if (missing.length) {
		errors.push(lifecycle(config, missing))
	}
	return { added, errors }
}
