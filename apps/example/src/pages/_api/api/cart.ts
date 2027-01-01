export async function POST(request: Request) {
	const count = Number(/(?:^|;\s*)demo_cart=(\d+)/.exec(request.headers.get('cookie') ?? '')?.[1])
	return new Response(null, {
		status: 204,
		headers: {
			'Cache-Control': 'private, no-store',
			'Set-Cookie': `demo_cart=${(count || 0) + 1}; Path=/; HttpOnly; Secure; SameSite=Lax`,
		},
	})
}
