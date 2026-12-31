// What the user has to look at, read from the app's sources. Nothing is edited.

import { posix } from 'node:path'
import { isWakuMain, type Dirs, type Settings } from './adopt-cloudflare.ts'
import {
	keyOf,
	literal,
	parseModule,
	propertyOf,
	unwrap,
	walk,
	type Node,
	type Parse,
} from './adopt-source.ts'

/** The sources under `srcDir`, by their path in the app. */
export type Sources = Map<string, string>

const DOCS = 'https://github.com/Obelism/stet/blob/main/docs/existing-app.md'
export const docs = (section: string) => `${DOCS}#${section}`

const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx']
export const ownFile = (sources: Sources, srcDir: string, name: string) =>
	EXTENSIONS.map((extension) => posix.join(srcDir, `${name}${extension}`)).find((file) =>
		sources.has(file),
	)

/** A few names, and how many more there are. */
export const some = (names: string[], most = 4) =>
	names.length > most
		? `${names.slice(0, most).join(', ')} and ${names.length - most} more`
		: names.join(', ')

/** Handlers and classes of a Worker entry of the app's own, see step 3 of the docs. */
export function workerNotes(
	parse: Parse,
	sources: Sources,
	dirs: Dirs,
	settings: Settings,
): { notes: string[]; conflicts: string[] } {
	const main: unknown = settings.main ?? settings.entrypoint
	const named = typeof main === 'string' && !isWakuMain(main, dirs) ? posix.normalize(main) : ''
	const file = named || ownFile(sources, dirs.srcDir, 'worker')
	const notes: string[] = []
	const conflicts: string[] = []
	const handled: string[] = []
	if (settings.triggers?.crons?.length) {
		handled.push('scheduled')
	}
	if (settings.queues?.consumers?.length) {
		handled.push('queue')
	}
	if (!file) {
		if (handled.length) {
			notes.push(
				`The config has ${handled.join(' and ')} triggers, but there is no Worker entry to handle them. Add ${dirs.srcDir}/worker.ts: ${docs('3-if-you-have-your-own-worker-handlers')}`,
			)
		}
		return { notes, conflicts }
	}
	const code = sources.get(file)
	const body = code === undefined ? undefined : parseModule(parse, file, code)?.body
	const found: string[] = []
	for (const statement of body ?? []) {
		if (statement.type === 'ExportNamedDeclaration') {
			const name = statement.declaration?.id?.name as string | undefined
			if (statement.declaration?.type === 'ClassDeclaration' && name) {
				if (['App', 'Data', 'Images', 'RateLimiter', 'Revalidator'].includes(name)) {
					conflicts.push(`${file} exports a class ${name}, a name Stet needs: rename it`)
				}
				found.push(`the class ${name}`)
			}
		}
		if (statement.type === 'ExportDefaultDeclaration') {
			const value = unwrap(statement.declaration)
			for (const property of (value?.properties ?? []) as Node[]) {
				const key = keyOf(property)
				if (key) {
					found.push(key === 'fetch' ? 'its own fetch' : key)
				}
			}
		}
	}
	notes.push(
		`${file} is your own Worker entry${found.length ? ` (${some(found)})` : ''}. Add \`export * from '@obelism/stet/entry'\` to it, and export a default that keeps stet.fetch: ${docs('3-if-you-have-your-own-worker-handlers')}`,
	)
	return { notes, conflicts }
}

export function serverNotes(parse: Parse, sources: Sources, srcDir: string) {
	const notes: string[] = []
	const file = ownFile(sources, srcDir, 'waku.server')
	const body = file ? parseModule(parse, file, sources.get(file)!)?.body : undefined
	const adapter = body?.find(
		(statement) =>
			statement.type === 'ImportDeclaration' &&
			/^waku\/adapters\/(?!cloudflare$|default$)/.test(statement.source.value),
	)
	if (adapter) {
		notes.push(
			`${file} imports ${adapter.source.value}. Use waku/adapters/default, which Stet fills in.`,
		)
	}
	let handlers = false
	walk(body, (node) => {
		handlers ||= node.type === 'Property' && keyOf(node) === 'handlers'
	})
	if (handlers) {
		notes.push(
			`${file} passes \`handlers\` to the adapter, which Stet does not call. Move them to ${srcDir}/worker.ts: ${docs('3-if-you-have-your-own-worker-handlers')}`,
		)
	}
	return notes
}

