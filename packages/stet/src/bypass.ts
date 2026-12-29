import type { StetOptions } from './define-stet.ts'

const FROM_BROWSERS = /\*|^(?:text\/html|application\/(?:xhtml\+)?xml|image\/.*)$/

const mediaType = (value: string) => value.split(';', 1)[0]!.trim().toLowerCase()

function hasCookie(header: string, names: Set<string>) {
	// Two headers are joined with a comma
	return header.split(/[;,]/).some((pair) => {
		const at = pair.indexOf('=')
		return at !== -1 && names.has(pair.slice(0, at).trim())
	})
}

/** Only what is listed by name with a q above 0: a wildcard is every browser's. */
function acceptsListed(header: string, types: Set<string>) {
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
	for (const key of ['cookies', 'accept'] as const) {
		if (bypass[key] !== undefined && !Array.isArray(bypass[key])) {
			throw new Error(`[stet] \`bypass.${key}\` has to be a list.`)
		}
	}
	const cookies = new Set(bypass.cookies)
	for (const name of cookies) {
		if (!/^[^\s;,=]+$/.test(name)) {
			throw new Error(
				`[stet] \`bypass.cookies\` can not have "${name}": give only the cookie's name.`,
			)
		}
	}
	const accept = new Set<string>()
	for (const value of bypass.accept ?? []) {
		const type = mediaType(value)
		if (!type || FROM_BROWSERS.test(type)) {
			throw new Error(
				`[stet] \`bypass.accept\` can not have "${value}": browsers ask every page with it, so every visit would skip the cache. Name another media type.`,
			)
		}
		accept.add(type)
	}
	return ({ headers }: Request) =>
		(cookies.size > 0 && hasCookie(headers.get('Cookie') ?? '', cookies)) ||
		(accept.size > 0 && acceptsListed(headers.get('Accept') ?? '', accept))
}
