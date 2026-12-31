// The `vite` option of `waku.config.ts`. An edit is only made when all of it is
// understood, and the result is checked. Otherwise the file stays, and the user
// gets the snippet.

import type { Note } from './adopt-notes.ts'
import {
	apply,
	indentOf,
	insertItem,
	keyOf,
	literal,
	parseModule,
	propertyOf,
	redact,
	references,
	removeItem,
	unwrap,
	walk,
	type Comment,
	type Edit,
	type Node,
	type Parse,
} from './adopt-source.ts'

const VITE = '@obelism/stet/vite'
const CLOUDFLARE = '@cloudflare/vite-plugin'

export type ConfigChange =
	| { kind: 'stet' }
	/** `spreads` are the plugins that may hold a cloudflare() call. */
	| { kind: 'edit'; code: string; spreads: string[] }
	| { kind: 'manual'; reason: string; snippet?: Note['block'] }

export type ReadConfig = {
	/** The config object, when it is written out. */
	object?: Node
	/** Why it isn't. */
	reason?: string
	body: Node[]
	comments: Comment[]
}

/** Nothing when the file has a syntax error. */
export function readWakuConfig(parse: Parse, file: string, code: string): ReadConfig | undefined {
	const parsed = parseModule(parse, file, code)
	if (!parsed) {
		return
	}
	const { body, comments } = parsed
	let node = body.find((statement) => statement.type === 'ExportDefaultDeclaration')
		?.declaration as Node | undefined
	node = unwrap(node)
	if (node?.type === 'Identifier') {
		const name = node.name as string
		const local = body
			.flatMap((statement) => (statement.declarations ?? []) as Node[])
			.find((declaration) => declaration.id.name === name)
		// Anything else that uses it may change it
		node = references(body, name) === 2 ? unwrap(local?.init) : undefined
	}
	if (node?.type === 'CallExpression' && node.callee.name === 'defineConfig') {
		node = unwrap(node.arguments[0])
	}
	if (node?.type !== 'ObjectExpression') {
		return { body, comments, reason: 'its default export is not a written out object' }
	}
	return { body, comments, object: node }
}

/** Whether the config already gets its plugins from Stet. */
export const usesStet = ({ body }: ReadConfig) =>
	body.some(
		(statement) => statement.type === 'ImportDeclaration' && statement.source.value === VITE,
	)

/** The imports of `cloudflare` that can be followed to its calls. */
function cloudflareImports(body: Node[]) {
	return body.flatMap((statement) =>
		statement.type === 'ImportDeclaration' && statement.source.value === CLOUDFLARE
			? (statement.specifiers as Node[])
					.filter((specifier) => specifier.imported?.name === 'cloudflare')
					.map((specifier) => ({ statement, specifier, local: specifier.local.name as string }))
			: [],
	)
}

/** Whether the package is reached in another way than by importing `cloudflare`. */
function otherAccess(body: Node[]) {
	let mentions = 0
	walk(body, (node) => {
		const text = node.type === 'TemplateElement' ? node.value.raw : node.value
		if (
			(node.type === 'Literal' || node.type === 'TemplateElement') &&
			typeof text === 'string' &&
			text.startsWith(CLOUDFLARE)
		) {
			mentions++
		}
	})
	const plain = body.filter(
		(statement) =>
			statement.type === 'ImportDeclaration' &&
			statement.source.value === CLOUDFLARE &&
			(statement.specifiers as Node[]).every(
				(specifier) =>
					statement.importKind === 'type' ||
					specifier.importKind === 'type' ||
					specifier.imported?.name === 'cloudflare',
			),
	)
	return mentions !== plain.length
}

/** Why a `cloudflare()` call can't go, or the option that `stet()` takes over. */
function cloudflareCall(call: Node) {
	const [options, ...rest] = call.arguments as Node[]
	if (rest.length || (options && options.type !== 'ObjectExpression')) {
		return { reason: 'cloudflare() is called with options that are not written out' }
	}
	let remoteBindings: boolean | undefined
	const matter: string[] = []
	for (const property of (options?.properties ?? []) as Node[]) {
		const key = keyOf(property)
		const value = key === undefined ? undefined : literal(property.value)
		if (key === 'remoteBindings' && typeof value === 'boolean') {
			remoteBindings = value
		} else if (
			!(key === 'inspectorPort' && value === false) &&
			!(
				key === 'viteEnvironment' &&
				JSON.stringify(value) === '{"name":"rsc","childEnvironments":["ssr"]}'
			)
		) {
			matter.push(key ?? '...spread')
		}
	}
	return matter.length
		? { reason: `cloudflare() has options that stet() does not take over: ${matter.join(', ')}` }
		: { remoteBindings }
}

