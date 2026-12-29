// What can be told about an app by parsing its files.
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parseSync } from 'vite'

export const CLASSES = ['App', 'Data', 'Images', 'RateLimiter', 'Revalidator']
export const ENTRY = '@obelism/stet/entry'

/** `src/<name>` of an app, whichever extension it has. */
export const ownFile = (source: string, name: string) =>
	['ts', 'tsx', 'js', 'jsx']
		.map((extension) => join(source, `${name}.${extension}`))
		.find((file) => existsSync(file))

// Waku's pages may hold JSX in a `.js` file too
export const parse = (path: string, code: string) =>
	parseSync(path, code, /\.[mc]?js$/.test(path) ? { lang: 'jsx' } : {})

/** The file the Worker is built from, or nothing for the entry of the package. */
export function workerFile(root: string, source: string, main: string | undefined) {
	// Waku writes its server entry as `main`, which Stet runs already
	const isWaku =
		main === 'waku/server-entry' ||
		(!!main && /^waku\.server(?:\.[cm]?[jt]sx?)?$/.test(relative(source, resolve(root, main))))
	return main && !isWaku ? resolve(root, main) : ownFile(source, 'worker')
}

/** Which of the package's classes a Worker entry exports. */
export function exportedClasses(file: string | undefined) {
	if (!file || !existsSync(file)) {
		return new Set(CLASSES)
	}
	const exports = parse(file, readFileSync(file, 'utf8')).module.staticExports.flatMap(
		(statement) => statement.entries,
	)
	const stars = exports
		.filter((entry) => entry.importName.kind === 'AllButDefault')
		.map((entry) => entry.moduleRequest?.value)
	if (stars.includes(ENTRY)) {
		return new Set(CLASSES)
	}
	const parts = stars.includes('@obelism/stet/worker') ? ['Data', 'RateLimiter', 'Revalidator'] : []
	return new Set([...parts, ...exports.flatMap((entry) => entry.exportName.name ?? [])])
}

const STARS = [ENTRY, '@obelism/stet/worker']

/** Why a Worker entry of the app's own can't be run with these Durable Object bindings. */
export function workerProblem(file: string | undefined, path: string, bound: string[]) {
	if (!file || !existsSync(file)) {
		return
	}
	const exports = parse(file, readFileSync(file, 'utf8')).module.staticExports.flatMap(
		(statement) => statement.entries,
	)
	// What another `export *` brings can't be told
	const unknown = exports.some(
		(entry) =>
			entry.importName.kind === 'AllButDefault' &&
			!STARS.includes(entry.moduleRequest?.value ?? ''),
	)
	const classes = exportedClasses(file)
	const missing = unknown ? [] : bound.filter((name) => !classes.has(name))
	const lines = [
		...(missing.length ? [`export * from '${ENTRY}'`] : []),
		...(exports.some(
			({ exportName }) => exportName.kind === 'Default' || exportName.name === 'default',
		)
			? []
			: [`export { default } from '${ENTRY}'`]),
	]
	if (!lines.length) {
		return
	}
	const lacks = [
		...(missing.length ? [`${missing.join(' and ')}, which the Durable Object bindings name`] : []),
		...(lines.some((line) => line.includes('default')) ? ['a default handler'] : []),
	]
	return `${path} does not export ${lacks.join(', nor ')}. Add to it:\n\n${lines.map((line) => `\t${line}\n`).join('')}`
}

type Node = { type: string } & Partial<
	Record<
		| 'arguments'
		| 'callee'
		| 'computed'
		| 'declaration'
		| 'declarations'
		| 'expression'
		| 'id'
		| 'init'
		| 'key'
		| 'name'
		| 'properties'
		| 'value',
		unknown
	>
>

const WRAPPERS = ['TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression']

/** The object literal that is exported, followed through `defineStet` and variables. */
function exported(body: Node[]) {
	const locals = new Map<unknown, Node>()
	for (const statement of body) {
		if (statement.type === 'VariableDeclaration') {
			for (const { id, init } of statement.declarations as Node[]) {
				locals.set((id as Node).name, init as Node)
			}
		}
	}
	let value = body.find((statement) => statement.type === 'ExportDefaultDeclaration')
		?.declaration as Node | undefined
	for (let steps = 0; value && steps < 20; steps++) {
		if (value.type === 'ObjectExpression') {
			return value
		}
		if (value.type === 'Identifier') {
			value = locals.get(value.name)
		} else if (value.type === 'CallExpression') {
			value =
				(value.callee as Node).name === 'defineStet' ? (value.arguments as Node[])[0] : undefined
		} else {
			value = WRAPPERS.includes(value.type) ? (value.expression as Node) : undefined
		}
	}
}

/** What `src/stet.ts` sets, as far as it can be told without running it. */
export function stetOptions(source: string) {
	const file = ownFile(source, 'stet')
	const keys = new Set<string>()
	if (!file) {
		return { file, keys, images: false }
	}
	const body: Node[] = parse(file, readFileSync(file, 'utf8')).program.body
	const object = exported(body)
	let unreadable = !object
	for (const property of (object?.properties ?? []) as Node[]) {
		const key = property.key as Node | undefined
		if (!key || property.computed) {
			unreadable = true
		} else {
			keys.add(String(key.name ?? key.value))
		}
	}
	// Images that are set but not cached are transformed again for every request
	return { file, keys, images: unreadable || keys.has('images') }
}
