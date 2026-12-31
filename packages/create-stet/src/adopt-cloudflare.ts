// The app's Cloudflare config, by the rules of `fill-config.ts`,
// `fill-config-v2.ts` and `lifecycle.ts` of @obelism/stet.

import { posix } from 'node:path'
import {
	apply,
	insertItem,
	literal,
	parseJsonc,
	parseModule,
	propertyOf,
	removeItem,
	unwrap,
	type Node,
	type Parse,
} from './adopt-source.ts'

export const CLASSES = ['RateLimiter', 'Revalidator']
const BINDINGS: Record<string, string> = { RATE_LIMITER: 'RateLimiter', REVALIDATOR: 'Revalidator' }

/** The parts of a Wrangler config, or of `worker` in `cloudflare.config.ts`. */
export type Settings = Record<string, any>

export type CloudflareChange = {
	/** The new content, when the file can be edited. */
	code?: string
	/** What the edit does. */
	changes: string[]
	/** What has to be done by hand. */
	manual: string[]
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
		new RegExp(`^waku\\.server(\\.[cm]?[jt]sx?)?$`).test(posix.relative(srcDir, path)) ||
		path.startsWith(`${posix.normalize(distDir)}/`)
	)
}

const list = (value: unknown) => (Array.isArray(value) ? value : [])
const bindings = (config: Settings): Settings[] => list(config.durable_objects?.bindings)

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
	Object.entries({ default: false, App: true, Data: true, Images: true }).flatMap(
		([name, enabled]) => {
			const entry = exports?.[name]
			return entry && (entry.type !== 'worker' || (entry.cache && entry.cache.enabled === !enabled))
				? [
						`"exports.${name}" has to be a worker with its cache ${enabled ? 'on' : 'off'}, or left out`,
					]
				: []
		},
	)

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

/** Every environment on its own, as the build fills the one it builds. */
function allConflicts(config: Settings) {
	const found = new Set(wranglerConflicts(config))
	for (const [name, env] of Object.entries<Settings>(config.env ?? {})) {
		const { version_metadata: _, durable_objects: __, ...inherited } = config
		for (const conflict of wranglerConflicts({ ...inherited, ...env })) {
			if (!found.has(conflict)) {
				found.add(`env.${name}: ${conflict}`)
			}
		}
	}
	return [...found]
}

const exportsEntry = (name: string) =>
	`"${name}": { "type": "durable-object", "storage": "sqlite" }`

export function changeWrangler(
	parse: Parse,
	file: string,
	code: string,
	dirs: Dirs,
): CloudflareChange | undefined {
	const root = parseJsonc(parse, code)
	if (root?.type !== 'ObjectExpression') {
		return
	}
	const settings = literal(root) as Settings
	const result: CloudflareChange = {
		changes: [],
		manual: [],
		conflicts: allConflicts(settings),
		settings,
	}
	let changed = code
	const tree = () => parseJsonc(parse, changed)!

	const environments = Object.keys(settings.env ?? {})
	for (const env of [undefined, ...environments]) {
		const config = env === undefined ? settings : settings.env[env]
		if (typeof config?.main === 'string' && isWakuMain(config.main, dirs)) {
			const at =
				env === undefined ? tree() : propertyOf(propertyOf(tree(), 'env')!.value, env)!.value
			changed = apply(changed, [removeItem(changed, propertyOf(at, 'main')!)])
			result.changes.push(
				`removes ${env === undefined ? '' : `env.${env}.`}"main", which only names Waku's ${config.main.includes(dirs.distDir) ? 'build output' : 'server entry'}`,
			)
		}
	}

	const missing = missingClasses(settings)
	if (missing.length) {
		const migrations = list(settings.migrations)
		if (migrations.length) {
			const array = unwrap(propertyOf(tree(), 'migrations')!.value)!
			changed = apply(
				changed,
				insertItem(
					changed,
					array,
					`{ "tag": "${nextTag(migrations)}", "new_sqlite_classes": [${missing.map((name) => `"${name}"`).join(', ')}] }`,
				),
			)
			result.changes.push(`adds a migration that creates ${missing.join(' and ')}`)
		} else {
			const exports = propertyOf(tree(), 'exports')
			if (exports) {
				for (const name of missing) {
					const object = unwrap(propertyOf(tree(), 'exports')!.value)!
					changed = apply(changed, insertItem(changed, object, exportsEntry(name)))
				}
			} else {
				const trailing = !file.endsWith('.json')
				changed = apply(
					changed,
					insertItem(
						changed,
						tree(),
						`"exports": {\n${missing.map((name) => `\t${exportsEntry(name)}`).join(',\n')}${trailing ? ',' : ''}\n}`,
					),
				)
			}
			result.changes.push(`creates the Durable Objects ${missing.join(' and ')}`)
		}
	}
	for (const env of environments) {
		const own = settings.env[env]
		if (own?.migrations || own?.exports) {
			const lacks = missingClasses({
				...settings,
				...own,
			})
			if (lacks.length) {
				result.manual.push(
					`env.${env} has its own migrations or exports: create ${lacks.join(' and ')} there too.`,
				)
			}
		}
	}
	if (changed !== code) {
		result.code = changed
	}
	return result
}