export function middlewareNotes(sources: Sources, srcDir: string) {
	const folder = posix.join(srcDir, 'middleware')
	const files = [...sources.keys()]
		.filter((file) => file.startsWith(`${folder}/`) && !/\.(test|spec)\.|\.d\.ts$/.test(file))
		.map((file) => posix.relative(folder, file))
	return files.length
		? [
				`Middleware does not run on a cache hit. Move what has to run for every visit to \`onRequest\` before you turn caching on: ${folder}/{${some(files, 8)}}`,
			]
		: []
}

const VISITOR =
	/getRequest|getHeaders|getContext|getCookie|\bcookies?\b|searchParams|\bquery\s*[,}:?.]/i

/** What a page imports by a relative path, one level deep. */
function imports(sources: Sources, file: string, body: Node[]) {
	return body.flatMap((statement) => {
		const from = statement.source?.value as string | undefined
		if (statement.type !== 'ImportDeclaration' || !from?.startsWith('.')) {
			return []
		}
		const path = posix.join(posix.dirname(file), from).replace(/\.jsx?$/, '')
		const found = ['', ...EXTENSIONS, ...EXTENSIONS.map((extension) => `/index${extension}`)]
			.map((extension) => path + extension)
			.find((candidate) => sources.has(candidate))
		return found ? [sources.get(found)!] : []
	})
}

function renderOf(body: Node[]) {
	for (const statement of body) {
		if (statement.type !== 'ExportNamedDeclaration') {
			continue
		}
		const declaration = statement.declaration as Node | undefined
		const fn =
			declaration?.type === 'VariableDeclaration'
				? unwrap(
						(declaration.declarations as Node[]).find((item) => item.id.name === 'getConfig')?.init,
					)
				: declaration?.id?.name === 'getConfig'
					? declaration
					: undefined
		if (!fn) {
			continue
		}
		let value = unwrap(fn.body as Node | undefined)
		if (value?.type === 'BlockStatement') {
			value = unwrap(
				(value.body as Node[]).find((item) => item.type === 'ReturnStatement')?.argument,
			)
		}
		const render = propertyOf(value, 'render')
		if (value?.type !== 'ObjectExpression') {
			return 'unknown'
		}
		const set = render ? literal(render.value) : 'static'
		return set === 'static' || set === 'dynamic' ? set : 'unknown'
	}
	return 'static'
}

export function pageNotes(parse: Parse, sources: Sources, srcDir: string) {
	const folder = posix.join(srcDir, 'pages')
	const groups = { static: [] as string[], dynamic: [] as string[], visitor: [] as string[] }
	const catchAll: string[] = []
	for (const [file, code] of sources) {
		const path = posix.relative(folder, file)
		// Layouts, API routes and what Waku leaves out are not pages
		if (
			path.startsWith('..') ||
			/(^|\/)_|^api\/|\.(test|spec)\.|\.d\.ts$/.test(path) ||
			!/\.(tsx|jsx|ts|js)$/.test(path)
		) {
			continue
		}
		const body = parseModule(parse, file, code)?.body
		if (!body?.some((statement) => statement.type === 'ExportDefaultDeclaration')) {
			continue
		}
		const reads = [code, ...imports(sources, file, body)].some((source) => VISITOR.test(source))
		const render = renderOf(body)
		if (path.includes('[...') && render !== 'static') {
			catchAll.push(path)
		}
		if (render === 'static') {
			groups.static.push(path)
		} else {
			groups[reads ? 'visitor' : 'dynamic'].push(path)
		}
	}
	const notes: string[] = []
	if (catchAll.length) {
		notes.push(
			`Catch-all page ${some(catchAll)}: when you cache it, list the paths in \`match\`: ${docs('5-turn-on-one-page-at-a-time')}`,
		)
	}
	const lines = [
		['static already', groups.static],
		['dynamic, no sign of per-visitor data (candidates for `pageCache`)', groups.dynamic],
		['may read cookies, headers or search params', groups.visitor],
	] as const
	if (lines.some(([, files]) => files.length)) {
		notes.push(
			`Pages in ${folder} (a hint from the files and their relative imports, check before caching):\n${lines
				.filter(([, files]) => files.length)
				.map(([label, files]) => `${label}: ${some(files)}`)
				.join('\n')}`,
		)
	}
	return notes
}
