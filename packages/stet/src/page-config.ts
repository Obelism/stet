import { parse } from './app-facts.ts'
import { isSeconds, SECONDS_RULE } from './check-number.ts'
import { PAGE_CACHE_KEYS, readRouteFile, type FileKind, type PagePolicy } from './routes.ts'

/** The parts of the AST that are read, all optional so that the parser's nodes fit. */
type Node = { type: string; start: number } & Partial<
	Record<
		| 'argument'
		| 'body'
		| 'computed'
		| 'declaration'
		| 'declarations'
		| 'directive'
		| 'elements'
		| 'exported'
		| 'expression'
		| 'expressions'
		| 'id'
		| 'init'
		| 'key'
		| 'kind'
		| 'left'
		| 'method'
		| 'operator'
		| 'properties'
		| 'quasis'
		| 'right'
		| 'shorthand'
		| 'specifiers'
		| 'value',
		unknown
	>
>

export type PageConfig = { policy?: PagePolicy; warnings: string[] }

const KEYS: readonly string[] = PAGE_CACHE_KEYS
const USE_LIST = 'Declare the policy of this page in `pages` of createWorker instead.'

const NOT_A_PAGE: Record<Exclude<FileKind, 'page'>, string> = {
	api: 'an API route',
	layout: 'a layout',
	root: 'the root',
	slice: 'a slice',
	interceptor: 'an interceptor',
	ignored: 'in a folder that fsRouter ignores',
}

/** Without the wrappers that only speak to TypeScript. */
function unwrap(node: Node | null | undefined): Node | undefined {
	while (
		node &&
		['TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression'].includes(node.type)
	) {
		node = node.expression as Node
	}
	return node ?? undefined
}

const UNREADABLE = Symbol()

/** The value of a literal, without running anything. */
function literal(node: Node | undefined): unknown {
	const value = unwrap(node)
	if (!value) {
		return UNREADABLE
	}
	if (value.type === 'Literal') {
		return value.value
	}
	if (value.type === 'TemplateLiteral' && !(value.expressions as Node[]).length) {
		return (value.quasis as { value: { cooked: string } }[])[0]!.value.cooked
	}
	if (value.type === 'ArrayExpression') {
		const items = (value.elements as (Node | null)[]).map((item) => literal(item ?? undefined))
		return items.includes(UNREADABLE) ? UNREADABLE : items
	}
	// `60 * 5`
	if (value.type === 'BinaryExpression') {
		const left = literal(value.left as Node)
		const right = literal(value.right as Node)
		if (typeof left === 'number' && typeof right === 'number') {
			const operator = value.operator as string
			if (operator === '*') {
				return left * right
			}
			if (operator === '+') {
				return left + right
			}
			if (operator === '-') {
				return left - right
			}
		}
	}
	return UNREADABLE
}

/** Whether destructuring binds this name. */
function binds(pattern: Node | null | undefined, name: string): boolean {
	switch (pattern?.type) {
		case 'Identifier':
			return (pattern as Node & { name: string }).name === name
		case 'ObjectPattern':
			return (pattern.properties as Node[]).some((property) =>
				binds((property.type === 'RestElement' ? property.argument : property.value) as Node, name),
			)
		case 'ArrayPattern':
			return (pattern.elements as (Node | null)[]).some((element) => binds(element, name))
		case 'AssignmentPattern':
			return binds(pattern.left as Node, name)
		case 'RestElement':
			return binds(pattern.argument as Node, name)
		default:
			return false
	}
}

const keyOf = (property: Node) => {
	const key = property.key as Node & { name?: string; value?: unknown }
	return property.computed ? undefined : (key.name ?? String(key.value))
}

const properties = (node: Node | undefined) =>
	node?.type === 'ObjectExpression' ? (node.properties as Node[]) : undefined

/** An object with a `maxAge`, which is surely meant as a policy. */
const looksLikePolicy = (node: Node | undefined) =>
	!!properties(unwrap(node))?.some(
		(property) => property.type === 'Property' && keyOf(property) === 'maxAge',
	)

