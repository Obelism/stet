// Tells `define-data` which file is running and, under `waku dev`, what changed.
import { parseSync, type Plugin } from 'vite'
import { sourcePath } from './paths.ts'

const CHANGES = 'virtual:stet/changes/'
const SOURCE = /\.(?:[tj]sx?|[mc][tj]s)$/

type Statement = {
	type: string
	declaration?: Statement | null
	declarations?: { init?: { type: string } | null }[]
	expression?: { type: string }
}

/** Whether running the module calls something, as defining data does. */
function calls(id: string, code: string) {
	const body = parseSync(id, code, { lang: 'jsx' }).program.body as Statement[]
	return body.some((statement) => {
		const inner = statement.declaration ?? statement
		return [
			inner.type,
			inner.expression?.type,
			...(inner.declarations ?? []).map((declarator) => declarator.init?.type),
		].includes('CallExpression')
	})
}

/** @param isEntry Whether a module is the Worker's entry. */
export function modulePlugin(isEntry: (id: string, root: string) => boolean): Plugin {
	let root = ''
	let dev = false
	let generation = 0
	let loaded = 0
	const changed = new Set<string>()

	const isOwn = (file: string) => SOURCE.test(file) && !file.includes('/node_modules/')

	return {
		name: 'stet:modules',
		enforce: 'post',
		configResolved(config) {
			root = config.root
			dev = config.command === 'serve'
		},
		resolveId(id) {
			return id.startsWith(CHANGES) ? `\0${id}` : undefined
		},
		load(id) {
			if (id.startsWith(`\0${CHANGES}`)) {
				loaded = generation
				return `globalThis[Symbol.for('stet.changes')] = { files: ${JSON.stringify([...changed])} }\n`
			}
		},
		transform(code, id) {
			const file = id.split('?')[0]!
			const entry = isEntry(id, root)
			if (this.environment.name !== 'rsc' || !(entry || (isOwn(file) && !id.startsWith('\0')))) {
				return
			}
			// Kept to what can define data in a build, as a mark keeps a module from being dropped
			if (!dev && (entry || !calls(file, code))) {
				return
			}
			const first = entry && generation ? `import '${CHANGES}${generation}';` : ''
			if (id.startsWith('\0')) {
				return first ? { code: `${first}${code}`, map: null } : undefined
			}
			const marked = JSON.stringify(sourcePath(root, file))
			// On the first line, so that the lines stay where they are
			return {
				code: `${first}globalThis[Symbol.for('stet.module')]={file:${marked}};${code}`,
				map: null,
			}
		},
		hotUpdate({ file, type, modules }) {
			if (
				this.environment.name !== 'rsc' ||
				!isOwn(file) ||
				(type === 'update' && !modules.length)
			) {
				return
			}
			// Kept until the Worker has read them
			if (loaded === generation) {
				changed.clear()
			}
			changed.add(sourcePath(root, file))
			generation++
			const entries = [...this.environment.moduleGraph.idToModuleMap.values()].filter(
				(module) => module.id && isEntry(module.id, root),
			)
			for (const module of entries) {
				this.environment.moduleGraph.invalidateModule(module)
			}
			return [...modules, ...entries]
		},
	}
}
