import { parse, stringify } from 'devalue'

function canonicalize(value: unknown, seen: Set<object>): unknown {
	if (typeof value === 'function' || typeof value === 'symbol') {
		throw new Error(`Cannot serialize a ${typeof value}`)
	}
	if (typeof value !== 'object' || value === null || value instanceof Date) {
		return value
	}
	if (seen.has(value)) {
		throw new Error('Cannot serialize a circular value as arguments')
	}
	seen.add(value)
	const next = (child: unknown) => canonicalize(child, seen)
	const sorted = <T>(items: T[]) =>
		items
			.map((item) => [stringify(item), item] as const)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([, item]) => item)

	let result: unknown
	if (Array.isArray(value)) {
		result = value.map(next)
	} else if (value instanceof Set) {
		result = new Set(sorted([...value].map(next)))
	} else if (value instanceof Map) {
		result = new Map(sorted([...value].map(([k, v]) => [next(k), next(v)] as [unknown, unknown])))
	} else {
		const prototype = Object.getPrototypeOf(value)
		if (prototype !== Object.prototype && prototype !== null) {
			throw new Error(`Cannot serialize an instance of ${value.constructor.name}`)
		}
		result = Object.fromEntries(
			Object.entries(value)
				.filter(([, child]) => child !== undefined)
				.sort(([a], [b]) => (a < b ? -1 : 1))
				.map(([key, child]) => [key, next(child)]),
		)
	}
	seen.delete(value)
	return result
}

/** Equal values give equal strings, whatever the key order. */
export const serializeArgs = (args: unknown) => stringify(canonicalize(args, new Set()))

export const serialize = (value: unknown): string => stringify(value)

export const deserialize = (text: string): unknown => parse(text)

export async function sha256(data: string | ArrayBuffer) {
	const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
	const digest = await crypto.subtle.digest('SHA-256', bytes)
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const matchesEtag = (ifNoneMatch: string | null, etag: string) =>
	!!ifNoneMatch?.replaceAll('W/', '').split(/,\s*/).includes(etag)
