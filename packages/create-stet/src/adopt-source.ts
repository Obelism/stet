// Reading parsed files and editing their text in place, so that formatting and
// comments stay.

/** Any node of the parser's tree. */
export type Node = { type: string; start: number; end: number; [key: string]: any }

/** `parseSync` of the app's own Vite. */
export type Parse = (
	path: string,
	code: string,
	options?: { lang: 'jsx' },
) => { program: any; errors: unknown[]; comments: { start: number; end: number }[] }

export type Edit = { start: number; end: number; text: string }

/** The tree of a module, or nothing when it has a syntax error. */
export function parseModule(parse: Parse, path: string, code: string) {
	const { program, errors, comments } = parse(
		path,
		code,
		/\.[mc]?js$/.test(path) ? { lang: 'jsx' } : undefined,
	)
	return errors.length ? undefined : { body: program.body as Node[], comments }
}

/** A JSONC object or array, which is a JavaScript expression too. */
export function parseJsonc(parse: Parse, code: string) {
	const prefix = 'export default '
	const parsed = parseModule(parse, 'config.js', prefix + code)
	const node = parsed?.body[0]?.declaration as Node | undefined
	if (!node || parsed!.body.length !== 1) {
		return
	}
	const shift = (node: unknown) => {
		if (Array.isArray(node)) {
			node.forEach(shift)
		} else if (node && typeof node === 'object') {
			const at = node as Node
			if (typeof at.start === 'number') {
				at.start -= prefix.length
				at.end -= prefix.length
			}
			Object.values(at).forEach(shift)
		}
	}
	shift(node)
	return node
}

const WRAPPERS = ['TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression']

export function unwrap(node: Node | undefined) {
	while (node && WRAPPERS.includes(node.type)) {
		node = node.expression as Node
	}
	return node
}

export const keyOf = (property: Node): string | undefined =>
	property.type === 'Property' && !property.computed
		? String(property.key.name ?? property.key.value)
		: undefined

export const propertyOf = (node: Node | undefined, name: string) =>
	node?.type === 'ObjectExpression'
		? (node.properties as Node[]).find((property) => keyOf(property) === name)
		: undefined

/** The value as far as it is written out. What would have to run is left out. */
export function literal(node: Node | undefined): unknown {
	const value = unwrap(node)
	if (value?.type === 'Literal') {
		return value.value
	}
	if (value?.type === 'TemplateLiteral' && !value.expressions.length) {
		return value.quasis[0].value.cooked
	}
	if (value?.type === 'ArrayExpression') {
		return (value.elements as Node[]).map((element) => literal(element))
	}
	if (value?.type === 'ObjectExpression') {
		return Object.fromEntries(
			(value.properties as Node[]).flatMap((property) => {
				const key = keyOf(property)
				return key === undefined ? [] : [[key, literal(property.value)]]
			}),
		)
	}
}

/** Every node below, keys and member names apart from what they refer to. */
export function walk(node: unknown, visit: (node: Node) => void) {
	if (Array.isArray(node)) {
		for (const child of node) {
			walk(child, visit)
		}
		return
	}
	if (!node || typeof node !== 'object' || typeof (node as Node).type !== 'string') {
		return
	}
	const at = node as Node
	visit(at)
	for (const [name, child] of Object.entries(at)) {
		const isName =
			(name === 'key' && !at.computed && !at.shorthand) ||
			(name === 'property' && at.type === 'MemberExpression' && !at.computed)
		if (!isName) {
			walk(child, visit)
		}
	}
}

/** How often a name is used, imports apart. */
export function references(body: Node[], name: string) {
	let count = 0
	walk(
		body.filter((statement) => statement.type !== 'ImportDeclaration'),
		(node) => {
			if (node.type === 'Identifier' && node.name === name) {
				count++
			}
		},
	)
	return count
}

export const apply = (code: string, edits: Edit[]) =>
	[...edits]
		.sort((a, b) => b.start - a.start || b.end - a.end)
		.reduce(
			(result, { start, end, text }) => result.slice(0, start) + text + result.slice(end),
			code,
		)

const lineStart = (code: string, at: number) => code.lastIndexOf('\n', at - 1) + 1
export const indentOf = (code: string, at: number) =>
	/^[ \t]*/.exec(code.slice(lineStart(code, at)))![0]

/** Removes an item of a list with its comma, and its line when that is left empty. */
export function removeItem(code: string, { start, end }: { start: number; end: number }): Edit {
	const after = /^[ \t]*,/.exec(code.slice(end))
	if (after) {
		end += after[0].length
	} else {
		// The last one: the comma before it would be left over
		const before = /,\s*$/.exec(code.slice(0, start))
		if (before) {
			start -= before[0].length
		}
	}
	const head = code.slice(lineStart(code, start), start)
	const tail = /^[ \t]*(?:\r?\n|$)/.exec(code.slice(end))
	if (!head.trim() && tail) {
		start -= head.length
		end += tail[0].length
	} else if (after) {
		end += /^[ \t]*/.exec(code.slice(end))![0].length
	}
	return { start, end, text: '' }
}

/** Adds an item at the end of an object or array, in the style of the others. */
export function insertItem(code: string, container: Node, item: string): Edit[] {
	const items = (container.properties ?? container.elements) as Node[]
	const last = items.at(-1)
	const close = container.end - 1
	const unit = /\n([ \t]+)/.exec(code)?.[1] ?? '\t'
	const inside = code.slice(container.start + 1, close)
	const multiline = inside.includes('\n') || item.includes('\n')
	const indent =
		last && code.slice(lineStart(code, last.start), last.start).trim() === ''
			? indentOf(code, last.start)
			: indentOf(code, container.start) + unit
	const text = item.replaceAll('\n', `\n${indent}`).replaceAll('\t', unit)

	const head = code.slice(lineStart(code, close), close)
	const onOwnLine = !head.trim()
	// Comments between the last item and the closing bracket stay above the new one
	const comma = !!last && /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*,/.test(code.slice(last.end, close))
	const after = comma ? code.indexOf(',', last.end) + 1 : (last?.end ?? close)
	if (!onOwnLine) {
		if (last) {
			return [{ start: after, end: after, text: comma ? ` ${text},` : `, ${text}` }]
		}
		if (multiline) {
			const outer = indentOf(code, container.start)
			return [{ start: container.start + 1, end: close, text: `\n${indent}${text},\n${outer}` }]
		}
		return [{ start: container.start + 1, end: close, text: ` ${text} ` }]
	}
	const line = close - head.length
	const added = { start: line, end: line, text: `${indent}${text}${comma ? ',' : ''}\n` }
	return last && !comma ? [{ start: last.end, end: last.end, text: ',' }, added] : [added]
}