const stetCall = (remoteBindings: boolean | undefined, plugins?: string) => {
	const options = [
		...(remoteBindings === undefined ? [] : [`remoteBindings: ${remoteBindings}`]),
		...(plugins ? [`plugins: ${plugins}`] : []),
	]
	return options.length ? `stet({ ${options.join(', ')} })` : 'stet()'
}

/** What to write, without the app's own strings. */
function snippet(parse: Parse, plugins: string[], remoteBindings?: boolean) {
	const list = plugins.length
		? redact(parse, 'plugins.ts', `const plugins = [${plugins.join(', ')}]`)?.replace(
				'const plugins = ',
				'',
			)
		: undefined
	return `import { stet } from '${VITE}'

// in defineConfig
vite: {
	...${stetCall(remoteBindings, list ?? '[/* your other plugins, without cloudflare() */]')},
	// and your other keys of \`vite\`, as they are
}`
}

type Removed = { nodes: Node[]; edits: Edit[]; remoteBindings?: boolean }

/** Compares the values in an element, which a moved line could change. */
function values(node: Node) {
	const found: unknown[] = []
	walk(node, (at) => {
		if (at.type === 'Literal') {
			found.push(at.raw)
		} else if (at.type === 'TemplateElement') {
			found.push(at.value.raw)
		}
	})
	return JSON.stringify(found)
}

/** Whether nothing changed but the plugins: the new code is read again. */
function proven(
	parse: Parse,
	file: string,
	before: string,
	after: string,
	{ nodes, edits, remoteBindings }: Removed,
) {
	const old = readWakuConfig(parse, file, before)!
	const next = readWakuConfig(parse, file, after)
	if (!old.object || !next?.object) {
		return false
	}
	const gone = new Set(nodes.map((node) => node.start))

	const imports = ({ body }: ReadConfig, code: string, skip: (node: Node) => boolean) =>
		body
			.filter((statement) => statement.type === 'ImportDeclaration')
			.flatMap((statement) =>
				(statement.specifiers as Node[]).length
					? (statement.specifiers as Node[])
							.filter((specifier) => !skip(specifier))
							.map(
								(specifier) =>
									`${statement.source.value} ${code.slice(specifier.start, specifier.end)}`,
							)
					: [statement.source.value as string],
			)
	const removedNames = new Set(
		cloudflareImports(old.body)
			.filter(() => nodes.length)
			.map(({ specifier }) => specifier.start),
	)
	const expected = [
		...imports(old, before, (specifier) => removedNames.has(specifier.start)),
		`${VITE} stet`,
	].sort()

	const outside = ({ body, object }: ReadConfig, code: string) =>
		body
			.filter((statement) => statement.type !== 'ImportDeclaration')
			.map((statement) =>
				statement.start <= object!.start && statement.end >= object!.end
					? `${code.slice(statement.start, object!.start)}§${code.slice(object!.end, statement.end)}`
					: code.slice(statement.start, statement.end),
			)
	const others = (object: Node, code: string, key: string) =>
		(object.properties as Node[])
			.filter((property) => keyOf(property) !== key && property.type === 'Property')
			.map((property) => code.slice(property.start, property.end))
	const comments = (read: ReadConfig, code: string, removed: Edit[]) =>
		read.comments
			.filter(({ start }) => !removed.some((edit) => start >= edit.start && start < edit.end))
			.map(({ start, end }) => code.slice(start, end))
	const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

	if (
		!same(imports(next, after, () => false).sort(), expected) ||
		!same(outside(old, before), outside(next, after)) ||
		!same(others(old.object, before, 'vite'), others(next.object, after, 'vite')) ||
		!same(comments(old, before, edits), comments(next, after, []))
	) {
		return false
	}

	const oldVite = unwrap(propertyOf(old.object, 'vite')?.value)
	const vite = unwrap(propertyOf(next.object, 'vite')?.value)
	let call = vite
	if (vite?.type === 'ObjectExpression') {
		const spreads = (vite.properties as Node[]).filter((item) => item.type === 'SpreadElement')
		call = spreads.length === 1 ? spreads[0]!.argument : undefined
		if (!oldVite || !same(others(oldVite, before, 'plugins'), others(vite, after, 'plugins'))) {
			return false
		}
	} else if (oldVite && others(oldVite, before, 'plugins').length) {
		return false
	}
	if (call?.type !== 'CallExpression' || call.callee.name !== 'stet' || call.arguments.length > 1) {
		return false
	}
	const options = call.arguments[0] as Node | undefined
	const keys = ((options?.properties ?? []) as Node[]).map(keyOf)
	const remote = propertyOf(options, 'remoteBindings')
	if (
		keys.some((key) => key !== 'remoteBindings' && key !== 'plugins') ||
		(remote && literal(remote.value)) !== remoteBindings
	) {
		return false
	}

	const array = unwrap(propertyOf(oldVite, 'plugins')?.value)
	const kept = ((array?.elements ?? []) as Node[]).filter((element) => !gone.has(element.start))
	const moved = (propertyOf(options, 'plugins')?.value.elements ?? []) as (Node | null)[]
	const text = (node: Node, code: string) =>
		code.slice(node.start, node.end).replace(/\n[ \t]*/g, '\n')
	return (
		moved.length === kept.length &&
		kept.every((element, index) => {
			const other = moved[index]
			return (
				!!other && text(element, before) === text(other, after) && values(element) === values(other)
			)
		})
	)
}

