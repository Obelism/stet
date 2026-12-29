import { env } from 'cloudflare:workers'

/** A `draft` cookie holding the admin token renders without the cache. */
export function isDraft(request: Request) {
	const given = /(?:^|;\s*)draft=([^;]*)/.exec(request.headers.get('cookie') ?? '')?.[1]
	const token = env.ADMIN_TOKEN
	if (!token || given?.length !== token.length) {
		return false
	}
	// In constant time
	let difference = 0
	for (let i = 0; i < token.length; i++) {
		difference |= token.charCodeAt(i) ^ given.charCodeAt(i)
	}
	return difference === 0
}
