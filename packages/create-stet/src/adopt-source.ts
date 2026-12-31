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

export type Comment = { start: number; end: number }

/** A JSONC object or array, which is a JavaScript expression too. */
export function parseJsonc(parse: Parse, code: string) {
	const prefix = 'export default '
	const parsed = parseModule(parse, 'config.js', prefix + code)
	const node = parsed?.body[0]?.declaration as Node | undefined
	if (!node || parsed!.body.length !== 1 || !isJson(node)) {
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
	return {
		node,
		comments: parsed!.comments.map(({ start, end }) => ({
			start: start - prefix.length,
			end: end - prefix.length,
		})),
	}
}

/** Whether there is nothing but written out values. */
function isJson(node: Node | null): boolean {
	switch (node?.type) {
		case 'Literal':
			return !node.regex && !node.bigint
		case 'UnaryExpression':
			return node.operator === '-' && typeof node.argument.value === 'number'
		case 'ArrayExpression':
			return (node.elements as (Node | null)[]).every(isJson)
		case 'ObjectExpression':
			return (node.properties as Node[]).every(
				(property) =>
					keyOf(property) !== undefined && !property.shorthand && isJson(property.value),
			)
		default:
			return false
	}
}

export function hasDuplicateKeys(node: Node) {
	let found = false
	walk(node, (at) => {
		if (at.type === 'ObjectExpression') {
			const keys = (at.properties as Node[]).map(keyOf)
			found ||= new Set(keys).size !== keys.length
		}
	})
	return found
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
	if (value?.type === 'UnaryExpression' && value.operator === '-') {
		return -(literal(value.argument) as number)
	}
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

/** The new text gets the line endings of the file. */
export function apply(code: string, edits: Edit[]) {
	const eol = code.includes('\r\n') ? '\r\n' : '\n'
	return [...edits]
		.sort((a, b) => b.start - a.start || b.end - a.end)
		.reduce(
			(result, { start, end, text }) =>
				result.slice(0, start) + text.replace(/\r?\n/g, eol) + result.slice(end),
			code,
		)
}

const lineStart = (code: string, at: number) => code.lastIndexOf('\n', at - 1) + 1
export const indentOf = (code: string, at: number) =>
	/^[ \t]*/.exec(code.slice(lineStart(code, at)))![0]

/** The code with its comments as spaces, so that punctuation can be looked for. */
const blank = (code: string, comments: Comment[]) =>
	comments.reduce(
		(result, { start, end }) =>
			result.slice(0, start) +
			result.slice(start, end).replace(/[^\r\n]/g, ' ') +
			result.slice(end),
		code,
	)

/**
 * Removes an item of a list with its comma, and its line when that is left empty,
 * along with a comment behind it.
 */
export function removeItem(
	code: string,
	comments: Comment[],
	{ start, end }: { start: number; end: number },
): Edit[] {
	const bare = blank(code, comments)
	const edits: Edit[] = []
	const after = /^\s*,/.exec(bare.slice(end))
	if (after) {
		end += after[0].length
	} else {
		// The last one: the comma before it would be left over
		const before = /,\s*$/.exec(bare.slice(0, start))
		if (before) {
			const comma = before.index
			const between = code.slice(comma + 1, start)
			if (!between.trim() && !between.includes('\n')) {
				start = comma
			} else {
				edits.push({ start: comma, end: comma + 1, text: '' })
			}
		}
	}
	const line = lineStart(code, start)
	const next = code.indexOf('\n', end)
	const lineEnd = next < 0 ? code.length : next + 1
	const runsOn = comments.some(
		(comment) => comment.start >= end && comment.start < lineEnd && comment.end > lineEnd,
	)
	if (!code.slice(line, start).trim() && !bare.slice(end, lineEnd).trim() && !runsOn) {
		start = line
		end = lineEnd
	} else if (after) {
		end += /^[ \t]*/.exec(code.slice(end))![0].length
	}
	return [...edits, { start, end, text: '' }]
}

/** Adds an item at the end of an object or array, in the style of the others. */
export function insertItem(
	code: string,
	comments: Comment[],
	container: Node,
	item: string,
): Edit[] {
	const bare = blank(code, comments)
	const items = (container.properties ?? container.elements) as Node[]
	const last = items.at(-1)
	const close = container.end - 1
	const unit = /\n([ \t]+)/.exec(code)?.[1] ?? '\t'
	const multiline = code.slice(container.start, close).includes('\n') || item.includes('\n')
	const indent =
		last && code.slice(lineStart(code, last.start), last.start).trim() === ''
			? indentOf(code, last.start)
			: indentOf(code, container.start) + unit
	const text = item.replaceAll('\n', `\n${indent}`).replaceAll('\t', unit)
	const comma = !!last && /^\s*,/.test(bare.slice(last.end, close))
	// Behind the last item, before any comment about it
	const separator = last && !comma ? [{ start: last.end, end: last.end, text: ',' }] : []
	const line = lineStart(code, close)

	if (bare.slice(line, close).trim() || line <= container.start) {
		if (last) {
			const at = comma ? bare.indexOf(',', last.end) + 1 : last.end
			return [{ start: at, end: at, text: comma ? ` ${text},` : `, ${text}` }]
		}
		const at = container.start + 1
		return code.slice(at, close).trim() || !multiline
			? [{ start: at, end: at, text: ` ${text} ` }]
			: [
					{
						start: at,
						end: close,
						text: `\n${indent}${text}\n${indentOf(code, container.start)}`,
					},
				]
	}
	// Not inside a comment that ends on the line of the bracket
	const inComment = comments.some((comment) => comment.start < line && comment.end > line)
	const added = inComment
		? { start: close, end: close, text: `\n${indent}${text}${comma ? ',' : ''}\n` }
		: { start: line, end: line, text: `${indent}${text}${comma ? ',' : ''}\n` }
	return [...separator, added]
}

/** Strings that adopt writes or takes out itself, and names that are no secret. */
const SAFE =
	/^(rsc|ssr|durable-object|sqlite|RateLimiter|Revalidator|v\d+|waku build && (wrangler deploy|cf deploy --prebuilt)|waku\/server-entry|(\.\/)?([\w-]+\/)?waku\.server(\.\w+)?|(\.\/)?dist\/server\/[\w./-]+|waku\/config|@obelism\/stet(\/vite)?|@cloudflare\/vite-plugin)$/

/**
 * The code to show: the app's strings, numbers and comments, any of which may be a
 * secret, are `…`. Lines stay as they were. Nothing when the code can't be read.
 */
export function redact(parse: Parse, path: string, code: string) {
	// A .gitignore can pass for JavaScript
	if (!/\.([cm]?[jt]sx?|jsonc?)$/.test(path)) {
		return
	}
	const isJsonc = /\.jsonc?$/.test(path)
	const read = isJsonc ? parseJsonc(parse, code) : parseModule(parse, path, code)
	if (!read) {
		return
	}
	const edits: Edit[] = read.comments.map(({ start, end }) => ({
		start: start + 2,
		end: code[start + 1] === '*' ? end - 2 : end,
		text: ' …',
	}))
	const modules = new Set<Node>()
	walk('node' in read ? read.node : read.body, (node) => {
		if (node.source && /^(Import|Export)/.test(node.type)) {
			modules.add(node.source)
		}
		if (node.type === 'TemplateElement' || node.type === 'JSXText') {
			edits.push({ start: node.start, end: node.end, text: '…' })
		} else if (node.type === 'Literal' && !modules.has(node)) {
			if (typeof node.value === 'string') {
				if (!SAFE.test(node.value)) {
					edits.push({ start: node.start + 1, end: node.end - 1, text: '…' })
				}
			} else if (node.value !== null && typeof node.value !== 'boolean') {
				edits.push({ start: node.start, end: node.end, text: '…' })
			}
		}
	})
	return edits
		.sort((a, b) => b.start - a.start)
		.reduce((result, { start, end, text }) => {
			const hidden = code.slice(start, end)
			// Template delimiters may be inside the range
			const shown =
				text === '…' ? hidden.replace(/[^\r\n`${}]+/g, '…') : hidden.replace(/.+/g, text)
			return result.slice(0, start) + shown + result.slice(end)
		}, code)
}