/** @param wrapper A local file of the config that uses the Cloudflare plugin. */
export function changeWakuConfig(
	parse: Parse,
	file: string,
	code: string,
	wrapper?: string,
): ConfigChange {
	const config = readWakuConfig(parse, file, code)!
	if (usesStet(config)) {
		return { kind: 'stet' }
	}
	const { object, body, comments } = config
	const manual = (reason: string, block?: string): ConfigChange => ({
		kind: 'manual',
		reason: wrapper
			? `${reason}; ${wrapper} uses ${CLOUDFLARE}, so it may add the plugin a second time`
			: reason,
		snippet: block ?? snippet(parse, []),
	})
	if (!object) {
		return manual(config.reason!)
	}
	let declaresStet = false
	walk(body, (node) => {
		declaresStet ||= node.type === 'Identifier' && node.name === 'stet'
	})
	if (declaresStet) {
		return manual('it already has something called `stet`')
	}
	if ((object.properties as Node[]).some((property) => property.type !== 'Property')) {
		return manual('the config has a spread, which may hold `vite`')
	}

	const cloudflare = cloudflareImports(body)[0]
	const reasons: string[] = []
	const spreads: string[] = []
	const edits: Edit[] = []
	const removed: Removed = { nodes: [], edits: [] }
	let kept: string[] = []

	const vite = propertyOf(object, 'vite')
	if (!vite) {
		edits.push(...insertItem(code, comments, object, 'vite: stet()'))
	} else {
		const value = unwrap(vite.value)
		if (vite.shorthand || value?.type !== 'ObjectExpression') {
			return manual('`vite` is not a written out object')
		}
		if (value !== vite.value) {
			reasons.push('`vite` has a type assertion')
		}
		const properties = value.properties as Node[]
		if (
			properties.some((property) => property.type !== 'Property' || keyOf(property) === undefined)
		) {
			return manual('`vite` has a spread or computed key')
		}
		if (propertyOf(value, 'environments')) {
			reasons.push(
				'`vite.environments` would replace what stet() sets there, so merge the two by hand',
			)
		}
		const plugins = propertyOf(value, 'plugins')
		let list: string | undefined
		if (plugins) {
			const array = unwrap(plugins.value)!
			if (array.type !== 'ArrayExpression') {
				return manual('`vite.plugins` is not a written out list')
			}
			if (array !== plugins.value) {
				reasons.push('`vite.plugins` has a type assertion')
			}
			const elements = array.elements as (Node | null)[]
			if (elements.includes(null)) {
				return manual('`vite.plugins` has a hole')
			}
			for (const element of elements as Node[]) {
				if (element.type === 'SpreadElement') {
					const spread = `const plugins = ${code.slice(element.argument.start, element.argument.end)}`
					spreads.push(
						redact(parse, 'plugins.ts', spread)?.replace('const plugins = ', '') ?? 'a spread',
					)
				}
				if (
					element.type === 'CallExpression' &&
					cloudflare &&
					element.callee.name === cloudflare.local
				) {
					const call = cloudflareCall(element)
					if (call.reason) {
						reasons.push(call.reason)
					}
					removed.remoteBindings = call.remoteBindings
					removed.nodes.push(element)
					removed.edits.push(...removeItem(code, comments, element))
				} else {
					kept.push(code.slice(element.start, element.end))
				}
			}
			const moved = apply(
				code.slice(array.start, array.end),
				removed.edits.map((edit) => ({
					...edit,
					start: edit.start - array.start,
					end: edit.end - array.start,
				})),
			)
			const commented = comments.some(
				({ start }) =>
					start > array.start &&
					start < array.end &&
					!removed.edits.some((edit) => start >= edit.start && start < edit.end),
			)
			list = kept.length || commented ? moved : undefined
		}
		const array = plugins && list ? unwrap(plugins.value)! : undefined
		const inside = comments.some(
			({ start }) =>
				start > value.start &&
				start < value.end &&
				!(array && start > array.start && start < array.end) &&
				!removed.edits.some((edit) => start >= edit.start && start < edit.end),
		)
		if (properties.length === (plugins ? 1 : 0) && !inside) {
			// Indented one level less, as the list moves out of the object
			const outer = indentOf(code, vite.start)
			const inner = plugins ? indentOf(code, plugins.start) : outer
			const moved =
				inner.length > outer.length ? list?.replaceAll(`\n${inner}`, `\n${outer}`) : list
			edits.push({
				start: value.start,
				end: value.end,
				text: stetCall(removed.remoteBindings, moved),
			})
		} else if (plugins) {
			edits.push({
				start: plugins.start,
				end: plugins.end,
				text: `...${stetCall(removed.remoteBindings, list)}`,
			})
		} else if (properties.length) {
			const first = properties[0]!
			const inline = !code.slice(value.start, value.end).includes('\n')
			edits.push({
				start: first.start,
				end: first.start,
				text: `...stet(),${inline ? ' ' : `\n${indentOf(code, first.start)}`}`,
			})
		} else {
			edits.push(...insertItem(code, comments, value, '...stet()'))
		}
	}
	const suggestion = snippet(parse, kept, removed.remoteBindings)

	const names = cloudflareImports(body).map(({ local }) => local)
	if (
		otherAccess(body) ||
		names.length > 1 ||
		(cloudflare && references(body, cloudflare.local) !== removed.nodes.length)
	) {
		reasons.push("cloudflare() is used in a way that can't be followed: remove it yourself")
	}
	if (reasons.length) {
		return manual([...new Set(reasons)].join('; '), suggestion)
	}
	if (wrapper) {
		return {
			kind: 'manual',
			reason: `${wrapper} uses ${CLOUDFLARE}, so it may add the plugin a second time`,
			snippet: suggestion,
		}
	}

	const imports = body.filter((statement) => statement.type === 'ImportDeclaration')
	const quote = imports[0] ? code[imports[0].source.start]! : "'"
	const semicolon = imports[0] && code[imports[0].end - 1] === ';' ? ';' : ''
	const line = `import { stet } from ${quote}${VITE}${quote}${semicolon}`
	const drop = cloudflare && removed.nodes.length ? cloudflare : undefined
	if (drop && drop.statement.specifiers.length === 1) {
		edits.push({ start: drop.statement.start, end: drop.statement.end, text: line })
	} else {
		if (drop) {
			edits.push(...removeItem(code, comments, drop.specifier))
		}
		const last = imports.at(-1)
		// Behind a comment about that import
		const trailing =
			last &&
			comments.find(
				({ start }) => start >= last.end && /^[ \t]*$/.test(code.slice(last.end, start)),
			)
		const at = trailing?.end ?? last?.end
		edits.push(
			at === undefined
				? { start: 0, end: 0, text: `${line}\n\n` }
				: { start: at, end: at, text: `\n${line}` },
		)
	}

	try {
		const changed = apply(code, edits)
		if (proven(parse, file, code, changed, removed)) {
			return { kind: 'edit', code: changed, spreads }
		}
	} catch {
		// Left to the user below
	}
	return manual('it could not be edited safely', suggestion)
}
