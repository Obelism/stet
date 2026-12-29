// Reads a client navigation payload, as far as the tests need it.

type Node = unknown
type Props = Record<string, unknown> & { children?: Node }
export type Variant = { availableForSale: boolean; price: { amount: string } }
export type Product = { handle: string; variant: Variant }

function rows(body: Buffer) {
	const found = new Map<string, unknown>()
	let at = 0
	while (at < body.length) {
		const colon = body.indexOf(':', at)
		if (colon < 0) {
			break
		}
		const id = body.toString('utf8', at, colon)
		// A text row says its length in bytes, and has no line end
		if (body[colon + 1] === 'T'.charCodeAt(0)) {
			const comma = body.indexOf(',', colon)
			const length = parseInt(body.toString('utf8', colon + 2, comma), 16)
			found.set(id, body.toString('utf8', comma + 1, comma + 1 + length))
			at = comma + 1 + length
			continue
		}
		const end = body.indexOf('\n', colon)
		const line = body.toString('utf8', colon + 1, end < 0 ? body.length : end)
		if (line.startsWith('[') || line.startsWith('{') || line.startsWith('"')) {
			found.set(id, JSON.parse(line))
		}
		at = end < 0 ? body.length : end + 1
	}
	return found
}

const isElement = (node: unknown): node is ['$', string, unknown, Props] =>
	Array.isArray(node) && node[0] === '$' && typeof node[1] === 'string'

/** The payload as HTML, and the product a product page hands to its buy form. */
export function readFlight(body: Buffer) {
	const table = rows(body)
	let product: Product | undefined

	const resolve = (reference: string): unknown => {
		const [id, ...path] = reference.replace(/^\$[L@]?/, '').split(':')
		return path.reduce<unknown>((node, key) => {
			const index = isElement(node) ? { type: 1, key: 2, props: 3 }[key] : undefined
			const next = typeof node === 'string' && node.startsWith('$') ? resolve(node) : node
			return (next as Record<string, unknown> | undefined)?.[index ?? key]
		}, table.get(id!))
	}

	const follow = (value: unknown) =>
		typeof value === 'string' && value.startsWith('$') ? resolve(value) : value

	const done = new Set<unknown>()
	const render = (node: unknown): string => {
		if (typeof node === 'string') {
			if (node.startsWith('$$')) {
				return node.slice(1)
			}
			if (node === '$undefined' || done.has(node)) {
				return ''
			}
			if (!node.startsWith('$')) {
				return node
			}
			done.add(node)
			const html = render(resolve(node))
			done.delete(node)
			return html
		}
		if (typeof node === 'number') {
			return String(node)
		}
		if (isElement(node)) {
			const [, type, , props] = node
			const form = follow(props.product) as
				| { handle: string; selectedOrFirstAvailableVariant?: unknown }
				| undefined
			if (form?.selectedOrFirstAvailableVariant) {
				const variant = follow(form.selectedOrFirstAvailableVariant) as Variant
				product ??= {
					handle: form.handle,
					variant: { ...variant, price: follow(variant.price) as Variant['price'] },
				}
			}
			const tag = type.startsWith('$') ? (props.href ? 'a' : undefined) : type
			const inner = render(props.children)
			if (!tag) {
				return (
					inner +
					Object.entries(props)
						.map(([key, value]) => nested(key, value))
						.join('')
				)
			}
			const attribute = (name: string, value: unknown) =>
				typeof value === 'string' && !value.startsWith('$') ? ` ${name}="${value}"` : ''
			const data = ['data-numbers-id', 'data-updated-at']
				.map((name) => attribute(name, props[name]))
				.join('')
			return `<${tag}${data}${attribute('class', props.className)}${attribute('name', props.name)}${attribute('href', props.href)}>${inner}</${tag}>`
		}
		return Array.isArray(node) ? node.map(render).join('') : ''
	}
	/** Elements a component is given under another name than `children`. */
	const nested = (key: string, value: unknown) =>
		key !== 'children' && Array.isArray(value) && (isElement(value) || value.some(isElement))
			? render(value)
			: ''

	// The root row: what is rendered hangs from it
	const html = render(table.get('0') && Object.values(table.get('0') as object))
	return { html, product }
}
