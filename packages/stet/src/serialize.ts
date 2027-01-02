import { DevalueError, parse, stringify } from 'devalue'

const PLAIN = 'plain objects, arrays, primitives, Date, Map'

/** What a value that can't be stored is, never what it holds. */
function kindOf(value: unknown) {
	if (typeof value === 'function' || typeof value === 'symbol') {
		return `a ${typeof value}`
	}
	const { then, constructor } = value as { then?: unknown; constructor?: { name?: string } }
	return typeof then === 'function'
		? 'a promise'
		: `an instance of ${constructor?.name || 'an unnamed class'}`
}

/** A quoted key, such as an email address, can be data itself, so it is left out. */
const refusal = (subject: string, holds: string, path: string, types: string) => {
	const at = path.replace(/"(?:[^"\\]|\\.)*"/g, '…')
	return `${subject} ${at ? `holds ${holds} at ${at}` : `is ${holds}`}. Only ${types} can be stored`
}

/** Written as `devalue` writes its paths. */
const keyPath = (key: string) =>
	/^[a-z_$][\w$]*$/i.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`

/** `devalue`'s own error says neither where nor in what, and carries the value into logs. */
function stringifyNamed(value: unknown, subject: string, types: string) {
	try {
		return stringify(value)
	} catch (error) {
		if (!(error instanceof DevalueError)) {
			throw error
		}
		const holds = error.message.includes('symbolic keys')
			? 'an object with symbol keys'
			: error.message.includes('__proto__')
				? 'an object with a __proto__ key'
				: kindOf(error.value)
		// A new one: `value` and `root` of the old one would be logged with it
		throw new DevalueError(refusal(subject, holds, error.path, types), [])
	}
}

function canonicalize(value: unknown, seen: Set<object>, subject: string, path: string): unknown {
	const types = `${PLAIN} and Set`
	if (typeof value === 'function' || typeof value === 'symbol') {
		throw new Error(refusal(subject, kindOf(value), path, types))
	}
	if (typeof value !== 'object' || value === null || value instanceof Date) {
		return value
	}
	if (seen.has(value)) {
		throw new Error(refusal(subject, 'a circular reference', path, types))
	}
	seen.add(value)
	const next = (child: unknown, step: string) => canonicalize(child, seen, subject, path + step)
	const sorted = <T>(items: T[]) =>
		items
			.map((item) => [stringify(item), item] as const)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([, item]) => item)

	let result: unknown
	if (Array.isArray(value)) {
		result = value.map((item, i) => next(item, `[${i}]`))
	} else if (value instanceof Set) {
		result = new Set(sorted([...value].map((item) => next(item, ''))))
	} else if (value instanceof Map) {
		const entry = ([k, v]: [unknown, unknown]): [unknown, unknown] => {
			const at = `.get(${typeof k === 'object' ? '...' : JSON.stringify(String(k))})`
			return [next(k, ''), next(v, at)]
		}
		result = new Map(sorted([...value].map(entry)))
	} else {
		const prototype = Object.getPrototypeOf(value)
		if (prototype !== Object.prototype && prototype !== null) {
			throw new Error(refusal(subject, kindOf(value), path, types))
		}
		result = Object.fromEntries(
			Object.entries(value)
				.filter(([, child]) => child !== undefined)
				.sort(([a], [b]) => (a < b ? -1 : 1))
				.map(([key, child]) => [key, next(child, keyPath(key))]),
		)
	}
	seen.delete(value)
	return result
}

/** Equal values give equal strings, whatever the key order. */
export function serializeArgs(args: unknown, name: string) {
	const subject = `Data "${name}": its argument`
	return stringifyNamed(canonicalize(args, new Set(), subject, ''), subject, `${PLAIN} and Set`)
}

export const serialize = (value: unknown, name: string): string =>
	stringifyNamed(value, `Data "${name}": its result`, `${PLAIN}, Set, RegExp and URL`)

export const deserialize = (text: string): unknown => parse(text)

// `Uint8Array.toHex` is not in Node 22 and 24
const HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

export async function sha256(data: string | ArrayBuffer) {
	const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
	const digest = await crypto.subtle.digest('SHA-256', bytes)
	let hex = ''
	for (const byte of new Uint8Array(digest)) {
		hex += HEX[byte]
	}
	return hex
}

export const matchesEtag = (ifNoneMatch: string | null, etag: string) =>
	!!ifNoneMatch?.replaceAll('W/', '').split(/,\s*/).includes(etag)
