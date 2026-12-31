// The app's Cloudflare config, by the rules of `fill-config.ts`,
// `fill-config-v2.ts` and `lifecycle.ts` of @obelism/stet.

import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Note } from './adopt-notes.ts'
import {
	apply,
	hasDuplicateKeys,
	insertItem,
	literal,
	parseJsonc,
	parseModule,
	propertyOf,
	removeItem,
	unwrap,
	type Parse,
} from './adopt-source.ts'

export const CLASSES = ['RateLimiter', 'Revalidator']
export const BINDINGS: Record<string, string> = {
	RATE_LIMITER: 'RateLimiter',
	REVALIDATOR: 'Revalidator',
}
/** The entrypoints whose cache is set, and how. */
export const CACHED = { default: false, App: true, Data: true, Images: true }

/** The parts of a Wrangler config, or of `worker` in `cloudflare.config.ts`. */
export type Settings = Record<string, any>

export type CloudflareChange = {
	/** The new content, when the file can be edited. */
	code?: string
	/** What the edit does. */
	changes: string[]
	/** What has to be done by hand. */
	notes: Note[]
	/** What `stet()` can't work with. */
	conflicts: string[]
	settings: Settings
}

export type Dirs = { srcDir: string; distDir: string }

/** `main` that names Waku's own server entry, or what Waku built from it. */
export function isWakuMain(main: string, { srcDir, distDir }: Dirs) {
	const path = posix.normalize(main)
	return (
		main === 'waku/server-entry' ||
		/^waku\.server(\.[cm]?[jt]sx?)?$/.test(posix.relative(srcDir, path)) ||
		path.startsWith(`${posix.normalize(distDir)}/`)
	)
}

const list = (value: unknown) => (Array.isArray(value) ? value : [])
const bindings = (config: Settings): Settings[] => list(config.durable_objects?.bindings)

const isLive = (entry: Settings) =>
	entry.type === 'durable-object' &&
	[undefined, 'created', 'expecting-transfer'].includes(entry.state)

/** Whether the config says the class exists, so that Cloudflare creates it. */
function declared(config: Settings, name: string) {
	const entry = config.exports?.[name]
	if (entry?.type === 'durable-object' && entry.state !== 'deleted') {
		return true
	}
	let exists = false
	for (const migration of list(config.migrations)) {
		exists =
			(exists ||
				list(migration.new_sqlite_classes).includes(name) ||
				list(migration.new_classes).includes(name) ||
				list(migration.renamed_classes).some(({ to }) => to === name) ||
				list(migration.transferred_classes).some(({ to }) => to === name)) &&
			!list(migration.deleted_classes).includes(name)
	}
	return exists
}

const missingClasses = (config: Settings) =>
	CLASSES.filter(
		(name) =>
			!declared(config, name) &&
			!bindings(config).some((binding) => binding.class_name === name && binding.script_name),
	)

function nextTag(migrations: Settings[]) {
	const used = new Set(migrations.map(({ tag }) => tag))
	let n = migrations.length + 1
	while (used.has(`v${n}`)) {
		n++
	}
	return `v${n}`
}

const cacheConflict = (exports: Settings | undefined) =>
	Object.entries(CACHED).flatMap(([name, enabled]) => {
		const entry = exports?.[name]
		return entry && (entry.type !== 'worker' || (entry.cache && entry.cache.enabled === !enabled))
			? [
					`"exports.${name}" has to be a worker with its cache ${enabled ? 'on' : 'off'}, or left out`,
				]
			: []
	})

const CACHE_OFF =
	'"cache.enabled" is false, but Stet keeps pages, data and images in Workers Cache: remove "cache"'

function wranglerConflicts(config: Settings) {
	const conflicts: string[] = []
	const { assets, version_metadata: version } = config
	if (assets?.binding && assets.binding !== 'ASSETS') {
		conflicts.push(`rename "assets.binding" "${assets.binding}" to "ASSETS"`)
	}
	if (config.cache?.enabled === false) {
		conflicts.push(CACHE_OFF)
	}
	conflicts.push(...cacheConflict(config.exports))
	if (version?.binding && version.binding !== 'VERSION') {
		conflicts.push(`rename "version_metadata.binding" "${version.binding}" to "VERSION"`)
	}
	for (const { name, class_name, script_name } of bindings(config)) {
		if (BINDINGS[name] && BINDINGS[name] !== class_name) {
			conflicts.push(`the Durable Object binding ${name} is Stet's: give yours another name`)
		} else if (!script_name && CLASSES.includes(class_name) && BINDINGS[name] !== class_name) {
			conflicts.push(
				`your Durable Object class ${class_name} has the name of one of Stet's: rename it (with a "renamed_classes" migration)`,
			)
		}
	}
	return conflicts
}

const environments = (config: Settings) => Object.entries<Settings>(config.env ?? {})