/** Enough of TOML for the keys that are read here. */
export function readToml(code: string) {
	const root: Settings = {}
	let table = root
	const lines = code.split(/\r?\n/)
	for (let index = 0; index < lines.length; index++) {
		let line = lines[index]!.trim()
		const header = /^(\[\[?)\s*([^\]]+?)\s*\]\]?/.exec(line)
		if (header) {
			const path = header[2]!.split('.')
			const last = path.pop()!
			let at = root
			for (const part of path) {
				const next = (at[part] ??= {})
				at = Array.isArray(next) ? next.at(-1) : next
			}
			if (header[1] === '[[') {
				table = {}
				;(at[last] ??= []).push(table)
			} else {
				table = at[last] ??= {}
			}
			continue
		}
		const pair = /^([\w-]+)\s*=\s*(.*)$/.exec(line)
		if (!pair) {
			continue
		}
		let value = pair[2]!
		const open = () => value.split(/[[{]/).length - value.split(/[\]}]/).length
		while (open() > 0 && index < lines.length - 1) {
			line = lines[++index]!.trim()
			if (!line.startsWith('#')) {
				value += line
			}
		}
		const json = value
			.replace(/\s+#[^"']*$/, '')
			.replace(/'([^']*)'/g, '"$1"')
			.replace(/([{,]\s*)([\w-]+)\s*=/g, '$1"$2":')
			.replace(/,\s*([\]}])/g, '$1')
		try {
			table[pair[1]!] = JSON.parse(json)
		} catch {
			table[pair[1]!] = value
		}
	}
	return root
}

export function changeToml(code: string, dirs: Dirs): CloudflareChange {
	const settings = readToml(code)
	const manual: string[] = []
	if (typeof settings.main === 'string' && isWakuMain(settings.main, dirs)) {
		manual.push(`Remove \`main = "${settings.main}"\`, which only names Waku's own entry.`)
	}
	const missing = missingClasses(settings)
	if (missing.length) {
		const migrations = list(settings.migrations)
		const lines = migrations.length
			? `[[migrations]]\ntag = "${nextTag(migrations)}"\nnew_sqlite_classes = ${JSON.stringify(missing)}`
			: missing
					.map((name) => `[exports.${name}]\ntype = "durable-object"\nstorage = "sqlite"`)
					.join('\n\n')
		manual.push(`Add these lines, which create the Durable Objects of Stet:\n\n${lines}`)
	}
	return { changes: [], manual, conflicts: allConflicts(settings), settings }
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
		node = unwrap(node.body as Node)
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
	const manual: string[] = []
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
		manual.push("Remove `entrypoint`, which only names Waku's own entry.")
	}
	const missing = CLASSES.filter((name) => settings.exports?.[name]?.type !== 'durable-object')
	if (missing.length) {
		manual.push(
			`Add to \`worker\`, which creates the Durable Objects of Stet:\n\nexports: {\n${missing.map((name) => `\t${name}: { type: 'durable-object', storage: 'sqlite' },`).join('\n')}\n},`,
		)
	}
	return { changes: [], manual, conflicts, settings }
}
