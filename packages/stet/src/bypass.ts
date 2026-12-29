import type { StetOptions } from './define-stet.ts'

const mediaType = (value: string) => value.split(';', 1)[0]!.trim().toLowerCase()

function hasCookie(header: string, names: Set<string>) {
	return header.split(';').some((pair) => {
		const at = pair.indexOf('=')
		return at !== -1 && names.has(pair.slice(0, at).trim())
	})
}

/** Only what is listed by name with a q above 0: a wildcard is every browser's. */
function lists(header: string, types: Set<string>) {
	return header.split(',').some((entry) => {
		if (!types.has(mediaType(entry))) {
			return false
		}
		const q = /;\s*q\s*=([^;]*)/i.exec(entry)?.[1]
		return q === undefined || Number(q) > 0
	})
}

/** `bypass` of the options as a function, checked once. */
export function bypassMatcher(bypass: StetOptions['bypass']) {
	if (typeof bypass !== 'object') {
		return bypass
	}
	const cookies = new Set(bypass.cookies)
	for (const name of cookies) {
		if (!name.trim()) {
			throw new Error(`[stet] \`bypass.cookies\` can not have "${name}": give the cookie's name.`)
		}
	}
	const accept = new Set<string>()
	for (const value of bypass.accept ?? []) {
		const type = mediaType(value)
		if (!type || type === 'text/html' || type.includes('*')) {
			throw new Error(
				`[stet] \`bypass.accept\` can not have "${value}": name a media type that no browser asks a page with. "text/html" or a wildcard would skip the cache for every visit.`,
			)
		}
		accept.add(type)
	}
	return ({ headers }: Request) =>
		(cookies.size > 0 && hasCookie(headers.get('Cookie') ?? '', cookies)) ||
		(accept.size > 0 && lists(headers.get('Accept') ?? '', accept))
}