/** Every environment on its own, as the build fills the one it builds. */
function allConflicts(config: Settings) {
	const found = new Set(wranglerConflicts(config))
	for (const [name, env] of environments(config)) {
		const { version_metadata: _, durable_objects: __, ...inherited } = config
		for (const conflict of wranglerConflicts({ ...inherited, ...env })) {
			if (!found.has(conflict)) {
				found.add(`env.${name}: ${conflict}`)
			}
		}
	}
	return [...found]
}

const entry = { type: 'durable-object', storage: 'sqlite' }
const entryText = (name: string) => `"${name}": { "type": "durable-object", "storage": "sqlite" }`
const exportsText = (names: string[], trailing = true) =>
	`"exports": {\n${names.map((name) => `\t${entryText(name)}`).join(',\n')}${trailing ? ',' : ''}\n}`
const migrationText = (tag: string, names: string[]) =>
	`{ "tag": "${tag}", "new_sqlite_classes": [${names.map((name) => `"${name}"`).join(', ')}] }`

const isStrictJson = (code: string) => {
	try {
		JSON.parse(code)
		return true
	} catch {
		return false
	}
}

/**
 * How the Durable Objects get created: the same way everywhere, as Wrangler takes
 * no environment with both `migrations` and `exports`.
 */
function lifecycle(settings: Settings, file: string) {
	const envs = environments(settings)
	const all = [settings, ...envs.map(([, env]) => env)]
	const migrates = all.some((config) => list(config.migrations).length)
	const notes: Note[] = []
	const missing = missingClasses(settings)
	const gone = [
		...new Set(
			all.flatMap((config) =>
				CLASSES.filter(
					(name) =>
						config.exports?.[name] &&
						!isLive(config.exports[name]) &&
						!list(config.migrations).length,
				),
			),
		),
	]
	const exported = all.some((config) =>
		Object.values<Settings>(config.exports ?? {}).some((item) => item?.type === 'durable-object'),
	)
	if (gone.length) {
		notes.push({
			blocks: true,
			text: `${file}: "exports" has ${gone.join(' and ')} as something other than a live Durable Object, as after going back from Stet, so no lines are added. Once that change is deployed, replace the entry; the class starts with no data:`,
			block: exportsText(gone),
		})
		return { missing: [], migrates, notes }
	}
	if (migrates && exported) {
		notes.push({
			blocks: true,
			text: `${file}: it has both "migrations" and Durable Objects in "exports", which Wrangler refuses in one environment. Settle on one, and create RateLimiter and Revalidator with it.`,
		})
		return { missing: [], migrates, notes }
	}
	for (const [name, env] of envs) {
		const own = migrates ? env.migrations : env.exports
		const lacks =
			own === undefined
				? []
				: missingClasses({ ...env, [migrates ? 'exports' : 'migrations']: undefined })
		if (lacks.length) {
			notes.push({
				text: `${file}: env.${name} has its own "${migrates ? 'migrations' : 'exports'}", so add there too:`,
				block: migrates ? migrationText(nextTag(list(env.migrations)), lacks) : exportsText(lacks),
			})
		}
	}
	return { missing, migrates, notes }
}

