import type { GatewayResult } from '@obelism/stet/worker'

const COOKIE = /(?:^|;\s*)visitor=([\w-]+)/

export function visitorGateway(request: Request): GatewayResult {
	const visitor = COOKIE.exec(request.headers.get('cookie') ?? '')?.[1]
	if (new URL(request.url).pathname === '/api/visitor') {
		return Response.json(
			{ visitor: visitor ?? null },
			{ headers: { 'Cache-Control': 'private, no-store' } },
		)
	}
	// Only on request, so the other tests see the pages as they are cached
	if (!visitor && request.headers.has('x-new-visitor')) {
		const cookie = `visitor=${crypto.randomUUID()}; Path=/; HttpOnly; Secure; SameSite=Lax`
		return { responseHeaders: new Headers({ 'Set-Cookie': cookie }) }
	}
}