/** The object a `getConfig` returns, if that can be told without running it. */
function returned(fn: Node | undefined) {
	const body = fn?.body as Node | undefined
	if (!body) {
		return
	}
	if (body.type !== 'BlockStatement') {
		return unwrap(body)
	}
	const [first, ...rest] = body.body as Node[]
	return first?.type === 'ReturnStatement' && !rest.length
		? unwrap(first.argument as Node)
		: undefined
}

/** `dynamic`, `static`, or `undefined` when only running the page would tell. */
function renderOf(getConfig: Node | null | undefined) {
	const config = returned(unwrap(getConfig))
	const entries = properties(config)
	if (!entries || entries.some((property) => property.type !== 'Property')) {
		return
	}
	const render = entries.find((property) => keyOf(property) === 'render')
	// fsRouter's default
	if (!render) {
		return 'static'
	}
	const value = literal(render.value as Node)
	return value === 'static' || value === 'dynamic' ? value : undefined
}

/** What a page file says about how it is rendered. */
export function readPageFacts(path: string, code: string) {
	const body: Node[] = parse(path, code).program.body
	let getConfig: Node | null | undefined
	let exported = false
	let pageCache = false
	for (const statement of body) {
		if (statement.type !== 'ExportNamedDeclaration') {
			continue
		}
		const declaration = statement.declaration as Node | null
		const declared =
			declaration?.type === 'VariableDeclaration'
				? (declaration.declarations as Node[]).map((node) => ({
						name: (node.id as { name?: string }).name,
						value: node.init as Node,
					}))
				: [{ name: (declaration?.id as { name?: string } | undefined)?.name, value: declaration }]
		const specified = ((statement.specifiers ?? []) as Node[]).map((node) => {
			const as = node.exported as { name?: string; value?: string }
			return { name: as.name ?? as.value, value: undefined }
		})
		for (const { name, value } of [...declared, ...specified]) {
			if (name === 'getConfig') {
				exported = true
				getConfig = value
			}
			pageCache ||= name === 'pageCache'
		}
	}
	const render = exported ? renderOf(getConfig) : ('default' as const)
	return { render, pageCache }
}

/**
 * The `pageCache` a file under `pages/` exports.
 *
 * @param file As `./pages/….tsx`.
 * @param path For messages.
 */
