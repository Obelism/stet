/** A response with a cookie belongs to one visitor. */
function privately(cacheControl: string | null) {
	const directives = (cacheControl ?? '')
		.split(',')
		.map((directive) => directive.trim())
		.filter((directive) => directive && !/^(?:public|private|s-maxage=.*)$/i.test(directive))
	return ['private', ...directives].join(', ')
}

/** Adds headers without reading the body, so a streamed response keeps streaming. */
export function withResponseHeaders(response: Response, extra = new Headers()) {
	// An upgrade can not be rebuilt: its status and socket would be lost
	if (response.status === 101 || response.webSocket) {
		return response
	}
	const headers = new Headers(response.headers)
	for (const [name, value] of extra) {
		if (name !== 'set-cookie') {
			headers.set(name, value)
		}
	}
	for (const cookie of extra.getSetCookie()) {
		headers.append('Set-Cookie', cookie)
	}
	if (headers.has('Set-Cookie')) {
		headers.set('Cache-Control', privately(headers.get('Cache-Control')))
		headers.delete('CDN-Cache-Control')
		headers.delete('Cloudflare-CDN-Cache-Control')
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}