export function changeWrangler(
	parse: Parse,
	file: string,
	code: string,
	dirs: Dirs,
): CloudflareChange | undefined {
	const read = parseJsonc(parse, code)
	if (read?.node.type !== 'ObjectExpression') {
		return
	}
	const settings = literal(read.node) as Settings
	const { missing, migrates, notes } = lifecycle(settings, file)
	const result: CloudflareChange = {
		changes: [],
		notes,
		conflicts: allConflicts(settings),
		settings,
	}

	const mains = [undefined, ...environments(settings).map(([name]) => name)].filter((env) => {
		const main = env === undefined ? settings.main : settings.env[env]?.main
		return typeof main === 'string' && isWakuMain(main, dirs)
	})
	const tag = nextTag(list(settings.migrations))

	// What the new file has to hold
	const expected = structuredClone(settings)
	for (const env of mains) {
		delete (env === undefined ? expected : expected.env[env]).main
	}
	if (missing.length && migrates) {
		expected.migrations = [...list(expected.migrations), { tag, new_sqlite_classes: missing }]
	} else if (missing.length) {
		expected.exports = {
			...expected.exports,
			...Object.fromEntries(missing.map((name) => [name, entry])),
		}
	}
	const changes = [
		...mains.map(
			(env) =>
				`removes ${env === undefined ? '' : `env.${env}.`}"main", which only names Waku's own entry or build`,
		),
		...(missing.length
			? [
					migrates
						? `adds a migration that creates ${missing.join(' and ')}`
						: `creates the Durable Objects ${missing.join(' and ')}`,
				]
			: []),
	]
	if (!changes.length) {
		return result
	}

	try {
		let changed = code
		const now = () => parseJsonc(parse, changed)!
		const at = (name: string) => unwrap(propertyOf(now().node, name)?.value)
		for (const env of mains) {
			const { node, comments } = now()
			const object =
				env === undefined ? node : propertyOf(unwrap(propertyOf(node, 'env')!.value), env)!.value
			changed = apply(changed, removeItem(changed, comments, propertyOf(object, 'main')!))
		}
		const add = (container: () => ReturnType<typeof at>, text: string) => {
			changed = apply(changed, insertItem(changed, now().comments, container()!, text))
		}
		const root = () => now().node
		if (missing.length && migrates) {
			if (settings.migrations === undefined) {
				add(
					root,
					`"migrations": [\n\t${migrationText(tag, missing)}${file.endsWith('.json') ? '' : ','}\n]`,
				)
			} else {
				add(() => at('migrations'), migrationText(tag, missing))
			}
		} else if (missing.length) {
			if (settings.exports === undefined) {
				add(root, exportsText(missing, !file.endsWith('.json')))
			} else {
				for (const name of missing) {
					add(() => at('exports'), entryText(name))
				}
			}
		}

		const proof = parseJsonc(parse, changed)
		if (
			proof &&
			!hasDuplicateKeys(proof.node) &&
			isDeepStrictEqual(literal(proof.node), expected) &&
			(!file.endsWith('.json') || !isStrictJson(code) || isStrictJson(changed))
		) {
			return { ...result, code: changed, changes }
		}
	} catch {
		// Left to the user below
	}
	notes.push({
		blocks: true,
		text: `${file}: it could not be edited safely. Change it yourself:`,
		block: [
			...mains.map((env) => `remove ${env === undefined ? '' : `env.${env}.`}"main"`),
			...(missing.length
				? [migrates ? `add to "migrations": ${migrationText(tag, missing)}` : exportsText(missing)]
				: []),
		].join('\n'),
	})
	return result
}

/** TOML is not parsed. */
export function tomlChange(file: string): CloudflareChange {
	return {
		changes: [],
		conflicts: [],
		settings: {},
		notes: [
			{
				blocks: true,
				text: `${file}: TOML is not read, so conflicts aren't checked: \`npx @obelism/stet config\` reports them. Remove \`main\` if it only names Waku's entry, and create the Durable Objects with these lines, or with one more migration if it has [[migrations]]:`,
				block: CLASSES.map(
					(name) => `[exports.${name}]\ntype = "durable-object"\nstorage = "sqlite"`,
				).join('\n\n'),
			},
		],
	}
}

/** `worker` of `cloudflare.config.ts`, when it is written out. */
function workerObject(parse: Parse, code: string) {
	const body = parseModule(parse, 'cloudflare.config.ts', code)?.body
	let node = unwrap(
		body?.find((statement) => statement.type === 'ExportDefaultDeclaration')?.declaration,
	)
	if (node?.type === 'CallExpression') {
		node = unwrap(node.arguments[0])
	}
	if (node?.type === 'ArrowFunctionExpression') {
		node = unwrap(node.body)
	}
	const worker = unwrap(propertyOf(node, 'worker')?.value)
	return { parsed: !!body, worker: worker?.type === 'ObjectExpression' ? worker : undefined }
}

export function changeWorkerConfig(
	parse: Parse,
	code: string,
	dirs: Dirs,
): CloudflareChange | undefined {
	const { parsed, worker } = workerObject(parse, code)
	if (!parsed) {
		return
	}
	const settings = worker ? (literal(worker) as Settings) : {}
	const notes: Note[] = []
	const conflicts = cacheConflict(settings.exports)
	if (settings.cache?.enabled === false) {
		conflicts.push(CACHE_OFF)
	}
	for (const [name, binding] of Object.entries<Settings>(settings.env ?? {})) {
		const fixed = { assets: 'ASSETS', 'version-metadata': 'VERSION' }[binding?.type as string]
		if (fixed && fixed !== name) {
			conflicts.push(`rename "env.${name}" to "${fixed}"`)
		}
	}
	if (typeof settings.entrypoint === 'string' && isWakuMain(settings.entrypoint, dirs)) {
		notes.push({
			text: "cloudflare.config.ts: remove `entrypoint`, which only names Waku's own entry.",
		})
	}
	const missing = CLASSES.filter((name) => settings.exports?.[name]?.type !== 'durable-object')
	if (missing.length) {
		notes.push({
			blocks: true,
			text: 'cloudflare.config.ts: add to `worker`, which creates the Durable Objects of Stet:',
			block: `exports: {\n${missing.map((name) => `\t${name}: { type: 'durable-object', storage: 'sqlite' },`).join('\n')}\n},`,
		})
	}
	return { changes: [], notes, conflicts, settings }
}