export function readPageConfig(file: string, path: string, code: string): PageConfig {
	const warnings: string[] = []
	if (!code.includes('pageCache') && !code.includes('maxAge')) {
		return { warnings }
	}
	const parsed = parse(path, code)
	// Vite's own transform says what is wrong with the file
	if (parsed.errors.length) {
		return { warnings }
	}
	const body: Node[] = parsed.program.body
	const at = (node: Node) => `${path}:${code.slice(0, node.start).split('\n').length}`
	const fail = (node: Node, message: string): never => {
		throw new Error(`${at(node)}: ${message}`)
	}

	let exported: { node: Node; value?: Node; kind?: string } | undefined
	let getConfig: Node | null | undefined
	let hasGetConfig = false
	const locals: { node: Node; name: string; value?: Node }[] = []

	for (const statement of body) {
		const isExport = statement.type === 'ExportNamedDeclaration'
		const declaration = (isExport ? statement.declaration : statement) as Node | null
		const declared =
			declaration?.type === 'VariableDeclaration'
				? (declaration.declarations as Node[]).map((node) => ({
						node,
						name: (node.id as { name?: string }).name ?? '',
						value: node.init as Node | undefined,
						kind: declaration.kind as string,
					}))
				: declaration?.id
					? [
							{
								node: declaration,
								name: (declaration.id as { name: string }).name,
								value: declaration,
								kind: 'function',
							},
						]
					: []
		if (statement.type === 'ExportAllDeclaration') {
			const star = statement.exported as { name?: string; value?: string } | null
			if ((star?.name ?? star?.value) === 'pageCache') {
				exported = { node: statement }
			}
			continue
		}
		if (!isExport) {
			locals.push(...declared)
			continue
		}
		for (const entry of declared) {
			if (entry.name === 'pageCache') {
				exported = entry
			} else if (binds(entry.node.id as Node, 'pageCache')) {
				exported = { node: entry.node }
			} else if (entry.name === 'getConfig') {
				getConfig = entry.value
				hasGetConfig = true
			} else if (entry.name === 'cache' && looksLikePolicy(entry.value)) {
				warnings.push(
					`${at(entry.node)}: \`cache\` looks like a cache policy, which is only read from an export named \`pageCache\`.`,
				)
			}
		}
		for (const specifier of (statement.specifiers ?? []) as Node[]) {
			const as = specifier.exported as { name?: string; value?: string }
			// `export { x as 'pageCache' }`
			const name = as.name ?? as.value
			if (name === 'pageCache') {
				exported = { node: specifier }
			} else if (name === 'getConfig') {
				hasGetConfig = true
			}
		}
	}

	if (!exported) {
		for (const local of locals) {
			if (local.name === 'pageCache' && looksLikePolicy(local.value)) {
				warnings.push(
					`${at(local.node)}: \`pageCache\` is not exported, so it does nothing. Write \`export const pageCache\`.`,
				)
			}
		}
		return { warnings }
	}

	const { node } = exported
	const { kind } = readRouteFile(file)
	if (kind !== 'page') {
		fail(node, `\`pageCache\` belongs in a page, and this file is ${NOT_A_PAGE[kind]}.`)
	}
	if (body.some((statement) => statement.directive === 'use client')) {
		fail(node, `\`pageCache\` can't be in a 'use client' file. ${USE_LIST}`)
	}
	if (exported.kind !== 'const' || !exported.value) {
		fail(node, `Write it as \`export const pageCache = { … }\`, where it is declared. ${USE_LIST}`)
	}
	const render = hasGetConfig ? renderOf(getConfig) : 'static'
	if (render === 'static') {
		fail(
			node,
			"`pageCache` is for dynamic pages, and this one is static. Give it a `getConfig` with `render: 'dynamic'`, or remove `pageCache`.",
		)
	}
	if (!render) {
		fail(
			node,
			`Can't tell whether this page is dynamic: \`getConfig\` has to return an object literal with \`render: 'dynamic'\`. ${USE_LIST}`,
		)
	}

	const entries =
		properties(unwrap(exported.value)) ??
		fail(
			node,
			`\`pageCache\` has to be an object literal, as it is read without running the page. ${USE_LIST}`,
		)
	const policy: Record<string, unknown> = {}
	for (const property of entries) {
		const key = property.type === 'Property' ? keyOf(property) : undefined
		if (!key || property.shorthand) {
			fail(property, `\`pageCache\` can only hold plain \`key: value\` pairs. ${USE_LIST}`)
		}
		if (key === 'uncachedParams' || key === 'match') {
			fail(property, `\`${key}\` is a function, which \`pageCache\` can't hold. ${USE_LIST}`)
		}
		if (!KEYS.includes(key!)) {
			fail(property, `\`${key}\` is not part of a policy. The keys are ${KEYS.join(', ')}.`)
		}
		const value = property.method ? UNREADABLE : literal(property.value as Node)
		if (value === UNREADABLE) {
			fail(
				property,
				`\`pageCache.${key}\` is not a literal. \`pageCache\` is read without running the page, so it holds only numbers, strings and arrays of those. ${USE_LIST}`,
			)
		}
		if (key === 'searchParams') {
			if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
				fail(property, '`pageCache.searchParams` has to be an array of strings.')
			}
		} else if (!isSeconds(value)) {
			fail(property, `\`pageCache.${key}\` has to be ${SECONDS_RULE}.`)
		}
		policy[key!] = value
	}
	if (!('maxAge' in policy) || !('swr' in policy)) {
		fail(node, '`pageCache` needs `maxAge` and `swr`, both in seconds.')
	}
	return { policy: policy as PagePolicy, warnings }
}
