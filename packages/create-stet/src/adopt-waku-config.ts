// The `vite` option of `waku.config.ts`. An edit is only made when all of it is
// understood. Otherwise the file stays, and the user gets the snippet.

import {
	apply,
	indentOf,
	insertItem,
	keyOf,
	literal,
	parseModule,
	propertyOf,
	references,
	removeItem,
	unwrap,
	walk,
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
	| { kind: 'manual'; reason: string; snippet: string }

export type ReadConfig = {
	/** The config object, when it is written out. */
	object?: Node
	/** Why it isn't. */
	reason?: string
	body: Node[]
	comments: { start: number; end: number }[]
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

/** The local name of an import. */
function imported(body: Node[], from: string, name: string) {
	for (const statement of body) {
		if (statement.type === 'ImportDeclaration' && statement.source.value === from) {
			const specifier = (statement.specifiers as Node[]).find(
				(item) => item.imported?.name === name,
			)
			if (specifier) {
				return { statement, specifier, local: specifier.local.name as string }
			}
		}
	}
}

/** Whether the config already gets its plugins from Stet. */
export const usesStet = ({ body }: ReadConfig) =>
	body.some(
		(statement) => statement.type === 'ImportDeclaration' && statement.source.value === VITE,
	)

const GENERIC = `import { stet } from '${VITE}'

// in defineConfig
vite: stet({ plugins: [/* your other Vite plugins, without cloudflare() */] })`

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

export function changeWakuConfig(parse: Parse, file: string, code: string): ConfigChange {
	const config = readWakuConfig(parse, file, code)!
	if (usesStet(config)) {
		return { kind: 'stet' }
	}
	const { object, body, comments } = config
	const manual = (reason: string, snippet = GENERIC): ConfigChange => ({
		kind: 'manual',
		reason,
		snippet,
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

	const cloudflare = imported(body, CLOUDFLARE, 'cloudflare')
	const reasons: string[] = []
	const spreads: string[] = []
	const edits: Edit[] = []
	let remoteBindings: boolean | undefined
	let removed = 0
	let snippet: string | undefined

	const vite = propertyOf(object, 'vite')
	const stet = (plugins?: string) => {
		const options = [
			...(remoteBindings === undefined ? [] : [`remoteBindings: ${remoteBindings}`]),
			...(plugins ? [`plugins: ${plugins}`] : []),
		]
		return options.length ? `stet({ ${options.join(', ')} })` : 'stet()'
	}

	if (!vite) {
		edits.push(...insertItem(code, object, `vite: ${stet()}`))
	} else {
		const value = unwrap(vite.value)
		if (vite.shorthand || value?.type !== 'ObjectExpression') {
			return manual('`vite` is not a written out object')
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
			const gone: Edit[] = []
			for (const element of array.elements as (Node | null)[]) {
				if (element?.type === 'SpreadElement') {
					spreads.push(code.slice(element.argument.start, element.argument.end))
				} else if (
					element?.type === 'CallExpression' &&
					cloudflare &&
					element.callee.name === cloudflare.local
				) {
					const call = cloudflareCall(element)
					if (call.reason) {
						reasons.push(call.reason)
					}
					remoteBindings = call.remoteBindings
					removed++
					gone.push(removeItem(code, element))
				}
			}
			const left = (array.elements as unknown[]).length - removed
			if (left) {
				list = apply(
					code.slice(array.start, array.end),
					gone.map((edit) => ({
						...edit,
						start: edit.start - array.start,
						end: edit.end - array.start,
					})),
				)
			}
		}
		const inside = comments.some(({ start }) => {
			const array = plugins && list ? unwrap(plugins.value)! : undefined
			return (
				start > value.start &&
				start < value.end &&
				!(array && start > array.start && start < array.end)
			)
		})
		if (properties.length === (plugins ? 1 : 0) && !inside) {
			// Indented one level less, as the list moves out of the object
			const outer = indentOf(code, vite.start)
			const inner = plugins ? indentOf(code, plugins.start) : outer
			const moved =
				inner.length > outer.length ? list?.replaceAll(`\n${inner}`, `\n${outer}`) : list
			edits.push({ start: value.start, end: value.end, text: stet(moved) })
		} else if (plugins) {
			edits.push({ start: plugins.start, end: plugins.end, text: `...${stet(list)}` })
		} else {
			const inline = !code.slice(value.start, value.end).includes('\n')
			if (!properties.length) {
				edits.push(...insertItem(code, value, `...${stet()}`))
			} else {
				const first = properties[0]!
				edits.push({
					start: first.start,
					end: first.start,
					text: `...${stet()},${inline ? ' ' : `\n${indentOf(code, first.start)}`}`,
				})
			}
		}
		const edit = apply(
			code.slice(vite.start, vite.end),
			edits.map((edit) => ({
				...edit,
				start: edit.start - vite.start,
				end: edit.end - vite.start,
			})),
		)
		snippet = `import { stet } from '${VITE}'\n\n// in defineConfig\n${edit.replaceAll(`\n${indentOf(code, vite.start)}`, '\n')}`
	}

	if (cloudflare && references(body, cloudflare.local) !== removed) {
		reasons.push("cloudflare() is used in a way that can't be followed: remove it yourself")
	}
	if (reasons.length) {
		return manual([...new Set(reasons)].join('; '), snippet)
	}

	const imports = body.filter((statement) => statement.type === 'ImportDeclaration')
	const quote = imports[0] ? code[imports[0].source.start]! : "'"
	const semicolon = imports[0] && code[imports[0].end - 1] === ';' ? ';' : ''
	const line = `import { stet } from ${quote}${VITE}${quote}${semicolon}`
	const only = cloudflare && removed && cloudflare.statement.specifiers.length === 1
	if (only) {
		edits.push({ start: cloudflare.statement.start, end: cloudflare.statement.end, text: line })
	} else {
		if (cloudflare && removed) {
			edits.push(removeItem(code, cloudflare.specifier))
		}
		const last = imports.at(-1)
		edits.push(
			last
				? { start: last.end, end: last.end, text: `\n${line}` }
				: { start: 0, end: 0, text: `${line}\n\n` },
		)
	}

	const changed = apply(code, edits)
	return parseModule(parse, file, changed)
		? { kind: 'edit', code: changed, spreads }
		: manual('it could not be edited safely', snippet)
}
