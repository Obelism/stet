// What the user has to look at, read from the app's sources. Nothing is edited.

import { posix } from 'node:path'
import { isWakuMain, type Dirs, type Settings } from './adopt-cloudflare.ts'
import { keyOf, parseModule, unwrap, walk, type Node, type Parse } from './adopt-source.ts'

/** The sources under `srcDir`, by their path in the app. */
export type Sources = Map<string, string>

/**
 * `text` is one line. `block` is code or names to show under it. `blocks`: the
 * app does not build until it is done.
 */
export type Note = { text: string; block?: string; blocks?: true }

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
): { notes: Note[]; conflicts: string[] } {
	const main: unknown = settings.main ?? settings.entrypoint
	const named = typeof main === 'string' && !isWakuMain(main, dirs) ? posix.normalize(main) : ''
	const file = named || ownFile(sources, dirs.srcDir, 'worker')
	const notes: Note[] = []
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
			notes.push({
				text: `The config has ${handled.join(' and ')} triggers, but there is no Worker entry to handle them. Add ${dirs.srcDir}/worker.ts: ${docs('3-if-you-have-your-own-worker-handlers')}`,
			})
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
	notes.push({
		blocks: true,
		text: `${file} is your own Worker entry${found.length ? ` (${some(found)})` : ''}. Add \`export * from '@obelism/stet/entry'\` to it, and export a default that keeps stet.fetch: ${docs('3-if-you-have-your-own-worker-handlers')}`,
	})
	return { notes, conflicts }
}

export function serverNotes(parse: Parse, sources: Sources, srcDir: string) {
	const notes: Note[] = []
	const file = ownFile(sources, srcDir, 'waku.server')
	const body = file ? parseModule(parse, file, sources.get(file)!)?.body : undefined
	const adapter = body?.find(
		(statement) =>
			statement.type === 'ImportDeclaration' &&
			/^waku\/adapters\/(?!cloudflare$|default$)/.test(statement.source.value),
	)
	if (adapter) {
		notes.push({
			blocks: true,
			text: `${file} imports ${adapter.source.value}. Use waku/adapters/default, which Stet fills in.`,
		})
	}
	let handlers = false
	walk(body, (node) => {
		handlers ||= node.type === 'Property' && keyOf(node) === 'handlers'
	})
	if (handlers) {
		notes.push({
			text: `${file} passes \`handlers\` to the adapter, which Stet does not call. Move them to ${srcDir}/worker.ts: ${docs('3-if-you-have-your-own-worker-handlers')}`,
		})
	}
	return notes
}

export function middlewareNotes(sources: Sources, srcDir: string): Note[] {
	const folder = posix.join(srcDir, 'middleware')
	const files = [...sources.keys()]
		.filter((file) => file.startsWith(`${folder}/`) && !/\.(test|spec)\.|\.d\.ts$/.test(file))
		.map((file) => posix.relative(folder, file))
	return files.length
		? [
				{
					text: `Middleware does not run on a cache hit. Move what has to run for every visit to \`onRequest\` before you turn caching on: ${folder}/{${some(files, 8)}}`,
				},
			]
		: []
}

export function cachingNote(sources: Sources, srcDir: string): Note {
	const folder = posix.join(srcDir, 'pages')
	const catchAll = [...sources.keys()]
		.map((file) => posix.relative(folder, file))
		.filter((path) => path.includes('[...') && !/^\.\.|(^|\/)_|^api\/|\.(test|spec)\./.test(path))
	return {
		text: `Turn caching on one page at a time once the app runs: ${docs('5-turn-on-one-page-at-a-time')}${catchAll.length ? `. With a catch-all page (${some(catchAll)}), list the paths in \`match\`` : ''}`,
	}
}
