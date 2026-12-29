// Flight row types that carry a byte length instead of ending at a newline
const LENGTH_PREFIXED = 'TAOobUSsLlGgMmV'

function parseRows(payload: Uint8Array) {
	const decoder = new TextDecoder()
	const rows = new Map<string, { tag: string; data: string }>()
	let at = 0
	const readTo = (char: string) => {
		const end = payload.indexOf(char.charCodeAt(0), at)
		const text = decoder.decode(payload.subarray(at, end === -1 ? payload.length : end))
		at = end === -1 ? payload.length : end + 1
		return text
	}
	while (at < payload.length) {
		const id = readTo(':')
		const tag = String.fromCharCode(payload[at] ?? 0)
		if (!LENGTH_PREFIXED.includes(tag)) {
			rows.set(id, { tag: '', data: readTo('\n') })
			continue
		}
		at++
		const length = parseInt(readTo(','), 16)
		// A row that was cut off is left out
		if (at + length <= payload.length) {
			rows.set(id, { tag, data: decoder.decode(payload.subarray(at, at + length)) })
		}
		at += length
	}
	return rows
}

/**
 * The status of a `notFound` or redirect inside a route payload. Waku answers
 * those client navigations with a 200.
 */
export function routeIntentStatus(payload: Uint8Array): number | 'unresolved' | undefined {
	const rows = parseRows(payload)
	// Text rows hold page content, which may look like anything
	const reference = Array.from(rows.values())
		.filter((row) => !row.tag)
		.map((row) => /"INTENT":"\$@([0-9a-f]+)"/.exec(row.data)?.[1])
		.find(Boolean)
	if (!reference) {
		return
	}
	const row = rows.get(reference)
	try {
		const text: unknown = row?.tag === 'T' ? row.data : JSON.parse(row?.data ?? '')
		// What every page without one sends
		if (text === '$undefined') {
			return
		}
		const { status } = JSON.parse(text as string) as { status?: unknown }
		return typeof status === 'number' ? status : 'unresolved'
	} catch {
		return 'unresolved'
	}
}
